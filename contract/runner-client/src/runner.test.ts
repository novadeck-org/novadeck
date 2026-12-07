import { maxUploadPartLength, maxVoicePartLength, uploadPartsAtSince } from "@novadeck/protocol"
import { WireError } from "@novadeck/wire"
import { ORPCError } from "@orpc/server"
import { describe as context, describe, expect, it, onTestFinished, vi } from "vitest"

import { hasCode } from "./errors.js"
import { api, fakeRunner } from "./runner.test-support.js"

const never = new Promise<never>(() => {})

/** What a promise rejects with. */
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("It resolved.")
}

describe("a stream of something the runner always has", () => {
  context("ended by the runner on a live session", () => {
    it("waits for the next session instead of opening again", async () => {
      // As the runner's Inbox does once it closes for a shutdown: each new watch ends at once.
      let closing = false
      let close = () => {}
      const closed = new Promise<void>((resolve) => {
        close = resolve
      })
      let opened = 0
      const { runner, drop } = await fakeRunner({
        inbox: {
          watch: api.inbox.watch.handler(async function* () {
            opened += 1
            // A client that spins would never stop; stop it here, so the count says so.
            if (opened > 20) await never
            if (closing) return
            yield []
            await closed
          }),
        },
      })
      vi.useFakeTimers()
      onTestFinished(() => void vi.useRealTimers())
      const watch = runner.inbox.watch()
      onTestFinished(() => void watch.return?.())
      expect(await watch.next()).toEqual({ value: [], done: false })

      const next = watch.next()
      closing = true
      close()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(opened).toBe(1)

      // The runner is back, on a new session.
      closing = false
      drop()
      await vi.advanceTimersByTimeAsync(100)
      expect(await next).toEqual({ value: [], done: false })
      expect(opened).toBe(2)
    })
  })

  context("refused as not found", () => {
    it("tries again later instead of ending", async () => {
      let opened = 0
      const { runner } = await fakeRunner({
        feedback: {
          watch: api.feedback.watch.handler(async function* () {
            opened += 1
            if (opened === 1) throw new ORPCError("NOT_FOUND", { status: 404 })
            yield []
          }),
        },
      })
      const watch = runner.feedback.watch()
      onTestFinished(() => void watch.return?.())
      expect(await watch.next()).toEqual({ value: [], done: false })
      expect(opened).toBe(2)
    })
  })
})

describe("a call", () => {
  context("whose reply the client can't read", () => {
    it("rejects with a coded wire error", async () => {
      const { runner, send } = await fakeRunner({
        projects: { list: api.projects.list.handler(() => never) },
      })
      const listing = runner.projects.list()
      send("not a message")
      const error = await failure(listing)
      // INTERNAL_SERVER_ERROR while the wire leaves the channel open after an unreadable
      // frame; DISCONNECTED once it closes the channel, as it is to.
      expect(error).toBeInstanceOf(WireError)
      expect(hasCode(error, "DISCONNECTED", "INTERNAL_SERVER_ERROR")).toBe(true)
    })
  })

  context("refused by the runner", () => {
    it("rejects with the runner's code", async () => {
      const { runner } = await fakeRunner({
        projects: {
          list: api.projects.list.handler(() => {
            throw new ORPCError("CLOSING", { status: 503 })
          }),
        },
      })
      expect(hasCode(await failure(runner.projects.list()), "CLOSING")).toBe(true)
    })
  })
})

describe("voice.record", () => {
  context("with more audio than one part holds", () => {
    it("sends each part at its offset into the clip", async () => {
      const parts: { offset: number; length: number }[] = []
      const { runner } = await fakeRunner({
        voice: {
          record: api.voice.record.handler(({ input }) => {
            parts.push({ offset: input.offset, length: atob(input.data).length })
          }),
        },
      })
      const part = (maxVoicePartLength / 4) * 3
      await runner.voice.record(crypto.randomUUID(), 100, new Uint8Array(part * 2 + 5))
      expect(parts).toEqual([
        { offset: 100, length: part },
        { offset: 100 + part, length: part },
        { offset: 100 + part * 2, length: 5 },
      ])
    })
  })
})

describe("an attached terminal", () => {
  context("sent a frame it can't read", () => {
    it("resumes after the last event it read, and takes input again", async () => {
      const terminalId = crypto.randomUUID()
      const resumed: (number | undefined)[] = []
      const written: string[] = []
      const { runner, send } = await fakeRunner({
        terminals: {
          attach: api.terminals.attach.handler(async function* ({ input }) {
            resumed.push(input.afterSequence)
            yield { terminalId, type: "attached", mode: "control" } as const
            const sequence = (input.afterSequence ?? 0) + 1
            yield { terminalId, type: "output", sequence, data: `event ${sequence}` } as const
            await never
          }),
          ack: api.terminals.ack.handler(() => {}),
          write: api.terminals.write.handler(({ input }) => {
            written.push(input.data)
          }),
        },
      })
      const terminal = await runner.terminals.attach(terminalId)
      onTestFinished(() => terminal.detach())
      expect((await terminal.next()).value).toMatchObject({ sequence: 1, data: "event 1" })

      send("not a message")
      expect((await terminal.next()).value).toMatchObject({ sequence: 2, data: "event 2" })
      expect(resumed).toEqual([undefined, 1])
      await terminal.write("x")
      expect(written).toEqual(["x"])
    })
  })

  context("whose reattachment is refused", () => {
    it("ends, and its input rejects with why", async () => {
      const terminalId = crypto.randomUUID()
      let attached = 0
      const { runner, drop } = await fakeRunner({
        terminals: {
          attach: api.terminals.attach.handler(async function* () {
            attached += 1
            // Another client took control while this one was away.
            if (attached > 1) throw new ORPCError("CONTROL_IN_USE", { status: 409 })
            yield { terminalId, type: "attached", mode: "control" } as const
            yield { terminalId, type: "output", sequence: 1, data: "hi" } as const
            await never
          }),
          ack: api.terminals.ack.handler(() => {}),
        },
      })
      const terminal = await runner.terminals.attach(terminalId)
      onTestFinished(() => terminal.detach())
      expect((await terminal.next()).value).toMatchObject({ type: "output", data: "hi" })

      drop()
      const ended = await failure(terminal.next())
      expect(hasCode(ended, "CONTROL_IN_USE")).toBe(true)
      expect(hasCode(await failure(terminal.write("x")), "CONTROL_IN_USE")).toBe(true)
      expect(
        hasCode(await failure(terminal.resize({ cols: 80, rows: 24 })), "CONTROL_IN_USE"),
      ).toBe(true)
    })
  })
})

describe("an attached terminal's control", () => {
  const holder = (terminalId: string, who: "you" | "other" | "none") =>
    ({ type: "control", terminalId, holder: who }) as const

  it("takes control where it is free, else observes, also after a reconnection", async () => {
    const terminalId = crypto.randomUUID()
    const asked: string[] = []
    let held = false
    const { runner, drop } = await fakeRunner({
      terminals: {
        attach: api.terminals.attach.handler(async function* ({ input }) {
          asked.push(input.mode ?? "none")
          if (input.mode === "control" && held)
            throw new ORPCError("CONTROL_IN_USE", { status: 409 })
          yield { terminalId, type: "attached", mode: input.mode ?? "control" } as const
          await never
        }),
        ack: api.terminals.ack.handler(() => {}),
        controls: api.terminals.controls.handler(async function* () {
          yield* []
          await never
        }),
      },
    })
    const first = await runner.terminals.attach(terminalId, { mode: "control-else-observe" })
    onTestFinished(() => first.detach())
    expect(first.mode).toBe("control")
    const heard: string[] = []
    first.onMode((mode) => heard.push(mode))

    // Another client took control while the link was down: this one observes, not fails.
    held = true
    // Reading is what carries the attachment through the reconnection.
    void first.next().catch(() => {})
    drop()
    await vi.waitFor(() => expect(first.mode).toBe("observe"))
    expect(heard).toEqual(["observe"])
    expect(asked).toEqual(["control", "control", "observe"])
    await expect(failure(first.write("x"))).resolves.toSatisfy((error) =>
      hasCode(error, "CONTROL_REQUIRED"),
    )
  })

  it("follows the runner's control news, and takes control on request", async () => {
    const terminalId = crypto.randomUUID()
    const taken: unknown[] = []
    let tell: (holder: "you" | "other" | "none") => void = () => {}
    const { runner } = await fakeRunner({
      terminals: {
        attach: api.terminals.attach.handler(async function* ({ input }) {
          yield { terminalId, type: "attached", mode: input.mode ?? "control" } as const
          await never
        }),
        ack: api.terminals.ack.handler(() => {}),
        controls: api.terminals.controls.handler(async function* () {
          yield holder(terminalId, "other")
          const queue: ReturnType<typeof holder>[] = []
          let wake = () => {}
          tell = (who) => {
            queue.push(holder(terminalId, who))
            wake()
          }
          while (true) {
            if (queue.length) yield queue.shift()!
            // eslint-disable-next-line no-await-in-loop -- Waits for the test's next news.
            else await new Promise<void>((resolve) => (wake = resolve))
          }
        }),
        take: api.terminals.take.handler(({ input }) => {
          taken.push(input)
        }),
      },
    })
    const terminal = await runner.terminals.attach(terminalId, { mode: "control-else-observe" })
    onTestFinished(() => terminal.detach())
    const heard: string[] = []
    terminal.onMode((mode) => heard.push(mode))
    await vi.waitFor(() => expect(terminal.mode).toBe("observe"))

    await terminal.take({ ifIdleMs: 2000 })
    expect(taken).toEqual([{ terminalId, ifIdleMs: 2000 }])
    expect(terminal.mode).toBe("control")

    // Another client took it back, then let go and it came here.
    tell("other")
    await vi.waitFor(() => expect(terminal.mode).toBe("observe"))
    tell("you")
    await vi.waitFor(() => expect(terminal.mode).toBe("control"))
    expect(heard.slice(-3)).toEqual(["control", "observe", "control"])
  })

  it("follows the control news from connect, before anything is attached", async () => {
    let opened = 0
    const { runner } = await fakeRunner({
      terminals: {
        controls: api.terminals.controls.handler(async function* () {
          opened += 1
          yield* []
          await never
        }),
      },
    })
    expect(runner.supports("terminals.controls")).toBe(true)
    await vi.waitFor(() => expect(opened).toBe(1))
  })

  it("takes control at once when the news says nobody holds it, and lives with a refusal", async () => {
    const terminalId = crypto.randomUUID()
    const taken: unknown[] = []
    let refuse = false
    let tell: (who: "other" | "none") => void = () => {}
    const { runner } = await fakeRunner({
      terminals: {
        attach: api.terminals.attach.handler(async function* ({ input }) {
          yield { terminalId, type: "attached", mode: input.mode ?? "control" } as const
          await never
        }),
        ack: api.terminals.ack.handler(() => {}),
        controls: api.terminals.controls.handler(async function* () {
          const queue: ReturnType<typeof holder>[] = []
          let wake = () => {}
          tell = (who) => {
            queue.push(holder(terminalId, who))
            wake()
          }
          while (true) {
            if (queue.length) yield queue.shift()!
            // eslint-disable-next-line no-await-in-loop -- Waits for the test's next news.
            else await new Promise<void>((resolve) => (wake = resolve))
          }
        }),
        take: api.terminals.take.handler(({ input }) => {
          taken.push(input)
          if (refuse) throw new ORPCError("CONTROL_BUSY", { status: 409 })
        }),
      },
    })
    const terminal = await runner.terminals.attach(terminalId, { mode: "control-else-observe" })
    onTestFinished(() => terminal.detach())
    await vi.waitFor(() => expect(tell).not.toBe(undefined))
    tell("other")
    await vi.waitFor(() => expect(terminal.mode).toBe("observe"))
    expect(taken).toEqual([])
    tell("none")
    await vi.waitFor(() => expect(terminal.mode).toBe("control"))
    // No idle limit.
    expect(taken).toEqual([{ terminalId }])

    refuse = true
    tell("other")
    await vi.waitFor(() => expect(terminal.mode).toBe("observe"))
    tell("none")
    await vi.waitFor(() => expect(taken).toHaveLength(2))
    expect(terminal.mode).toBe("observe")
  })

  it("keeps the take refusal's code, and stays observing", async () => {
    const terminalId = crypto.randomUUID()
    const { runner } = await fakeRunner({
      terminals: {
        attach: api.terminals.attach.handler(async function* () {
          yield { terminalId, type: "attached", mode: "observe" } as const
          await never
        }),
        ack: api.terminals.ack.handler(() => {}),
        take: api.terminals.take.handler(() => {
          throw new ORPCError("CONTROL_BUSY", { status: 409 })
        }),
      },
    })
    const terminal = await runner.terminals.attach(terminalId, { mode: "observe" })
    onTestFinished(() => terminal.detach())
    expect(hasCode(await failure(terminal.take({ ifIdleMs: 2000 })), "CONTROL_BUSY")).toBe(true)
    expect(terminal.mode).toBe("observe")
  })
})

describe("History", () => {
  const row = {
    id: "11111111-1111-4111-8111-111111111111",
    projectId: "22222222-2222-4222-8222-222222222222",
    title: "Fix login",
    summary: null,
    handle: "moth",
    agent: "claude" as const,
    program: null,
    cwd: "/shop",
    closedAt: 1_000,
    closedBy: null,
    availability: { state: "ready" as const },
  }

  it("lists a project's closed terminals and follows them from a reset to synced", async () => {
    const { runner } = await fakeRunner({
      history: {
        list: api.history.list.handler(({ input }) =>
          input.projectId === row.projectId ? [row] : [],
        ),
        watch: api.history.watch.handler(async function* () {
          yield { type: "changed" as const, closed: row }
          yield { type: "synced" as const }
          yield { type: "removed" as const, id: row.id, projectId: row.projectId }
        }),
      },
    })
    expect(await runner.history.list({ projectId: row.projectId })).toEqual([row])
    expect(await runner.history.list({ projectId: row.id })).toEqual([])
    const watch = runner.history.watch()
    onTestFinished(() => void watch.return?.())
    const seen: string[] = []
    for (let step = 0; step < 4; step += 1) {
      // eslint-disable-next-line no-await-in-loop -- Events arrive in order.
      const { value } = await watch.next()
      seen.push(value!.type)
    }
    expect(seen).toEqual(["reset", "changed", "synced", "removed"])
  })
})

describe("Works", () => {
  const terminalId = "11111111-1111-4111-8111-111111111111"
  const projectId = "22222222-2222-4222-8222-222222222222"
  const root = "/home/me/.novadeck/worktrees/p/x/web"

  it("asks for a project's file as it would be once its works merge", async () => {
    const asked: unknown[] = []
    const { runner } = await fakeRunner({
      works: {
        preview: api.works.preview.handler(({ input }) => {
          asked.push(input)
          return { main: "a\n", works: [], renames: [] }
        }),
      },
    })
    expect(await runner.works.preview(projectId, "src/a.ts")).toEqual({
      main: "a\n",
      works: [],
      renames: [],
    })
    expect(asked).toEqual([{ projectId, path: "src/a.ts" }])
  })

  it("follows works from a reset to synced, and looks at, shows and closes one by its root", async () => {
    const looked: string[] = []
    const shown: unknown[] = []
    const closed: unknown[] = []
    const { runner } = await fakeRunner({
      works: {
        watch: api.works.watch.handler(async function* () {
          yield { type: "synced" as const }
          yield { type: "removed" as const, root, projectId }
        }),
        look: api.works.look.handler(({ input }) => {
          looked.push(input.root)
        }),
        show: api.works.show.handler(({ input }) => {
          shown.push(input)
          return { itemId: terminalId }
        }),
        close: api.works.close.handler(({ input }) => {
          closed.push(input)
          return { closed: true as const, kept: "refs/novadeck/kept/x", branchDeleted: false }
        }),
      },
    })
    const watch = runner.works.watch()
    onTestFinished(() => void watch.return?.())
    const seen: string[] = []
    for (let step = 0; step < 3; step += 1) {
      // eslint-disable-next-line no-await-in-loop -- Events arrive in order.
      const { value } = await watch.next()
      seen.push(value!.type)
    }
    expect(seen).toEqual(["reset", "synced", "removed"])
    await runner.works.look(root)
    expect(looked).toEqual([root])
    expect(await runner.works.show(root, terminalId)).toEqual({ itemId: terminalId })
    expect(shown).toEqual([{ root, terminalId }])
    expect(await runner.works.close(root, true)).toEqual({
      closed: true,
      kept: "refs/novadeck/kept/x",
      branchDeleted: false,
    })
    expect(closed).toEqual([{ root, force: true }])
  })
})

describe("Works made", () => {
  it("follows each worktree made, with no reset and no synced", async () => {
    const projectId = "22222222-2222-4222-8222-222222222222"
    const { runner } = await fakeRunner({
      works: {
        made: api.works.made.handler(async function* () {
          yield { root: "/w/a", projectId }
          yield { root: "/w/b", projectId }
        }),
      },
    })
    const made = runner.works.made()
    onTestFinished(() => void made.return?.())
    const first = await made.next()
    const second = await made.next()
    expect([first.value, second.value]).toEqual([
      { root: "/w/a", projectId },
      { root: "/w/b", projectId },
    ])
  })
})

describe("a prompt with images", () => {
  const sent = async (at: readonly number[]) => {
    const inputs: unknown[] = []
    const { runner } = await fakeRunner({
      agents: {
        prompt: api.agents.prompt.handler(({ input }) => {
          inputs.push(input)
          return { ref: "r1r1r1r1r1r1r1r1", tracked: true }
        }),
      },
    })
    await runner.agents.prompt(crypto.randomUUID(), "See this: and fix it", {
      images: ["/u/a.png"],
      at,
    })
    return inputs[0]
  }

  it("leaves out the places of images that all lead, as a runner from before them takes", async () => {
    expect(await sent([0])).not.toHaveProperty("at")
  })

  it("gives the places of an image among the words", async () => {
    expect(await sent([10])).toMatchObject({ images: ["/u/a.png"], at: [10] })
  })
})

describe("the person's Send or Stop over a question", () => {
  const inputs = async () => {
    const seen: unknown[] = []
    const { runner } = await fakeRunner({
      agents: {
        prompt: api.agents.prompt.handler(({ input }) => {
          seen.push(input)
          return { ref: "r1r1r1r1r1r1r1r1", tracked: true }
        }),
        interrupt: api.agents.interrupt.handler(({ input }) => {
          seen.push(input)
          return { returned: null }
        }),
      },
    })
    return { runner, seen }
  }

  it("asks the runner to set the question aside only where the caller says so", async () => {
    const { runner, seen } = await inputs()
    const terminalId = crypto.randomUUID()
    await runner.agents.prompt(terminalId, "Do this instead", { setAside: ["q1q1q1q1q1q1q1q1"] })
    await runner.agents.prompt(terminalId, "Continue")
    await runner.agents.interrupt(terminalId, { setAside: ["q1q1q1q1q1q1q1q1"] })
    await runner.agents.interrupt(terminalId)
    expect(seen[0]).toMatchObject({ setAside: ["q1q1q1q1q1q1q1q1"] })
    expect(seen[1]).not.toHaveProperty("setAside")
    expect(seen[2]).toMatchObject({ setAside: ["q1q1q1q1q1q1q1q1"] })
    expect(seen[3]).not.toHaveProperty("setAside")
  })
})

describe("the person's preferences", () => {
  it("sends when the person made a change, or that it is carried, only where given", async () => {
    const seen: unknown[] = []
    const { runner } = await fakeRunner({
      preferences: {
        set: api.preferences.set.handler(({ input }) => {
          seen.push(input)
          return { revision: seen.length }
        }),
      },
    })
    await runner.preferences.set("appearance", '"dusk"', "w", { at: 20, carried: true })
    await runner.preferences.set("appearance", '"noon"', "w")
    expect(seen).toEqual([
      { key: "appearance", value: '"dusk"', writer: "w", at: 20, carried: true },
      { key: "appearance", value: '"noon"', writer: "w" },
    ])
  })
})

describe("supports", () => {
  it("answers for a procedure by its path", async () => {
    const { runner } = await fakeRunner({})
    expect(runner.supports("projects.list")).toBe(true)
  })
})

describe("identity", () => {
  it("is who the runner last reached said it is, and undefined from one that doesn't say", async () => {
    const vps = { id: "6f1c2b9e-3d4a-4b5c-8d6e-7f8091a2b3c4", name: "vps" }
    const laptop = { id: "0b7d4e1a-9c2f-4e3b-a5d6-c7e8f9012345", name: "laptop" }
    let server: typeof vps | undefined = vps
    const { runner, drop } = await fakeRunner({}, { server: () => server })
    expect(runner.identity).toEqual(vps)
    // Cuts the link, then waits for the client to be connected again, past the drop.
    const reconnected = async () => {
      drop()
      let dropped = false
      for await (const status of runner.watch()) {
        if (status.state === "reconnecting") dropped = true
        else if (dropped && status.state === "connected") break
      }
    }
    // Another runner in its place, as one on a port another took over.
    server = laptop
    await reconnected()
    expect(runner.identity).toEqual(laptop)
    // One from before revision 30.
    server = undefined
    await reconnected()
    expect(runner.identity).toBeUndefined()
  })
})

describe("uploads", () => {
  // A runner that keeps each part's place and how many were on their way at once, answering
  // each a moment after it came.
  const receiver = async (revision?: number) => {
    const parts: { at: number | undefined; bytes: number }[] = []
    let open = 0
    let most = 0
    const { runner } = await fakeRunner(
      {
        terminals: {
          upload: api.terminals.upload.handler(async ({ input }) => {
            open += 1
            most = Math.max(most, open)
            await new Promise((resolve) => setTimeout(resolve, 5))
            open -= 1
            if (input.path === undefined) return { path: "/uploads/a/file.bin" }
            parts.push({ at: input.at, bytes: atob(input.data).length })
            return { path: input.path }
          }),
        },
      },
      revision === undefined ? {} : { revision },
    )
    return { runner, parts, most: () => most }
  }
  const terminalId = "4f6b2a3e-9c1d-4e8f-a2b5-6c7d8e9f0a1b"
  const partBytes = (maxUploadPartLength / 4) * 3
  const file = new Uint8Array(partBytes * 9 + 10)

  it("sends later parts several at once, each saying where it goes", async () => {
    const { runner, parts, most } = await receiver()
    await expect(
      runner.terminals.upload(terminalId, { name: "file.bin", data: file }),
    ).resolves.toBe("/uploads/a/file.bin")
    expect(most()).toBe(4)
    expect(parts.map((part) => part.at).toSorted((a, b) => a! - b!)).toEqual(
      Array.from({ length: 9 }, (_, index) => (index + 1) * partBytes),
    )
    expect(parts.reduce((sum, part) => sum + part.bytes, 0)).toBe(file.length - partBytes)
  })

  it("sends them one at a time, in order, to a runner that adds parts as they come", async () => {
    const { runner, parts, most } = await receiver(uploadPartsAtSince - 1)
    await runner.terminals.upload(terminalId, { name: "file.bin", data: file })
    expect(most()).toBe(1)
    expect(parts.map((part) => part.at)).toEqual(Array.from({ length: 9 }, () => undefined))
  })

  it("stops sending once a part is refused", async () => {
    let calls = 0
    const { runner } = await fakeRunner({
      terminals: {
        upload: api.terminals.upload.handler(async ({ input }) => {
          calls += 1
          if (input.path === undefined) return { path: "/uploads/a/file.bin" }
          await new Promise((resolve) => setTimeout(resolve, 5))
          throw new ORPCError("NOT_FOUND", { message: "Gone." })
        }),
      },
    })
    await expect(
      runner.terminals.upload(terminalId, { name: "file.bin", data: file }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    await new Promise((resolve) => setTimeout(resolve, 30))
    // The first part, then the four on their way when the first refusal came.
    expect(calls).toBe(5)
  })
})
