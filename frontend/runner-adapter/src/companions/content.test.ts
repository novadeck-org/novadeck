import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  itemIdOf,
  pageTroublesPerCall,
  PlanUnwritableError,
  type ItemContent,
} from "@novadeck/core/items"
import {
  companionLimits,
  folderMatchLimits,
  maxPageTroubles,
  pageTrouble,
  type ChangeFileDiff,
  type ItemContent as RunnerContent,
  type PlanSaveResult,
  type FilePart,
} from "@novadeck/protocol"
import { WireError } from "@novadeck/wire"
import { vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { channel } from "../testing/channel"
import { startTestRunner } from "../testing/runner"
import { createRunnerCompanions, itemOf, windowOf } from "./content"

const target = { projectId: "p", workspaceSessionId: "s" }
const hero = itemIdOf("hero")

// Items over a runner whose content streams the test feeds.
const following = ({ livePages = false } = {}) => {
  const streams = new Map<string, ReturnType<typeof channel<RunnerContent>>>()
  const asked: {
    readonly itemId: string
    readonly reveal: string | undefined
    readonly within?: string | undefined
  }[] = []
  const attached: { terminalId: string; path: string }[] = []
  const repointed: { itemId: string; path: string }[] = []
  const opened: unknown[] = []
  const projectOpened = {
    item: {
      id: "pi",
      sessionId: "s",
      holder: { windowId: "pw" },
      kind: "file" as const,
      name: "a.ts",
      detail: "src/a.ts",
      path: "/p/src/a.ts",
      url: null,
      lines: null,
      secret: false,
      by: "person" as const,
      from: null,
      version: 2,
      openAsked: true,
      shownAt: 3,
      plan: null,
    },
    window: {
      id: "pw",
      sessionId: "s",
      home: "project" as const,
      itemId: "pi",
      title: "a.ts",
      titleSource: { kind: "default" as const },
    },
  }
  const saves: { itemId: string; text: string; basedOn: string }[] = []
  const rangeAsked: { itemId: string; layers: readonly string[] }[] = []
  const readAsked: { itemId: string; path: string }[] = []
  const changeAsked: { itemId: string; path: string; layers: readonly string[] }[] = []
  let changed: ChangeFileDiff = { run: null }
  let saving: PlanSaveResult = { saved: true, stamp: "b2" }
  const videoAsked: {
    itemId: string
    stamp: string
    offset: number
    reveal?: string
    path?: string
  }[] = []
  const foldersAsked: { terminalId: string; path: string }[] = []
  let videoReturns: FilePart = { state: "changed" }
  let failure: unknown
  const companions = createRunnerCompanions(
    {
      content: (itemId, options) => {
        asked.push({ itemId, reveal: options?.reveal, within: options?.within })
        const stream = channel<RunnerContent>()
        streams.set(itemId, stream)
        return stream.iterator
      },
      changeFile: async (input) => {
        changeAsked.push(input)
        return changed
      },
      changeRange: async (input) => {
        rangeAsked.push(input)
        return { files: [], truncated: false }
      },
      changeRead: async (input) => {
        readAsked.push(input)
      },
      save: async (input) => {
        saves.push(input)
        if (failure) throw failure
        return saving
      },
      openInProject: async (input) => {
        opened.push(input)
        return projectOpened
      },
      pageTrouble: async () => {},
      part: async (input) => {
        videoAsked.push(input)
        return videoReturns
      },
      attach: async (input) => {
        attached.push(input)
        return { ...projectOpened.item, id: "attached", holder: { terminalId: input.terminalId } }
      },
      folders: async (input) => {
        foldersAsked.push(input)
        return [
          { path: "~/render", real: "/home/u/render", count: 7, open: true },
          { path: "~/rest", real: "/home/u/rest", count: folderMatchLimits.counted, open: false },
        ]
      },
      wroteTo: async () => [
        { path: "/tmp/notes", real: "/tmp/notes", handle: "raven", agent: "codex", at: 5 },
        {
          path: "~/.cache/probe",
          real: "/home/u/.cache/probe",
          handle: "kite",
          agent: "agy",
          at: 4,
        },
        { path: "/tmp/copy", real: "/tmp/copy", handle: "moth", agent: "claude", at: 3 },
      ],
      repoint: async (input) => {
        repointed.push(input)
        return { ...projectOpened.item, id: input.itemId, path: input.path, version: 2 }
      },
    },
    { livePages },
  )
  const seen: ItemContent[] = []
  const follow = (reveal?: string, within?: string) =>
    companions.follow(target, hero, { reveal, within }, (content) => seen.push(content))
  return {
    companions,
    asked,
    attached,
    foldersAsked,
    repointed,
    changeAsked,
    rangeAsked,
    readAsked,
    videoAsked,
    videoReturns: (part: FilePart) => {
      videoReturns = part
    },
    changeReturns: (diff: ChangeFileDiff) => {
      changed = diff
    },
    opened,
    projectOpened,
    saves,
    saveFails: (error: unknown) => {
      failure = error
    },
    saveReturns: (result: PlanSaveResult) => {
      saving = result
    },
    seen,
    follow,
    push: (content: RunnerContent) => streams.get(hero)?.push(content),
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("a folder's listing", () => {
  it("is followed for the folder inside it that is asked for, and the top when none is", async () => {
    const app = following()
    app.follow(undefined, "old-runs/notes")
    app.follow()
    app.follow(undefined, "")
    expect(app.asked).toEqual([
      { itemId: "hero", reveal: undefined, within: "old-runs/notes" },
      { itemId: "hero", reveal: undefined, within: undefined },
      { itemId: "hero", reveal: undefined, within: undefined },
    ])
  })

  it("is held as the runner lists it", async () => {
    const app = following()
    app.follow()
    const content = {
      kind: "folder" as const,
      path: "/tmp/render",
      within: "",
      entries: [
        {
          name: "a.png",
          kind: "image" as const,
          size: 3,
          modifiedAt: 1,
          children: null,
          secret: false,
          link: false,
          stamp: "3:1:2",
        },
      ],
      total: 1,
      truncated: false,
    }
    app.push({ state: "ready", stamp: "s", content })
    await settle()
    expect(app.seen).toEqual([{ state: "ready", stamp: "s", content }])
  })
})

describe("a file pointed at another file", () => {
  it("is asked of the runner by its item and the absolute path, and comes back as the same item", async () => {
    const app = following()
    const item = await app.companions.repoint?.(target, hero, "/tmp/render/b.svg")
    expect(app.repointed).toEqual([{ itemId: hero, path: "/tmp/render/b.svg" }])
    expect(item).toMatchObject({ id: hero, path: "/tmp/render/b.svg", version: 2 })
  })
})

describe("a file or folder attached to a terminal", () => {
  it("is asked of the runner by the terminal and its absolute path, and comes back as an item", async () => {
    const app = following()
    const item = await app.companions.attach?.(target, "t1", "/tmp/render")
    expect(app.attached).toEqual([{ terminalId: "t1", path: "/tmp/render" }])
    expect(item).toMatchObject({ id: "attached", holder: { terminalId: "t1" } })
  })
})

describe("a folder's path field", () => {
  it("asks the runner which folders a typed path may be, and says when a folder holds more than was counted", async () => {
    const app = following()
    const found = await app.companions.folders?.(target, "t1", "~/re")
    expect(app.foldersAsked).toEqual([{ terminalId: "t1", path: "~/re" }])
    expect(found).toEqual([
      { path: "~/render", real: "/home/u/render", count: 7, more: false, open: true },
      {
        path: "~/rest",
        real: "/home/u/rest",
        count: folderMatchLimits.counted,
        more: true,
        open: false,
      },
    ])
  })

  it("names the harness of each agent that wrote outside the project by the name people know it by", async () => {
    const app = following()
    const found = await app.companions.wroteTo?.(target, "t1")
    expect(found?.map(({ handle, harness }) => [handle, harness])).toEqual([
      ["raven", "Codex"],
      ["kite", "Antigravity"],
      ["moth", "Claude Code"],
    ])
  })
})

describe("the desktop file manager", () => {
  it("only handles paths on this computer, even when a linked runner shares the desktop", () => {
    const runner = {} as Parameters<typeof createRunnerCompanions>[0]
    const openInFileManager = async () => true
    const here = createRunnerCompanions(runner, { openInFileManager })
    const away = createRunnerCompanions(runner, { openInFileManager, servedOn: () => "server" })
    expect(here.fileManager?.(target)).toBe(openInFileManager)
    expect(away.fileManager?.(target)).toBeUndefined()
    expect(createRunnerCompanions(runner).fileManager?.(target)).toBeUndefined()
  })
})

describe("a picture of a live page", () => {
  // Never asked here: only the picture is.
  const runner = {} as Parameters<typeof createRunnerCompanions>[0]
  const picture = async (page: number, width?: number) => `data:image/jpeg;base64,${page}-${width}`

  it("is the app's to take, where pages load live", async () => {
    const companions = createRunnerCompanions(runner, { livePages: true, picture })
    expect(await companions.picture?.(7, 640)).toBe("data:image/jpeg;base64,7-640")
  })

  it("is none where pages don't load live, or the app takes none", () => {
    expect(createRunnerCompanions(runner, { picture }).picture).toBeUndefined()
    expect(createRunnerCompanions(runner, { livePages: true }).picture).toBeUndefined()
  })
})

describe("a live page made a phone's", () => {
  const runner = {} as Parameters<typeof createRunnerCompanions>[0]
  const phone = async (page: number, asPhone: boolean) => page === 7 && asPhone

  it("is the app's to make, where pages load live, and nothing otherwise", async () => {
    expect(await createRunnerCompanions(runner, { livePages: true, phone }).phone?.(7, true)).toBe(
      true,
    )
    expect(createRunnerCompanions(runner, { phone }).phone).toBeUndefined()
    expect(createRunnerCompanions(runner, { livePages: true }).phone).toBeUndefined()
  })
})

describe("the runner's companion content", () => {
  it("follows what an item holds, revealed only for the file asked", async () => {
    const app = following()
    app.follow("/p/hero.png")
    app.push({
      state: "ready",
      stamp: "1",
      content: { kind: "image", src: "data:image/png;base64," },
    })
    await settle()
    expect(app.asked).toEqual([{ itemId: "hero", reveal: "/p/hero.png" }])
    expect(app.seen).toEqual([
      { state: "ready", stamp: "1", content: { kind: "image", src: "data:image/png;base64," } },
    ])
  })

  it("keeps the stamp for an image the viewer reads in parts", async () => {
    const app = following()
    app.follow()
    app.push({
      state: "ready",
      stamp: "tile",
      content: { kind: "image-parts", mime: "image/jxr", size: 2020 },
    })
    await settle()
    expect(app.seen).toEqual([
      { state: "ready", stamp: "tile", content: { kind: "image", mime: "image/jxr", size: 2020 } },
    ])
  })

  it("loads a page live where the app can", async () => {
    const app = following({ livePages: true })
    app.follow()
    app.push({
      state: "ready",
      stamp: "1",
      content: { kind: "page", url: "http://localhost/", shown: 1 },
    })
    await settle()
    expect(app.seen[0]).toMatchObject({ content: { kind: "page", live: true } })
  })

  it("gives a change as the runner reads it, layer by layer", async () => {
    const app = following({ livePages: true })
    app.follow()
    const content = {
      kind: "changes" as const,
      root: "/repo",
      base: "main",
      truncated: false,
      read: ["a.ts"],
      files: [
        {
          path: "a.ts",
          oldPath: "b.ts",
          status: "renamed" as const,
          added: 1,
          removed: 1,
          reindented: 0,
          binary: false,
          secret: false,
        },
      ],
      layers: [
        {
          id: "uncommitted",
          kind: "uncommitted" as const,
          subject: "",
          time: null,
          added: 1,
          removed: 1,
          truncated: false,
          files: [
            {
              path: "a.ts",
              oldPath: "b.ts",
              status: "renamed" as const,
              added: 1,
              removed: 1,
              reindented: 0,
              binary: false,
              secret: false,
            },
          ],
        },
      ],
    }
    app.push({ state: "ready", stamp: "1", content })
    await settle()
    expect(app.seen).toEqual([{ state: "ready", stamp: "1", content }])
  })

  it("asks the runner for one file of a change for the layers selected, and gives its answer", async () => {
    const app = following()
    const run = {
      layers: ["uncommitted", "abc"],
      file: {
        path: "a.ts",
        oldPath: null,
        status: "modified" as const,
        added: 1,
        removed: 1,
        reindented: 0,
        binary: false,
        secret: false,
      },
      big: false,
      badName: false,
      hunks: [],
      before: "x\n",
      after: "y\n",
    }
    app.changeReturns({ run })

    const diff = await app.companions.changeFile!(target, hero, "a.ts", ["uncommitted", "abc"])

    expect(app.changeAsked).toEqual([
      { itemId: hero, path: "a.ts", layers: ["uncommitted", "abc"] },
    ])
    expect(diff).toEqual({ run })
  })

  it("asks the runner for the files of a range of layers", async () => {
    const app = following()

    await expect(app.companions.changeRange!(target, hero, ["a", "b"])).resolves.toEqual({
      files: [],
      truncated: false,
    })

    expect(app.rangeAsked).toEqual([{ itemId: hero, layers: ["a", "b"] }])
  })

  it("tells the runner a file of a change was read", async () => {
    const app = following()

    await app.companions.changeRead!(target, hero, "a.ts")

    expect(app.readAsked).toEqual([{ itemId: hero, path: "a.ts" }])
  })

  it("gives a plan as the runner says it can be written, without saying when it changed", async () => {
    const app = following()
    app.follow()
    app.push({
      state: "ready",
      stamp: "a1",
      content: {
        kind: "plan",
        text: "# Plan\n",
        truncated: false,
        changedAt: 5,
        writable: true,
        skill: true,
      },
    })
    app.push({
      state: "ready",
      stamp: "a2",
      content: {
        kind: "plan",
        text: "# Plan\n",
        truncated: false,
        changedAt: 5,
        writable: false,
        skill: false,
      },
    })
    await settle()
    expect(app.seen).toEqual([
      {
        state: "ready",
        stamp: "a1",
        content: { kind: "plan", text: "# Plan\n", truncated: false, writable: true, skill: true },
      },
      {
        state: "ready",
        stamp: "a2",
        content: {
          kind: "plan",
          text: "# Plan\n",
          truncated: false,
          writable: false,
          skill: false,
        },
      },
    ])
  })

  it("gives a terminal's shells with their agent as a chat names it", async () => {
    const app = following()
    app.follow()
    const shells = [
      {
        id: "s1",
        command: "pnpm dev",
        since: 10,
        exit: null,
        output: { state: "ready" as const, firstLine: 4, lines: ["ready"], total: 4 },
      },
      {
        id: "s2",
        command: "ls",
        since: 11,
        exit: { at: 12, code: 1 },
        output: { state: "none" as const },
      },
    ]
    app.push({ state: "ready", stamp: "h1", content: { kind: "shells", agent: "codex", shells } })
    await settle()
    expect(app.seen).toEqual([
      { state: "ready", stamp: "h1", content: { kind: "shells", agent: "Codex", shells } },
    ])
  })

  it("saves an edit through the runner, or hands back the plan as it now stands", async () => {
    const app = following()
    await expect(app.companions.save(target, hero, "# New\n", "a1")).resolves.toEqual({
      saved: true,
      stamp: "b2",
    })
    expect(app.saves).toEqual([{ itemId: "hero", text: "# New\n", basedOn: "a1" }])
    app.saveReturns({
      saved: false,
      current: { stamp: "c3", text: "# Theirs\n", truncated: false, skill: true },
    })
    await expect(app.companions.save(target, hero, "# New\n", "a1")).resolves.toEqual({
      saved: false,
      current: {
        stamp: "c3",
        plan: {
          kind: "plan",
          text: "# Theirs\n",
          truncated: false,
          writable: true,
          skill: true,
        },
      },
    })
  })

  it("says why a plan can't be written, and leaves any other failure as it is", async () => {
    const app = following()
    for (const reason of ["gone", "folder", "transcript", "too-large", "not-a-plan", "outside"]) {
      app.saveFails(new WireError("PLAN_UNWRITABLE", "no", { data: { reason } }))
      // eslint-disable-next-line no-await-in-loop -- Each step waits for the one before.
      const rejected = await app.companions.save(target, hero, "# New\n", "a1").catch((e) => e)
      expect(rejected).toBeInstanceOf(PlanUnwritableError)
      expect(rejected.reason).toBe(reason)
    }
    // Without a reason the runner can give, or with another code, the failure may pass.
    const unreasoned = new WireError("PLAN_UNWRITABLE", "no", { data: { reason: "other" } })
    app.saveFails(unreasoned)
    await expect(app.companions.save(target, hero, "# New\n", "a1")).rejects.toBe(unreasoned)
    const dropped = new WireError("DISCONNECTED")
    app.saveFails(dropped)
    await expect(app.companions.save(target, hero, "# New\n", "a1")).rejects.toBe(dropped)
  })

  it("never sends a plan too big for one message to the runner, and says it's too large", async () => {
    const app = following()
    // Within the plan's length, but past a WebSocket message once JSON-escaped.
    const quoted = '"'.repeat(companionLimits.plan - 1024)
    const tooLong = "#".repeat(companionLimits.plan + 1)
    for (const text of [quoted, tooLong]) {
      // eslint-disable-next-line no-await-in-loop -- Each step waits for the one before.
      const rejected = await app.companions.save(target, hero, text, "a1").catch((e) => e)
      expect(rejected).toBeInstanceOf(PlanUnwritableError)
      expect(rejected.reason).toBe("too-large")
    }
    expect(app.saves).toEqual([])
    // A big one that fits goes as usual.
    const fits = "#".repeat(200 * 1024)
    await app.companions.save(target, hero, fits, "a1")
    expect(app.saves.map((each) => each.text.length)).toEqual([fits.length])
  })

  it("passes on a file cut short or pointing past its end", async () => {
    const app = following()
    app.follow()
    const file = {
      kind: "file" as const,
      path: "/p/log",
      firstLine: 1,
      lines: ["a"],
      from: 1,
      to: 1,
      total: null,
      truncated: true,
      clamped: true,
    }
    app.push({ state: "ready", stamp: "1", content: file })
    await settle()
    expect(app.seen[0]).toEqual({ state: "ready", stamp: "1", content: file })
  })

  it("says why each thing can't show", async () => {
    const app = following()
    app.follow()
    const reasons = [
      "missing",
      "unreadable",
      "not-a-file",
      "too-large",
      "binary",
      "secret",
      "gone",
    ] as const
    for (const reason of reasons) app.push({ state: "unavailable", reason, size: 12 })
    await settle()
    expect(app.seen).toEqual(reasons.map((reason) => ({ state: "unavailable", reason, size: 12 })))
  })

  context("a video's parts", () => {
    it("come as the bytes their base64 stands for, asked for from the stamp and offset", async () => {
      const app = following()
      app.videoReturns({ state: "part", data: "AAECA/8=" })
      const part = await app.companions.part?.(target, hero, {
        stamp: "s1",
        offset: 4,
        reveal: undefined,
      })
      expect(part).toEqual({ state: "part", bytes: new Uint8Array([0, 1, 2, 3, 255]) })
      expect(app.videoAsked).toEqual([{ itemId: "hero", stamp: "s1", offset: 4 }])
    })

    it("pass on a changed file, or why it can't be read, and the path revealed", async () => {
      const app = following()
      app.videoReturns({ state: "changed" })
      expect(
        await app.companions.part?.(target, hero, { stamp: "s", offset: 0, reveal: "/v.mp4" }),
      ).toEqual({ state: "changed" })
      expect(app.videoAsked[0]).toMatchObject({ reveal: "/v.mp4" })
      app.videoReturns({ state: "unavailable", reason: "secret" })
      expect(
        await app.companions.part?.(target, hero, {
          stamp: "s",
          offset: 0,
          reveal: undefined,
        }),
      ).toEqual({ state: "unavailable", reason: "secret" })
    })

    it("name a file of a folder item by its path from the folder's top", async () => {
      const app = following()
      app.videoReturns({ state: "part", data: "AAEC" })
      await app.companions.part?.(target, hero, {
        stamp: "s",
        offset: 0,
        reveal: undefined,
        path: "old-runs/a.svg",
      })
      expect(app.videoAsked).toEqual([
        { itemId: "hero", stamp: "s", offset: 0, path: "old-runs/a.svg" },
      ])
    })

    it("hold a video's content as the runner has it", async () => {
      const app = following()
      app.follow()
      const content = { kind: "video" as const, mime: "video/mp4", size: 9, shown: 2, at: 3 }
      app.push({ state: "ready", stamp: "s", content })
      await settle()
      expect(app.seen).toEqual([{ state: "ready", stamp: "s", content }])
    })
  })

  context("a recording", () => {
    it("holds its content as the runner has it, and reads its parts as a video's", async () => {
      const app = following()
      app.follow()
      const content = { kind: "audio" as const, mime: "audio/mpeg", size: 9, shown: 1, at: 2 }
      app.push({ state: "ready", stamp: "s", content })
      await settle()
      expect(app.seen).toEqual([{ state: "ready", stamp: "s", content }])
      app.videoReturns({ state: "part", data: "AAEC" })
      const part = await app.companions.part?.(target, hero, {
        stamp: "s",
        offset: 0,
        reveal: undefined,
      })
      expect(part).toEqual({ state: "part", bytes: new Uint8Array([0, 1, 2]) })
    })
  })

  context("on a real runner", () => {
    it("shows an item it doesn't have, or one deleted since, as gone", async () => {
      const runner = await startTestRunner()
      try {
        const seen: ItemContent[] = []
        const companions = createRunnerCompanions(runner.client.companions)
        companions.follow(target, itemIdOf(crypto.randomUUID()), { reveal: undefined }, (content) =>
          seen.push(content),
        )
        await vi.waitFor(() =>
          expect(seen).toEqual([{ state: "unavailable", reason: "gone", size: null }]),
        )
        const terminal = await runner.client.terminals.create({
          id: crypto.randomUUID(),
          sessionId: runner.listing[0]!.sessions[0]!.session.id,
          cols: 80,
          rows: 24,
        })
        const directory = await mkdtemp(join(tmpdir(), "novadeck-content-"))
        await writeFile(join(directory, "notes.md"), "# Notes\n")
        const item = await runner.client.companions.attach({
          terminalId: terminal.id,
          path: join(directory, "notes.md"),
        })
        const later: ItemContent[] = []
        companions.follow(target, itemIdOf(item.id), { reveal: undefined }, (content) =>
          later.push(content),
        )
        await vi.waitFor(() => expect(later[0]).toMatchObject({ state: "ready" }))
        // Only a plan in a file is written: a file is no plan, and an unknown item no item.
        await expect(
          runner.client.companions.save({ itemId: item.id, text: "x", basedOn: "" }),
        ).rejects.toMatchObject({ code: "PLAN_UNWRITABLE", data: { reason: "not-a-plan" } })
        await expect(
          runner.client.companions.save({ itemId: crypto.randomUUID(), text: "x", basedOn: "" }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" })
        await runner.client.companions.close(item.id)
        await vi.waitFor(() =>
          expect(later.at(-1)).toEqual({ state: "unavailable", reason: "gone", size: null }),
        )
      } finally {
        await runner.close()
      }
    })
  })

  context("a path field on a real runner", () => {
    it("names the folders a typed path may be, and none any agent wrote in yet", async () => {
      const runner = await startTestRunner()
      const directory = await mkdtemp(join(tmpdir(), "novadeck-field-"))
      try {
        const terminal = await runner.client.terminals.create({
          id: crypto.randomUUID(),
          sessionId: runner.listing[0]!.sessions[0]!.session.id,
          cols: 80,
          rows: 24,
        })
        await mkdir(join(directory, "render", "frames"), { recursive: true })
        const companions = createRunnerCompanions(runner.client.companions)
        await expect(
          companions.folders?.(target, terminal.id, join(directory, "re")),
        ).resolves.toEqual([
          {
            path: join(directory, "render"),
            real: await realpath(join(directory, "render")),
            count: 1,
            more: false,
            open: false,
          },
        ])
        await expect(companions.wroteTo?.(target, terminal.id)).resolves.toEqual([])
        await expect(
          companions.folders?.(target, crypto.randomUUID(), join(directory, "re")),
        ).rejects.toMatchObject({ code: "TERMINAL_NOT_FOUND" })
      } finally {
        await runner.close()
        await rm(directory, { recursive: true, force: true })
      }
    })
  })

  it("reports nothing once stopped", async () => {
    const app = following()
    const stop = app.follow()
    stop()
    app.push({ state: "unavailable", reason: "missing", size: null })
    await settle()
    expect(app.seen).toEqual([])
  })

  it("keeps a plan the runner found cut short read-only after a conflict", async () => {
    const app = following()
    app.saveReturns({
      saved: false,
      current: { stamp: "c3", text: "# Long", truncated: true, skill: false },
    })
    await expect(app.companions.save(target, hero, "x", "a1")).resolves.toMatchObject({
      current: { plan: { truncated: true, writable: false } },
    })
  })

  it("opens a file in the session's project window, and maps what the runner made", async () => {
    const app = following()
    const result = await app.companions.openInProject!(target, "src/a.ts", "pw")
    expect(app.opened).toEqual([{ sessionId: "s", path: "src/a.ts", windowId: "pw" }])
    expect(result.item).toMatchObject({ id: "pi", from: null, by: "person", version: 2 })
    expect(result.item).not.toHaveProperty("sessionId")
    expect(result.window).toEqual({
      id: "pw",
      home: "project",
      itemId: "pi",
      name: "a.ts",
      titleSource: { kind: "default" },
    })
  })
})

describe("the runner's items and windows", () => {
  it("name a plan's agent as the person knows it, and leave out the session", () => {
    const item = itemOf({
      id: "plan",
      sessionId: "s",
      holder: { terminalId: "t" },
      kind: "plan",
      name: "Plan",
      detail: "",
      path: "/p/plan.md",
      url: null,
      lines: null,
      secret: false,
      by: "agent",
      from: { terminalId: "t", handle: "moth" },
      version: 2,
      openAsked: false,
      shownAt: 1,
      plan: { agent: "codex", role: "root", source: "text" },
    })
    expect(item).not.toHaveProperty("sessionId")
    expect(item.plan).toEqual({ agent: "Codex", role: "root", source: "text" })
  })

  it("name a window by its title", () => {
    expect(
      windowOf({
        id: "w",
        sessionId: "s",
        itemId: "hero",
        home: "undocked",
        title: "Hero",
        titleSource: { kind: "person" },
      }),
    ).toEqual({
      id: "w",
      home: "undocked",
      itemId: "hero",
      name: "Hero",
      titleSource: { kind: "person" },
    })
  })
})

describe("what a page shows wrong", () => {
  const told = () => {
    const calls: { itemId: string; shown: number; troubles: readonly unknown[] }[] = []
    let failure: unknown
    const companions = createRunnerCompanions({
      content: () => channel<RunnerContent>().iterator,
      changeFile: () => Promise.reject(new Error("unused")),
      changeRange: () => Promise.reject(new Error("unused")),
      changeRead: () => Promise.reject(new Error("unused")),
      save: () => Promise.reject(new Error("unused")),
      openInProject: () => Promise.reject(new Error("unused")),
      repoint: () => Promise.reject(new Error("unused")),
      part: () => Promise.reject(new Error("unused")),
      attach: () => Promise.reject(new Error("unused")),
      folders: () => Promise.reject(new Error("unused")),
      wroteTo: () => Promise.reject(new Error("unused")),
      pageTrouble: async (input) => {
        calls.push(input)
        if (failure) throw failure
        return undefined as never
      },
    })
    return {
      companions,
      calls,
      fails: (error: unknown) => {
        failure = error
      },
    }
  }

  it("tells the runner, as its schema has it, what the page showed wrong", async () => {
    const app = told()
    app.companions.trouble(target, hero, 3, [
      { kind: "error", text: "x".repeat(5000), source: "s".repeat(5000), line: 2.7 },
      { kind: "request", url: "u".repeat(5000), status: 1200, what: "w".repeat(100) },
      { kind: "load", text: "l".repeat(1000) },
    ])
    await settle()
    expect(app.calls).toHaveLength(1)
    const [call] = app.calls
    expect(call).toMatchObject({ itemId: "hero", shown: 3 })
    for (const trouble of call!.troubles) expect(pageTrouble.safeParse(trouble).success).toBe(true)
    expect(call!.troubles[0]).toMatchObject({ kind: "error", line: 2 })
    expect(call!.troubles[1]).toMatchObject({ kind: "request", status: 999 })
  })

  it("tells no more at a time than the runner takes, and nothing when there is nothing", async () => {
    const app = told()
    app.companions.trouble(target, hero, 1, [])
    app.companions.trouble(
      target,
      hero,
      1,
      Array.from({ length: maxPageTroubles + 5 }, () => ({ kind: "load" as const, text: "down" })),
    )
    await settle()
    expect(pageTroublesPerCall).toBe(maxPageTroubles)
    expect(app.calls.map((call) => call.troubles.length)).toEqual([maxPageTroubles])
  })

  it("clips text without splitting a character, and takes a line that isn't a number as 0", async () => {
    const app = told()
    const text = `${"x".repeat(255)}\u{1F600}`
    app.companions.trouble(target, hero, 1, [
      { kind: "load", text },
      { kind: "error", text: "e", source: "s", line: Infinity },
    ])
    await settle()
    const [load, error] = app.calls[0]!.troubles as { text: string; line: number }[]
    expect(load!.text).toBe("x".repeat(255))
    expect(pageTrouble.safeParse(error).success).toBe(true)
    expect(error!.line).toBe(0)
  })

  it("lets it go if the runner won't take it", async () => {
    const app = told()
    app.fails(new WireError("NOT_FOUND", "No such item"))
    expect(() =>
      app.companions.trouble(target, hero, 1, [{ kind: "load", text: "down" }]),
    ).not.toThrow()
    await settle()
    expect(app.calls).toHaveLength(1)
  })
})
