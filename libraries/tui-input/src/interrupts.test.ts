import type { ScreenText } from "@novadeck/emulator/headless"
import { describe, expect, it, vi } from "vitest"

import type { BoxProfile, InputBox } from "./box/box.js"
import { BoxNotCleared, Interrupts, type InterruptHost } from "./interrupts.js"
import type { InputEntry } from "./queue.js"
import { screen as screenOf } from "./testing/screens.js"

const ESC = "\x1b"
const UP = "\x1b[A"
const DOWN = "\x1b[B"
const RECALLED = "history row"
const CLEAR = "<clear>"
const ERASE = "<erase>"
const LEAVE = "<leave>"
const ONE = "<one>"
const PENDING = "Esc again to clear"
const QUEUED = "⎿ Queued"

/**
 * A terminal as interrupts see it: a one-box screen led by `> `, whose text the test sets
 * as each Escape comes (what the TUI puts back), and the keys written to it.
 */
const terminal = (
  options: {
    /** The turn's prompt, as its hooks told it. */
    prompt?: string
    /** What the box holds before the Escape. */
    draft?: string
    /** Whether its turn works, or how it says so as each key comes. */
    working?: boolean | (() => boolean)
    /** Whether the screen shows messages queued behind the turn, or how it does as it's read. */
    queued?: boolean | (() => boolean)
    /** Whether the box says it is cut. */
    cut?: boolean
    /** Whether the box runs off the screen's bottom once it holds text. */
    clipped?: boolean
    /** How the screen says an Escape must wait yet, as it's read. */
    holds?: (screen: ScreenText, prompt?: string) => boolean
    /** Up, as its program takes what is queued: what it does to the box, by the nth Up. */
    takes?: (ups: number) => string | "recall" | undefined
    /** Whether a view stands over the box. */
    overlay?: boolean
    /** Whether the images that lead the box are all Novadeck's own. */
    own?: boolean
    /** Whether a panel stands by it, the keys that take the queue not to go. */
    blocked?: boolean
    /** The box's mode. */
    mode?: "prompt" | "shell"
    /** How long the Escape waits on that, in milliseconds. */
    holdMs?: number
    /** What refuses keys to the terminal, as it's asked. */
    admit?: () => void
    /** Whether the profile has keys that clear its box; they empty it where it `clears`. */
    clear?: boolean
    clears?: boolean
    /**
     * Whether the first clear keys leave the box as it was, its footer saying one more key
     * clears it (a TUI slow to take them, as one TUI's first Escape of a pair), and
     * only a single key then empties it.
     */
    slow?: boolean
    /** What the first clear keys put in the box instead of clearing it. */
    clearBrings?: string
    /** How long after the first clear keys the screen shows any sign of them (a hint). */
    hintAfterMs?: number
    /** What the box holds once the nth Escape has come. */
    /** The most rows the box shows of a taller text, as its TUI's `viewport` says. */
    viewport?: number
    after?: (escapes: number) => string | undefined
    /** A row far from the box that counts up by itself, which the profile's calm reads without. */
    ticking?: boolean
    /**
     * How long the event loop stalls, once, on the first read 200 ms after the first key
     * written, as a loaded runner's does: past the time the keys are given, before their sign.
     */
    stallMs?: number
    /** The key that stops a turn, where it is not Escape. */
    stop?: string
    /** How long after Up what it takes shows in the box (at once if absent). */
    takeAfterMs?: number
    /** What the person types once the box has read the same text twice, as the clear is decided. */
    typesOnSteady?: string
    /** How many reads running of the same text come before they show (2 if absent). */
    steadyReads?: number
    /** How long after an interrupt the next one of the terminal waits, in milliseconds. */
    settleMs?: number
    /** Whether what Up takes puts the box in its shell mode. */
    shellOnceTaken?: boolean
    /**
     * How many of the first shell-leaving keys empty the box but leave it in its shell mode,
     * as opencode's Backspace lost behind a Ctrl-C it took late.
     */
    leavesLost?: number
    /** The lines of the one queued message the screen shows in full before Up, where it does. */
    shows?: readonly string[] | undefined
    /** The host's own prompt that waits with those lines, as `queuedWords` tells it. */
    knows?: ((lines: readonly string[]) => string | undefined) | undefined
    /** Whether the queued message's row stays on the screen after Up. */
    lingers?: boolean
    /** Whether its queue may not show (`unseenQueue`), and whether the host knows of one. */
    unseenQueue?: boolean
    hostQueued?: boolean
  } = {},
) => {
  const began = Date.now()
  let box = options.draft ?? ""
  let pending = false
  let recalled = false
  let ups = 0
  let leavesLost = options.leavesLost ?? 0
  let stuckInShell = false
  const typed: string[] = []
  // When each key was typed, in milliseconds since the terminal was made.
  const typedAt: number[] = []
  const written: string[] = []
  // Whether the person's keys were held as each key was written.
  const heldAtWrites: boolean[] = []
  const profile: BoxProfile = {
    read: (screen: ScreenText): InputBox | undefined => {
      const first = screen.rows.findIndex((row) => row.startsWith("> "))
      if (first < 0) return undefined
      let last = first
      while (screen.rows[last + 1]?.startsWith("  ")) last += 1
      const lines = screen.rows.slice(first, last + 1).map((row) => row.slice(2))
      const mode =
        stuckInShell || (options.shellOnceTaken && box !== "")
          ? "shell"
          : (options.mode ?? "prompt")
      const text = lines.join("\n").trimEnd()
      return { text, mode, first, last, ...(options.clipped && text !== "" && { clipped: true }) }
    },
    stands: (text: string) => /\[(?:Image|Pasted text)/.test(text),
    textWidth: (columns) => columns - 3,
    collapsed: ({ text }) => /^\[Pasted text #\d+ \+\d+ lines\]$/.test(text),
    ...(options.cut ? { cut: ({ text }: InputBox) => text.startsWith("↑") } : {}),
    ...(options.clear === false
      ? {}
      : {
          clear: (_box: InputBox, screen?: ScreenText) =>
            screen?.rows.includes(PENDING) ? ONE : CLEAR,
          erase: () => ERASE,
        }),
    shell: { expands: true, starts: false, footer: () => false, leave: () => LEAVE },
    queued: () =>
      typeof options.queued === "function" ? options.queued() : options.queued === true,
    ...(options.takes === undefined
      ? {}
      : {
          takeQueued: {
            keys: UP,
            recalled: (screen: ScreenText) => screen.rows.includes(RECALLED),
            leave: DOWN,
            blocked: () => options.blocked === true,
            // Up must have taken the queued words into the box as a paste.
            ...(options.shows && {
              shown: (before: ScreenText, taken: ScreenText) =>
                before.rows.includes(QUEUED) &&
                taken.rows.some((row) => row.startsWith("> [Pasted text #"))
                  ? options.shows
                  : undefined,
              waiting: (screen: ScreenText) => screen.rows.includes(QUEUED),
            }),
            stands: (text: string) => {
              const count = /^\[Pasted text #\d+ \+(\d+) lines\]$/.exec(text)?.[1]
              return count === undefined ? undefined : Number(count)
            },
          },
        }),
    ...(options.holds === undefined
      ? {}
      : { escapeHold: { holds: options.holds, ms: options.holdMs ?? 60_000 } }),
    collapses: () => false,
    overlay: () => options.overlay === true,
    ...(options.viewport === undefined ? {} : { viewport: () => options.viewport! }),
    room: (rows) => rows - 3,
    still: (rows) => rows.map((row) => row.replace(/^agent \d+s$/, "agent")),
    ...(options.unseenQueue && { unseenQueue: true as const }),
    ...(options.stop !== undefined && { stop: options.stop }),
  }
  // How many reads running have shown the box holding the same text.
  let typesOnSteady = options.typesOnSteady
  let typesAfter: { looks: number; text: string } | undefined
  let steady = 0
  let last: string | undefined
  let wroteAt: number | undefined
  let stalled = false
  // The input holds an entry took, and whether one is in force.
  const holds: { held: boolean; settled: boolean }[] = []
  // The person's keys a hold kept back, which go out as it lets go and show a moment later.
  const keptBack: string[] = []
  const letGo = () => {
    for (const text of keptBack.splice(0)) setTimeout(() => (box = text), 30).unref()
  }
  const host: InterruptHost = {
    admit: () => options.admit?.(),
    working: () =>
      typeof options.working === "function" ? options.working() : options.working !== false,
    alive: () => true,
    profile: () => profile,
    prompt: () => options.prompt,
    screen: () => {
      if (
        options.stallMs !== undefined &&
        !stalled &&
        wroteAt !== undefined &&
        Date.now() - wroteAt >= 200
      ) {
        stalled = true
        const until = Date.now() + options.stallMs
        // A synchronous stall, as a loaded runner's, which holds the timers back with it.
        while (Date.now() < until) continue
      }
      if (typesAfter && (typesAfter.looks -= 1) < 0) {
        box = typesAfter.text
        typesAfter = undefined
      }
      if (typesOnSteady !== undefined && steady >= (options.steadyReads ?? 2)) {
        box = typesOnSteady
        typesOnSteady = undefined
      }
      steady = box !== "" && box === last ? steady + 1 : box === "" ? 0 : 1
      last = box
      return Promise.resolve(
        screenOf({
          rows: [
            options.ticking ? `agent ${Math.floor((Date.now() - began) / 50)}s` : "header",
            ...box.split("\n").map((line, index) => `${index === 0 ? ">" : " "} ${line}`),
            recalled ? RECALLED : pending ? PENDING : "footer",
            ...(options.shows && (ups === 0 || options.lingers) ? [QUEUED] : []),
          ],
        }),
      )
    },
    type: (_id, data) => {
      typed.push(data)
      typedAt.push(Date.now() - began)
      const next = options.after?.(typed.length)
      if (next !== undefined) box = next
      return true
    },
    ...(options.own !== undefined && { ownImages: () => options.own! }),
    ...(options.knows && { queuedWords: (_id, lines) => options.knows!(lines) }),
    ...(options.hostQueued !== undefined && { queuedUnseen: () => options.hostQueued! }),
    write: (_id, data) => {
      written.push(data)
      wroteAt ??= Date.now()
      heldAtWrites.push(holds.some((hold) => hold.held))
      if (data === UP) {
        ups += 1
        const took = options.takes?.(ups)
        const take = () => {
          if (took === "recall") {
            recalled = true
            box = options.prompt ?? "An earlier prompt"
          } else if (took !== undefined) box = took
        }
        if (options.takeAfterMs === undefined) take()
        else setTimeout(take, options.takeAfterMs).unref()
        return true
      }
      if (data === DOWN) {
        recalled = false
        box = ""
        return true
      }
      if (data === LEAVE && options.clears !== false) {
        box = ""
        stuckInShell = leavesLost > 0
        if (leavesLost > 0) leavesLost -= 1
      } else if (data === ERASE && options.clears !== false) box = ""
      else if (data === CLEAR && options.clearBrings !== undefined && written.length === 1)
        box = options.clearBrings
      else if (data === CLEAR && options.slow) {
        if (options.hintAfterMs === undefined) pending = true
        else setTimeout(() => (pending = true), options.hintAfterMs).unref()
      } else if (data === CLEAR && options.clears !== false) box = ""
      else if (data === ONE) {
        box = ""
        pending = false
      }
      return true
    },
  }
  const interrupts = new Interrupts(host, {
    restoreMs: 600,
    restoreCalmMs: 100,
    settleMs: options.settleMs ?? 0,
    queuedTurnMs: 1_000,
  })
  const entry: InputEntry = {
    hold: () => {
      const hold = { held: true, settled: false }
      holds.push(hold)
      return {
        release: () => {
          hold.held = false
          letGo()
        },
        settle: () => {
          Object.assign(hold, { held: false, settled: true })
          letGo()
        },
        settleAfter: () => {},
        holding: () => hold.held,
        discard: () => {},
      }
    },
  }
  return {
    interrupt: () => interrupts.interrupt("terminal"),
    /** The interrupt in its turn of the input queue, which holds the person's keys. */
    interruptIn: () => interrupts.interrupt("terminal", entry),
    holds,
    heldAtWrites,
    typed,
    typedAt,
    written,
    // The person's own typing, which the box shows.
    personTypes: (text: string) => {
      box = text
    },
    /** The box as the nth look at the screen from now finds it, as a key just typed. */
    personTypesAfter: (looks: number, text: string) => {
      typesAfter = { looks, text }
    },
    /** What the program puts in the box this long from now. */
    boxAfter: (ms: number, text: string) => {
      setTimeout(() => (box = text), ms).unref()
    },
    /** The person's keys, `ms` from now: at once, or kept back by a hold until it lets go. */
    keysAfter: (ms: number, text: string) => {
      setTimeout(() => {
        if (holds.some((hold) => hold.held)) keptBack.push(text)
        else box = text
      }, ms).unref()
    },
  }
}

describe("interrupts", () => {
  it("presses nothing at a turn that is not working", async () => {
    const t = terminal({ working: false, prompt: "Say hi" })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([])
    expect(t.written).toEqual([])
  })

  it("presses the program's stop key over a draft", async () => {
    const t = terminal({
      draft: "my draft",
      prompt: "Say hi",
      stop: "\x03",
      after: () => "my draft Say hi",
    })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual(["\x03"])
    expect(t.written).toEqual([])
  })

  it("presses Escape over a draft and leaves the box alone, returning nothing", async () => {
    const t = terminal({ draft: "my draft", prompt: "Say hi", after: () => "my draft Say hi" })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([ESC])
    expect(t.written).toEqual([])
  })

  it("clears the turn's own prompt that the TUI put back, and returns nothing", async () => {
    const t = terminal({ prompt: "Say hi", after: () => "Say hi" })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([ESC])
    expect(t.written).toEqual([CLEAR])
  })

  it("leaves the turn's prompt put back with an image the person pasted in the terminal, as the hook told it too", async () => {
    const t = terminal({ prompt: "[Image #1] fix this", after: () => "[Image #1] fix this" })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it("leaves the turn's prompt put back with an image the person pasted in the terminal", async () => {
    const t = terminal({ prompt: "fix this", after: () => "[Image #1] fix this" })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it("clears the turn's prompt put back with an image that is all Novadeck's own", async () => {
    const t = terminal({ own: true, prompt: "fix this", after: () => "[Image #1] fix this" })
    expect(await t.interrupt()).toEqual({ returned: undefined, images: 1 })
    expect(t.written).toEqual([CLEAR])
  })

  it("clears the turn's prompt put back with images among its words that are all Novadeck's own", async () => {
    const text = "See this: [Image #1] and fix it"
    const t = terminal({ own: true, prompt: text, after: () => text })
    expect(await t.interrupt()).toEqual({ returned: undefined, images: 1 })
    expect(t.written).toEqual([CLEAR])
  })

  it("leaves the turn's prompt put back with an image the person pasted among its words", async () => {
    const text = "See this: [Image #1] and fix it"
    const t = terminal({ prompt: text, after: () => text })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it("leaves the box and says so where its TUI has no keys to clear it", async () => {
    const t = terminal({ clear: false, prompt: "Say hi", after: () => "Say hi" })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it("leaves a placeholder that is not for the turn's own prompt, and says so", async () => {
    const t = terminal({ prompt: "Say hi", after: () => "[Pasted text #1 +4 lines]" })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it("leaves a placeholder for a long prompt, which no TUI is known to put back", async () => {
    const t = terminal({ prompt: "Say hi\nthere", after: () => "[Pasted text #1 +4 lines]" })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it("clears the tail of a prompt too tall for the box, which is the turn's own, and returns nothing", async () => {
    const prompt = ["Hold on", "two", "three", "four", "five"].join("\n")
    const t = terminal({ viewport: 3, prompt, after: () => "three\nfour\nfive" })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.written).toEqual([CLEAR])
  })

  it("returns the words of a box shorter than the TUI's tallest, though they end the prompt", async () => {
    const prompt = ["Hold on", "two", "three", "four", "five"].join("\n")
    const t = terminal({ viewport: 3, prompt, after: () => "four\nfive" })
    expect(await t.interrupt()).toEqual({ returned: "four\nfive" })
    expect(t.written).toEqual([CLEAR])
  })

  it("leaves words queued in the box, and says so, where it may show only their tail", async () => {
    const t = terminal({
      queued: true,
      viewport: 2,
      prompt: "Hold on",
      after: () => "Queued eight\nQueued nine",
    })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it.each([
    ["queued", { queued: true }],
    ["the turn's own, too tall to tell", { queued: false }],
  ])("leaves a box that says it is cut, and says so: %s", async (_what, extra) => {
    const t = terminal({
      ...extra,
      cut: true,
      prompt: "Hold on",
      after: () => "↑ 10 more lines\nline eleven",
    })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it.each([
    ["queued", { queued: true }],
    ["a draft beside the turn's own", { queued: false }],
  ])("leaves a box run off the screen's bottom, and says so: %s", async (_what, extra) => {
    const t = terminal({
      ...extra,
      clipped: true,
      prompt: "Hold on",
      after: () => "Queued eight\nQueued nine",
    })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it("gives back words queued that are shorter than the box's viewport", async () => {
    const t = terminal({ queued: true, viewport: 3, prompt: "Hold on", after: () => "Queued beta" })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta" })
  })

  it("takes no box for full on a screen too small to know its viewport, returning the words that end the prompt", async () => {
    const prompt = ["Hold on", "two", "three"].join("\n")
    for (const viewport of [-2, 0, 1]) {
      const t = terminal({ viewport, prompt, after: () => "three" })
      // eslint-disable-next-line no-await-in-loop -- One after the other.
      expect(await t.interrupt()).toEqual({ returned: "three" })
    }
  })

  it("returns the words of a tall box that do not end the prompt", async () => {
    const t = terminal({ viewport: 2, prompt: "Hold on\ntwo\nthree", after: () => "one\nthree" })
    expect(await t.interrupt()).toEqual({ returned: "one\nthree" })
  })

  it("says so when the clear keys leave the box holding text", async () => {
    const t = terminal({ clears: false, prompt: "Say hi", after: () => "Say hi" })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([CLEAR, CLEAR, CLEAR])
  })

  it("writes a single key for the clear its footer says is half done, not the pair again", async () => {
    const t = terminal({ slow: true, prompt: "Say hi", after: () => "Say hi" })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.written).toEqual([CLEAR, ONE])
  })

  it("waits for a TUI slow to take the first clear keys, not writing a pair over them", async () => {
    // The screen shows no sign of them for longer than the calm a box is given, as one TUI did
    // on a busy Windows machine; its hint then says one more key clears it.
    const t = terminal({ slow: true, hintAfterMs: 300, prompt: "Say hi", after: () => "Say hi" })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.written).toEqual([CLEAR, ONE])
  })

  it("writes the keys again once nothing of them shows within the time it waits", async () => {
    const t = terminal({ slow: true, hintAfterMs: 5_000, prompt: "Say hi", after: () => "Say hi" })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([CLEAR, CLEAR, CLEAR])
  })

  it("presses Escape again for queued messages and returns what came back, cleared", async () => {
    const t = terminal({
      queued: true,
      prompt: "Hold on",
      after: (escapes) => (escapes === 2 ? "Queued beta\nQueued gamma" : undefined),
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta\nQueued gamma" })
    expect(t.typed).toEqual([ESC, ESC])
    expect(t.written).toEqual([CLEAR])
  })

  it("holds its first Escape while the profile says so", async () => {
    const started = Date.now()
    const t = terminal({
      queued: true,
      holds: () => Date.now() - started < 200,
      prompt: "Hold on",
      after: (escapes) => (escapes === 2 ? "Queued beta\nQueued gamma" : undefined),
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta\nQueued gamma" })
    expect(t.typed).toEqual([ESC, ESC])
    expect(t.typedAt[0]).toBeGreaterThanOrEqual(190)
  })

  it("asks the profile with the turn's prompt, at each look of the hold", async () => {
    const prompts: (string | undefined)[] = []
    const t = terminal({
      prompt: "Hold on",
      holds: (_screen, prompt) => prompts.push(prompt) < 3,
    })
    await t.interrupt()
    expect(prompts).toEqual(["Hold on", "Hold on", "Hold on"])
    expect(t.typed).toEqual([ESC])
  })

  it("asks the profile with no prompt where the host knows none", async () => {
    const prompts: (string | undefined)[] = []
    const t = terminal({ holds: (_screen, prompt) => prompts.push(prompt) < 0 })
    await t.interrupt()
    expect(prompts).toEqual([undefined])
  })

  describe("taking what is queued", () => {
    const taken = (extra: Parameters<typeof terminal>[0] = {}) => {
      let took = false
      return terminal({
        queued: () => !took,
        prompt: "Hold on",
        takes: () => {
          took = true
          return "Queued beta\nQueued gamma"
        },
        ...extra,
      })
    }

    it("takes it into the box before any Escape, stops the turn and gives it back", async () => {
      const t = taken()
      expect(await t.interruptIn()).toEqual({ returned: "Queued beta\nQueued gamma" })
      expect(t.written).toEqual([UP, ERASE])
      expect(t.typed).toEqual([ESC])
    })

    it("looks once more after a stall that outlasts the time the take is given", async () => {
      // The queue shows in the box 300 ms after Up, as the loop stalls past the 600 ms it waits:
      // the read that straddled the stall shows the box empty, the one after it doesn't.
      const t = taken({ takeAfterMs: 300, stallMs: 600 })
      expect(await t.interruptIn()).toEqual({ returned: "Queued beta\nQueued gamma" })
      expect(t.written).toEqual([UP, ERASE])
      expect(t.typed).toEqual([ESC])
    })

    describe("where the program takes a queued message back as a placeholder", () => {
      const lines = ["Queued beta", "second", "third", "fourth", "fifth"]
      const words = lines.join("\n")
      const placeholder = "[Pasted text #1 +4 lines]"
      const pasted = (extra: Parameters<typeof terminal>[0] = {}) => {
        let took = false
        return terminal({
          queued: () => !took,
          prompt: "Hold on",
          takes: () => {
            took = true
            return placeholder
          },
          shows: lines,
          knows: (seen) => (seen.join("\n") === words ? words : undefined),
          ...extra,
        })
      }

      it("gives back the words the screen and the host agree it stands for, and clears it", async () => {
        const t = pasted()
        expect(await t.interruptIn()).toEqual({ returned: words })
        expect(t.written).toEqual([UP, ERASE])
      })

      it("leaves it where the queued row stays up after Up, the queue not whole in the box", async () => {
        const t = pasted({ lingers: true })
        await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
        expect(t.written).toEqual([UP])
      })

      it("leaves it where the words carry an image mark, which taking them back would drop", async () => {
        const marked = ["Queued [Image #1] beta", ...lines.slice(1)]
        const t = pasted({ shows: marked, knows: (seen) => seen.join("\n") })
        await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
        expect(t.written).toEqual([UP])
      })

      it("leaves it in the box where no message was shown queued in full", async () => {
        const t = pasted({ shows: undefined })
        await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
        expect(t.written).toEqual([UP])
      })

      it("leaves it where the placeholder's count is not the shown message's lines", async () => {
        const t = pasted({ shows: lines.slice(0, 4) })
        await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
        expect(t.written).toEqual([UP])
      })

      it("leaves it where the host knows no one prompt of its own with those lines", async () => {
        const t = pasted({ knows: () => undefined })
        await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
        expect(t.written).toEqual([UP])
      })

      it("leaves it where the host has no way to tell", async () => {
        const t = pasted({ knows: undefined })
        await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
        expect(t.written).toEqual([UP])
      })

      it("leaves a placeholder with no count, which names no lines to compare", async () => {
        let took = false
        const t = terminal({
          queued: () => !took,
          prompt: "Hold on",
          takes: () => {
            took = true
            return "[Pasted text #1]"
          },
          shows: lines,
          knows: () => words,
        })
        await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
        expect(t.written).toEqual([UP])
      })

      it("leaves a placeholder in a box that was in its shell mode", async () => {
        const t = pasted({ shellOnceTaken: true })
        await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
        expect(t.written).toEqual([UP])
      })
    })

    it("clears with keys that open nothing, whenever they land, and only one Escape", async () => {
      const t = taken()
      await t.interruptIn()
      expect(t.written).not.toContain(CLEAR)
      expect(t.written).not.toContain(ONE)
      expect(t.typed).toEqual([ESC])
    })

    it("leaves a shell mode a queued command took the box to, and gives that command back", async () => {
      let took = false
      const t = terminal({
        queued: () => !took,
        prompt: "Hold on",
        shellOnceTaken: true,
        takes: () => {
          took = true
          return "echo hi"
        },
      })
      expect(await t.interruptIn()).toEqual({ returned: "!echo hi" })
      expect(t.written).toEqual([UP, LEAVE])
    })

    it("leaves the shell mode again where its keys emptied the box but left it in the mode", async () => {
      let took = false
      const t = terminal({
        queued: () => !took,
        prompt: "Hold on",
        shellOnceTaken: true,
        leavesLost: 1,
        takes: () => {
          took = true
          return "echo hi"
        },
      })
      expect(await t.interruptIn()).toEqual({ returned: "!echo hi" })
      expect(t.written).toEqual([UP, LEAVE, LEAVE])
    })

    it("waits out the settle after its Escape before the next Stop looks", async () => {
      const t = taken({ settleMs: 400 })
      await t.interruptIn()
      const at = Date.now()
      await t.interruptIn()
      expect(Date.now() - at).toBeGreaterThanOrEqual(350)
    })

    it("holds the person's keys from before it takes to the end of the clear, by one hold", async () => {
      const t = taken()
      await t.interruptIn()
      expect(t.heldAtWrites).toEqual([true, true])
      expect(t.holds).toEqual([{ held: false, settled: true }])
    })

    it("needs no Escape where the turn ended as it took", async () => {
      let took = false
      const t = terminal({
        queued: () => !took,
        working: () => !took,
        takes: () => {
          took = true
          return "Queued beta"
        },
      })
      expect(await t.interruptIn()).toEqual({ returned: "Queued beta" })
      expect(t.typed).toEqual([])
      expect(t.written).toEqual([UP, ERASE])
    })

    it("gives no hold to wait out where it took: the Escape needs none", async () => {
      const holds = vi.fn<() => boolean>(() => true)
      const t = taken({ holds })
      await t.interruptIn()
      expect(holds).not.toHaveBeenCalled()
    })

    it.each([
      ["over a draft", { draft: "my draft" }],
      ["with no queue shown", { queued: false }],
      ["in a shell mode's box", { mode: "shell" as const }],
      ["under a view", { overlay: true }],
      ["beside a panel of its own", { blocked: true }],
    ])("presses no Up %s", async (_what, extra) => {
      const t = taken(extra)
      await t.interruptIn()
      expect(t.written).not.toContain(UP)
    })

    it("presses no Up where a key of the person's shows at the look under the hold", async () => {
      let looks = 0
      const t = terminal({
        queued: () => (looks += 1) < 2,
        prompt: "Hold on",
        takes: () => "Queued beta",
      })
      t.personTypesAfter(1, "my draft")
      await t.interruptIn()
      expect(t.written).not.toContain(UP)
    })

    it("leaves a recall where the queue had gone by the key, and stops the turn as ever", async () => {
      let took = false
      const t = terminal({
        queued: () => !took,
        prompt: "Hold on",
        takes: () => {
          took = true
          return "recall"
        },
      })
      expect(await t.interruptIn()).toEqual({ returned: undefined })
      expect(t.written[0]).toBe(UP)
      expect(t.written[1]).toBe(DOWN)
      expect(t.typed).toEqual([ESC])
    })

    it("falls back on the hold where the key took nothing, its row still up", async () => {
      const started = Date.now()
      const t = terminal({
        queued: true,
        prompt: "Hold on",
        takes: () => undefined,
        holds: () => Date.now() - started < 900,
        after: (escapes) => (escapes === 2 ? "Queued beta" : undefined),
      })
      expect(await t.interruptIn()).toEqual({ returned: "Queued beta" })
      expect(t.written.filter((key) => key === UP)).toHaveLength(1)
      expect(t.typed).toEqual([ESC, ESC])
      expect(t.typedAt[0]).toBeGreaterThanOrEqual(880)
    })

    it("lets the person's keys go where the key took nothing, before the fallback's wait", async () => {
      const t = terminal({ queued: true, prompt: "Hold on", takes: () => undefined })
      await t.interruptIn()
      expect(t.holds[0]?.settled).toBe(true)
    })

    it("says so where what it took can't be cleared", async () => {
      const t = taken({ clear: false })
      await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
      expect(t.typed).toEqual([ESC])
    })

    it("leaves it in the box, and says so, where the box may hold more than it shows", async () => {
      let took = false
      const t = terminal({
        queued: () => !took,
        viewport: 2,
        takes: () => {
          took = true
          return "Queued eight\nQueued nine"
        },
      })
      await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
      expect(t.written).toEqual([UP])
      expect(t.holds[0]?.settled).toBe(true)
    })

    it("lets the person's keys go where the terminal refuses the keys", async () => {
      let admits = 0
      const t = terminal({
        queued: true,
        takes: () => "Queued beta",
        admit: () => {
          admits += 1
          if (admits > 1) throw new Error("refused")
        },
      })
      await expect(t.interruptIn()).rejects.toThrow("refused")
      expect(t.written).toEqual([])
      expect(t.holds.every(({ settled }) => settled)).toBe(true)
    })

    it("leaves it in the box, and says so, where it shows only as a placeholder", async () => {
      let took = false
      const t = terminal({
        queued: () => !took,
        takes: () => {
          took = true
          return "[Pasted text #1 +39 lines]"
        },
      })
      await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
      expect(t.written).toEqual([UP])
    })

    it("leaves it in the box, and says so, where clearing would lose an image beside its words", async () => {
      let took = false
      const t = terminal({
        queued: () => !took,
        takes: () => {
          took = true
          return "look at [Image #1] this"
        },
      })
      await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
      expect(t.written).toEqual([UP])
    })

    it("leaves it in the box where the placeholders leading it are not all Novadeck's own", async () => {
      let took = false
      const t = terminal({
        queued: () => !took,
        takes: () => {
          took = true
          return "[Image #1] look at this"
        },
      })
      await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
    })

    it("gives back a message led by the placeholders of its images, which the caller knows", async () => {
      let took = false
      const t = terminal({
        own: true,
        queued: () => !took,
        takes: () => {
          took = true
          return "[Image #1] look at this"
        },
      })
      expect(await t.interruptIn()).toEqual({ returned: "[Image #1] look at this" })
    })

    it("gives back a message with its images among the words, which the caller knows", async () => {
      let took = false
      const t = terminal({
        own: true,
        queued: () => !took,
        takes: () => {
          took = true
          return "look at [Image #1] this"
        },
      })
      expect(await t.interruptIn()).toEqual({ returned: "look at [Image #1] this" })
    })

    it("gives the screen time to show what the hold let go, and leaves that as a draft", async () => {
      const t = terminal({ queued: true, prompt: "Hold on", takes: () => undefined })
      // Typed while the keys took nothing, kept back, the person's words reach the box once let go.
      t.keysAfter(300, "my own words")
      expect(await t.interruptIn()).toEqual({ returned: undefined })
      expect(t.written).toEqual([UP])
    })

    it("settles what it holds where the turn's Escape is refused", async () => {
      let took = false
      let looks = 0
      const t = terminal({
        queued: () => !took,
        admit: () => {
          if (took && (looks += 1) > 0) throw new Error("A dialog came up")
        },
        takes: () => {
          took = true
          return "Queued beta"
        },
      })
      await expect(t.interruptIn()).rejects.toThrow("A dialog came up")
      expect(t.holds[0]?.settled).toBe(true)
    })

    it("leaves a queue alone where the profile takes none, and the person's keys free", async () => {
      const t = terminal({ queued: true, prompt: "Hold on", after: () => "Queued beta" })
      await t.interruptIn()
      expect(t.written).not.toContain(UP)
      // Only the clear holds them, as ever, not the wait for the queued turn.
      expect(t.holds).toEqual([{ held: false, settled: true }])
    })
  })

  describe("what comes back to the box late", () => {
    // The Escape put nothing back as the box settled, and no turn started: the words are in
    // the box only by the wait's end.
    it("is given back with the person's keys held from before the Escape", async () => {
      const t = terminal({
        queued: () => true,
        prompt: "Hold on",
        takes: () => undefined,
        working: (() => {
          let looks = 0
          return () => (looks += 1) < 3
        })(),
      })
      t.boxAfter(1_100, "Queued beta\nQueued gamma")
      expect(await t.interruptIn()).toEqual({ returned: "Queued beta\nQueued gamma" })
      expect(t.typed).toEqual([ESC])
      expect(t.holds.every(({ settled }) => settled)).toBe(true)
    })

    it("stays in the box where clearing would lose what stands in it", async () => {
      const t = terminal({
        queued: () => true,
        prompt: "Hold on",
        takes: () => undefined,
        working: (() => {
          let looks = 0
          return () => (looks += 1) < 3
        })(),
      })
      t.boxAfter(1_100, "look at [Image #1] this")
      await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
      expect(t.written).not.toContain(CLEAR)
    })

    // pi shows a prompt queued only once a person's extensions are through with it; the host
    // knows it gave one, and the program puts it back in the box after the Escape.
    it("is given back for a queue its screen never showed, the host knowing of it", async () => {
      const t = terminal({
        queued: false,
        unseenQueue: true,
        hostQueued: true,
        prompt: "Hold on",
        working: (() => {
          let looks = 0
          return () => (looks += 1) < 3
        })(),
      })
      t.boxAfter(1_100, "Queued beta\n\nQueued gamma")
      expect(await t.interruptIn()).toEqual({ returned: "Queued beta\n\nQueued gamma" })
      expect(t.holds.length).toBeGreaterThan(0)
      expect(t.holds.every(({ settled }) => settled)).toBe(true)
    })

    it("counts the host's account of a queue only where the screen may not show it", async () => {
      const t = terminal({
        queued: false,
        hostQueued: true,
        prompt: "Hold on",
        working: (() => {
          let looks = 0
          return () => (looks += 1) < 3
        })(),
      })
      t.boxAfter(1_100, "their words")
      expect(await t.interruptIn()).toEqual({ returned: undefined })
      expect(t.holds).toEqual([])
    })

    it("is left as the person's where nothing held their keys", async () => {
      const t = terminal({
        queued: () => true,
        prompt: "Hold on",
        working: (() => {
          let looks = 0
          return () => (looks += 1) < 3
        })(),
      })
      t.boxAfter(400, "their words")
      expect(await t.interrupt()).toEqual({ returned: undefined })
      expect(t.written).toEqual([])
    })
  })

  it("presses its Escape at once where the profile doesn't hold it", async () => {
    const t = terminal({
      queued: true,
      holds: () => false,
      prompt: "Hold on",
      after: (escapes) => (escapes === 2 ? "Queued beta" : undefined),
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta" })
    expect(t.typedAt[0]).toBeLessThan(100)
  })

  it("goes on as ever once the hold's time runs out", async () => {
    const t = terminal({
      queued: true,
      holds: () => true,
      holdMs: 150,
      prompt: "Hold on",
      after: (escapes) => (escapes === 2 ? "Queued beta" : undefined),
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta" })
    expect(t.typed).toEqual([ESC, ESC])
    expect(t.typedAt[0]).toBeGreaterThanOrEqual(140)
  })

  it("stops what was queued where the turn ends during the hold", async () => {
    // The queued messages go on as a turn the host doesn't hear of; Escape puts them back.
    let done = false
    setTimeout(() => (done = true), 100).unref()
    const t = terminal({
      queued: () => !done,
      holds: () => true,
      working: () => !done,
      after: (escapes) => (escapes === 1 ? "Queued beta\nQueued gamma" : undefined),
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta\nQueued gamma" })
    expect(t.typed).toEqual([ESC])
  })

  it("waits for the queued turn where its Escape finds the box empty after the hold", async () => {
    let done = false
    setTimeout(() => (done = true), 100).unref()
    const t = terminal({
      queued: () => !done,
      holds: () => true,
      working: () => !done || t.typed.length > 0,
      after: (escapes) => (escapes === 2 ? "Queued beta" : undefined),
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta" })
    expect(t.typed).toEqual([ESC, ESC])
  })

  it("stops a message queued during the hold of a screen that had none", async () => {
    const started = Date.now()
    const ended = () => Date.now() - started >= 100
    // Shows nothing queued at the first look, and at the look after the hold shows it.
    let looks = 0
    const t = terminal({
      queued: () => (looks += 1) > 1,
      holds: () => true,
      working: () => !ended(),
      after: (escapes) => (escapes === 1 ? "Queued beta" : undefined),
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta" })
    expect(t.typed).toEqual([ESC])
  })

  it("reads the turn's prompt put back as its own where the queue left the screen in the hold", async () => {
    const started = Date.now()
    const t = terminal({
      queued: () => Date.now() - started < 100,
      holds: () => Date.now() - started < 100,
      prompt: "Hold on",
      after: (escapes) => (escapes === 1 ? "Hold on" : undefined),
    })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([ESC])
  })

  it("leaves what the person typed during the hold", async () => {
    const t = terminal({ queued: true, holds: () => true, holdMs: 100, prompt: "Hold on" })
    setTimeout(() => t.personTypes("mine"), 30).unref()
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([ESC])
    expect(t.written).toEqual([])
  })

  it("presses nothing at a turn already over with messages shown and no hold", async () => {
    const t = terminal({ queued: true, holds: () => false, working: false })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([])
  })

  it("presses nothing where a held turn with nothing queued ends", async () => {
    let done = false
    setTimeout(() => (done = true), 100).unref()
    const t = terminal({ holds: () => true, working: () => !done })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([])
  })

  it("lets through what refuses keys once the hold is over", async () => {
    let asked = 0
    const t = terminal({
      queued: true,
      holds: () => true,
      holdMs: 100,
      admit: () => {
        asked += 1
        if (asked > 1) throw new Error("a dialog came up")
      },
    })
    await expect(t.interrupt()).rejects.toThrow("a dialog came up")
    expect(t.typed).toEqual([])
  })

  it("holds nothing where the first look doesn't call for it", async () => {
    let looks = 0
    const t = terminal({ queued: true, holds: () => (looks += 1) > 1, holdMs: 60_000 })
    await t.interrupt()
    expect(t.typedAt[0]).toBeLessThan(100)
  })

  it("returns all it cleared where its keys brought more into the box", async () => {
    const t = terminal({
      queued: true,
      prompt: "Hold on",
      after: (escapes) => (escapes === 2 ? "Queued beta" : undefined),
      clearBrings: "Queued beta\nQueued gamma",
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta\nQueued gamma" })
    expect(t.written).toEqual([CLEAR, CLEAR])
  })

  it("returns what it read where its keys left only part of the box", async () => {
    const t = terminal({
      queued: true,
      prompt: "Hold on",
      after: (escapes) => (escapes === 2 ? "Queued beta\nQueued gamma" : undefined),
      clearBrings: "Queued beta",
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta\nQueued gamma" })
  })

  it("presses the second Escape for queued messages only once their turn works", async () => {
    // The stopped turn ends, and the TUI starts the queued one 300 ms after the Escape,
    // as a busy machine may, past when the box has settled.
    const pressed: number[] = []
    const t = terminal({
      queued: true,
      prompt: "Hold on",
      working: () => pressed.length === 0 || Date.now() - pressed[0]! >= 300,
      after: (escapes) => {
        pressed.push(Date.now())
        return escapes === 2 ? "Queued beta" : undefined
      },
    })
    expect(await t.interrupt()).toEqual({ returned: "Queued beta" })
    expect(t.typed).toEqual([ESC, ESC])
    expect(pressed[1]! - pressed[0]!).toBeGreaterThanOrEqual(300)
  })

  it("waits for the queued turn, whatever the screen says of the queue", async () => {
    // The queue leaves the screen at the Escape; its turn shows working only at 600 ms, as a
    // hook held back would: the second Escape waits for it.
    const pressed: number[] = []
    const since = () => (pressed.length === 0 ? 0 : Date.now() - pressed[0]!)
    const queued = {
      queued: () => pressed.length === 0,
      prompt: "Hold on",
      working: () => pressed.length === 0 || since() >= 600,
    }
    const waits = terminal({
      ...queued,
      after: (escapes) => {
        pressed.push(Date.now())
        return escapes === 2 ? "Queued beta" : undefined
      },
    })
    expect(await waits.interrupt()).toEqual({ returned: "Queued beta" })
    expect(pressed[1]! - pressed[0]!).toBeGreaterThanOrEqual(600)
  }, 10_000)

  it("leaves what the person typed while no queued turn came, pressing no second Escape over it", async () => {
    // They type as the wait for a queued turn begins, which is the first time the host is
    // asked after the Escape whether a turn works: a wall-clock moment would land before the
    // box has settled when a loaded runner stalls the event loop.
    let typed = false
    const t = terminal({
      queued: true,
      prompt: "Hold on",
      working: () => {
        if (t.typed.length === 0) return true
        if (!typed) {
          typed = true
          t.personTypes("mine")
        }
        return false
      },
    })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([ESC])
    expect(t.written).toEqual([])
  })

  it("presses the second Escape once the cap passes with no queued turn and an empty box", async () => {
    const pressed: number[] = []
    const t = terminal({
      queued: true,
      prompt: "Hold on",
      working: () => pressed.length === 0,
      after: () => {
        pressed.push(Date.now())
        return undefined
      },
    })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([ESC, ESC])
    // The stub's cap is 1 s.
    expect(pressed[1]! - pressed[0]!).toBeGreaterThanOrEqual(1_000)
  })

  it("returns the person's text with the queued one where the queued turn came after they typed", async () => {
    const pressed: number[] = []
    // They type past the box settling after the first Escape, before the queued turn comes:
    // as the wait for that turn begins, not at a wall-clock moment a stalled runner overruns.
    let typed = false
    const t = terminal({
      queued: true,
      prompt: "Hold on",
      working: () => {
        if (pressed.length > 0 && !typed) {
          typed = true
          t.personTypes("mine")
          return false
        }
        return pressed.length === 0 || Date.now() - pressed[0]! >= 600
      },
      // The second Escape stops the queued turn, which puts its message after theirs.
      after: (escapes) => {
        pressed.push(Date.now())
        return escapes === 2 ? "mine\nQueued beta" : undefined
      },
    })
    expect(await t.interrupt()).toEqual({ returned: "mine\nQueued beta" })
    expect(t.typed).toEqual([ESC, ESC])
  })

  it("waits out a TUI slow to take the clear keys while a row far from the box counts up", async () => {
    // A background agent's elapsed time ticks each 50 ms, which the profile's calm reads
    // without: no sign of the keys taken, so no second pair goes over the first.
    const t = terminal({
      slow: true,
      hintAfterMs: 300,
      ticking: true,
      prompt: "Say hi",
      after: () => "Say hi",
    })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.written).toEqual([CLEAR, ONE])
  })

  it("looks once more after a stall that outlasts the time the clear keys are given", async () => {
    // The loop stalls past that time before the TUI's hint is drawn, as on a loaded macOS
    // runner: the read that straddled the stall shows nothing of the keys, the one after it does.
    const t = terminal({
      slow: true,
      hintAfterMs: 300,
      stallMs: 600,
      prompt: "Say hi",
      after: () => "Say hi",
    })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.written).toEqual([CLEAR, ONE])
  })

  it("leaves the box, and says so, where the person typed into it as the clear was decided", async () => {
    const t = terminal({
      prompt: "Say hi",
      after: () => "Say hi",
      typesOnSteady: "Say hix",
    })
    await expect(t.interrupt()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
  })

  it("leaves the box where the person's key shows only on its second read under the hold", async () => {
    const t = terminal({
      prompt: "Say hi",
      after: () => "Say hi",
      typesOnSteady: "Say hix",
      steadyReads: 3,
    })
    await expect(t.interruptIn()).rejects.toBeInstanceOf(BoxNotCleared)
    expect(t.written).toEqual([])
    expect(t.holds).toEqual([{ held: false, settled: true }])
  })

  it("holds the person's keys in its turn of the input queue while it clears, then lets them go", async () => {
    const t = terminal({
      slow: true,
      hintAfterMs: 300,
      prompt: "Say hi",
      after: () => "Say hi",
    })
    expect(await t.interruptIn()).toEqual({ returned: undefined })
    expect(t.written).toEqual([CLEAR, ONE])
    expect(t.heldAtWrites).toEqual([true, true])
    expect(t.holds).toEqual([{ held: false, settled: true }])
  })

  it("holds nothing where nothing is cleared", async () => {
    const t = terminal({ prompt: "Say hi" })
    expect(await t.interruptIn()).toEqual({ returned: undefined })
    expect(t.holds).toEqual([])
  })

  it("keeps the next interrupt waiting only after one that pressed Escape", async () => {
    const idle = terminal({ working: false, settleMs: 5_000 })
    await idle.interrupt()
    const started = Date.now()
    await idle.interrupt()
    expect(Date.now() - started).toBeLessThan(1_000)
    const working = terminal({ settleMs: 300 })
    await working.interrupt()
    const next = Date.now()
    await working.interrupt()
    expect(Date.now() - next).toBeGreaterThanOrEqual(250)
  })

  it("returns nothing where the first Escape alone leaves the box empty and nothing is queued", async () => {
    const t = terminal({ prompt: "Say hi" })
    expect(await t.interrupt()).toEqual({ returned: undefined })
    expect(t.typed).toEqual([ESC])
    expect(t.written).toEqual([])
  })
})
