import type { ScreenText } from "@novadeck/emulator/headless"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { markedBox, ruledBox, type BoxProfile, type Markers } from "./box/box.js"
import type { InputEntry } from "./queue.js"
import { loadFixture } from "./testing/fixtures.js"
import { screen } from "./testing/screens.js"
import {
  changeFacts,
  createTypist,
  pasteMsOn,
  sizeCapMs,
  type Timing,
  type Typist,
} from "./typist.js"

// The clock is fake, so a timing is the same on every machine: the typist's sleeps go through
// the faked setTimeout, and `run` and `sleep` fire each timer as it comes due.
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
}))

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  })
})

afterEach(() => {
  vi.useRealTimers()
})

/** Runs `work` to its end on the fake clock, stepping from each timer that comes due to the next. */
const run = async <T>(work: Promise<T>): Promise<T> => {
  const state = { settled: false }
  work.then(
    () => (state.settled = true),
    () => (state.settled = true),
  )
  for (let step = 0; !state.settled; step += 1) {
    if (step >= 10_000) throw new Error("The work never ended.")
    // eslint-disable-next-line no-await-in-loop -- One timer at a time.
    await vi.advanceTimersToNextTimerAsync()
  }
  return work
}
const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/**
 * A terminal as the typist sees it: a screen that a paste changes as `takes` says, and the
 * input hold an entry takes.
 */
const terminal = (
  options: {
    takes?: "box" | "nothing" | "elsewhere"
    /** The pasted line shows only this long after it was written, in milliseconds. */
    landMs?: number
    /** A row far from the box changes by itself this often, in milliseconds. */
    tickMs?: number
    bracketedPaste?: boolean
    foreground?: boolean | undefined
    /** How long a hold lasts before it lapses by itself, in milliseconds. */
    holdMs?: number
    /** How long reading the screen takes, in milliseconds. */
    screenMs?: number
    /** Whether its first screen draws a logo, far from its box, only while the box is empty. */
    logo?: boolean
    /** Its screen can't be read once a paste was written. */
    screenThrowsAfterPaste?: boolean
    /** What the box read says at each look, in turn, the last one standing. */
    inputBox?: readonly boolean[]
    /** The terminal is gone: no screen. */
    gone?: boolean
  } = {},
) => {
  const rows = options.logo
    ? ["header", "", "  logo", "", "", "", "> Ask anything", "", "footer"]
    : ["header", "", "", "", "", "", "> ", "", "footer"]
  const written: string[] = []
  let holds = 0
  let held = false
  // Whether the app's resizes are held, until the hold settles.
  let sizes = false
  let resizedAt = 0
  let tick = 0
  let boxReads = 0
  const timers = [
    options.tickMs === undefined
      ? undefined
      : setInterval(() => {
          tick += 1
          rows[1] = `uptime ${tick}`
        }, options.tickMs),
  ]
  const target = {
    type: (data: string) => {
      written.push(data)
      // eslint-disable-next-line no-control-regex -- A bracketed paste's markers.
      const pasted = /^\x1b\[200~(.*)\x1b\[201~$/.exec(data)?.[1]
      if (pasted && options.takes !== "nothing") {
        if (options.landMs) setTimeout(() => (rows[6] = `> ${pasted}`), options.landMs)
        else rows[6] = `> ${pasted}`
      }
      if (pasted && options.takes === "elsewhere") rows[0] = "popup closed"
      if (pasted && options.logo) rows[2] = ""
      return true
    },
    screen: async () => {
      if (options.gone) return undefined
      if (options.screenThrowsAfterPaste && written.length > 0) throw new Error("no screen")
      const text = screen({ rows: [...rows], bracketedPaste: options.bracketedPaste ?? true })
      if (options.screenMs) await new Promise((resolve) => setTimeout(resolve, options.screenMs))
      return text
    },
    get resizedAt() {
      return resizedAt
    },
    holdsForeground: () => Promise.resolve("foreground" in options ? options.foreground : true),
  }
  const entry: InputEntry = {
    hold: () => {
      holds += 1
      held = true
      sizes = true
      const lapse =
        options.holdMs === undefined ? undefined : setTimeout(() => (held = false), options.holdMs)
      const release = () => {
        clearTimeout(lapse)
        held = false
      }
      return {
        release,
        settle: () => {
          release()
          sizes = false
        },
        settleAfter: () => {},
        holding: () => held,
        discard: () => {},
      }
    },
  }
  const reads = options.inputBox
  // The profile the box is read by: its row, the placeholder of the first screen as nothing,
  // and at each read either the box or none, as `reads` says (an empty box where a draft shows).
  const profile = {
    read: (shown: ScreenText) => {
      const there = reads ? reads[((boxReads += 1) - 1) % reads.length]! : true
      const text = (shown.rows[6] ?? "").slice(2).replace(/^Ask anything$/, "")
      return there ? { mode: "prompt", text, first: 6, last: 6 } : undefined
    },
    overlay: () => false,
  } as unknown as BoxProfile
  const inputBox = () => profile
  return {
    target,
    entry,
    inputBox,
    rows,
    written,
    state: () => ({ holds, held, sizes }),
    resize: () => (resizedAt = Date.now()),
    stop: () => timers.forEach((timer) => clearInterval(timer)),
  }
}

const fast = { calmMs: 30, pollMs: 5, pasteMs: 100, watchMs: 10 } as const
const line = (nonce: string) => `[notice ${nonce}]`
const enters = (written: readonly string[]) => written.filter((data) => data === "\r").length

/** A typist over `fake`, and the delivery of its line with a `start` that says yes. */
const typing = (fake: ReturnType<typeof terminal>, timing: Partial<Timing> = {}) => {
  const typist = createTypist(fake.target, {
    profile: fake.inputBox,
    timing: { ...fast, ...timing },
  })
  const deliver = (
    options: {
      vanish?: () => boolean
      calmSince?: number
      start?: (nonce: string) => boolean
      still?: (nonce: string) => boolean
    } = {},
  ) =>
    run(
      typist.deliver(fake.entry, line, {
        calmSince: 0,
        start: () => true,
        still: () => true,
        ...options,
      }),
    )
  return { typist, deliver }
}

describe("a delivery", () => {
  it("pastes the line as a test, then presses Enter once it landed alone, keeping the resizes held", async () => {
    const fake = terminal()
    const { deliver } = typing(fake)
    const delivered = await deliver()
    expect(delivered).toMatchObject({ entered: true })
    expect(fake.written[0]).toMatch(
      // eslint-disable-next-line no-control-regex -- A bracketed paste's markers.
      /^\x1b\[200~\[notice [A-Za-z0-9]{6}\]\x1b\[201~$/,
    )
    expect(enters(fake.written)).toBe(1)
    expect(fake.state()).toEqual({ holds: 1, held: false, sizes: true })
    if (delivered.entered) delivered.settle()
    expect(fake.state().sizes).toBe(false)
  })

  it("presses Enter only once the line has shown for the window in which a program that reads a paste as keys takes it as a line break", async () => {
    const fake = terminal()
    const times: { data: string; at: number }[] = []
    const type = fake.target.type
    const target = {
      ...fake.target,
      type: (data: string) => {
        times.push({ data, at: Date.now() })
        return type(data)
      },
    }
    const profile = { ...fake.inputBox(), pastesAsKeys: () => true, pasteWindowMs: 60 }
    const typist = createTypist(target, { profile: () => profile, timing: fast })
    const delivered = await run(
      typist.deliver(fake.entry, line, { calmSince: 0, start: () => true, still: () => true }),
    )
    expect(delivered).toMatchObject({ entered: true })
    const [paste, enter] = times
    expect(enter?.data).toBe("\r")
    expect(enter!.at - paste!.at).toBeGreaterThanOrEqual(60)
  })

  it("presses Enter as soon as the line landed twice where a paste is text, whatever the window", async () => {
    const fake = terminal()
    const times: number[] = []
    const type = fake.target.type
    const target = {
      ...fake.target,
      type: (data: string) => {
        times.push(Date.now())
        return type(data)
      },
    }
    const profile = { ...fake.inputBox(), pasteWindowMs: 60 }
    const typist = createTypist(target, { profile: () => profile, timing: fast })
    await run(
      typist.deliver(fake.entry, line, { calmSince: 0, start: () => true, still: () => true }),
    )
    expect(times[1]! - times[0]!).toBeLessThan(60)
  })

  it("holds the person's input for the paste and its caps, and the resizes for theirs", async () => {
    const budgets: unknown[] = []
    const fake = terminal()
    const typist = createTypist(fake.target, { profile: fake.inputBox, timing: fast })
    await run(
      typist.deliver({ hold: (budget) => (budgets.push(budget), fake.entry.hold(budget)) }, line, {
        calmSince: 0,
        start: () => true,
        still: () => true,
      }),
    )
    expect(budgets).toEqual([{ inputMs: 100 + 1_500, sizeMs: sizeCapMs }])
  })

  it("presses nothing when a menu or approval swallows the paste, and lets the resizes go", async () => {
    for (const takes of ["nothing", "elsewhere"] as const) {
      const fake = terminal({ takes })
      // eslint-disable-next-line no-await-in-loop -- One terminal at a time.
      const delivered = await typing(fake).deliver()
      expect(delivered).toMatchObject({
        entered: false,
        started: true,
        reason: "not-landed",
        counted: true,
      })
      expect(fake.written).toHaveLength(1)
      expect(enters(fake.written)).toBe(0)
      expect(fake.state()).toMatchObject({ held: false, sizes: false })
    }
  })

  it("takes a first screen's logo vanishing as the line lands only where the caller allows it", async () => {
    const allowed = terminal({ logo: true })
    expect(await typing(allowed).deliver({ vanish: () => true })).toMatchObject({ entered: true })
    expect(enters(allowed.written)).toBe(1)
    const refused = terminal({ logo: true })
    expect(await typing(refused).deliver()).toMatchObject({ entered: false, started: true })
    expect(enters(refused.written)).toBe(0)
  })

  it("abandons a delivery whose hold lapsed before its Enter, leaving the line as its own", async () => {
    const fake = terminal({ holdMs: 40, screenMs: 30 })
    const delivered = await typing(fake).deliver()
    expect(delivered).toMatchObject({ entered: false, reason: "not-pressed" })
    expect(fake.written).toHaveLength(1)
    expect(enters(fake.written)).toBe(0)
    expect(fake.state()).toMatchObject({ held: false, sizes: false })
  })

  it("presses nothing once the caller says it is no longer its delivery", async () => {
    const fake = terminal()
    const delivered = await typing(fake).deliver({ still: () => false })
    expect(delivered).toMatchObject({ entered: false, started: true })
    expect(enters(fake.written)).toBe(0)
  })

  it("looks at the box again as it begins, and gives up, uncounted and unpasted, if text came", async () => {
    const fake = terminal({ inputBox: [false] })
    const delivered = await typing(fake).deliver()
    expect(delivered).toMatchObject({
      entered: false,
      started: true,
      reason: "no-input-box",
      counted: false,
    })
    expect(fake.written).toEqual([])
    expect(fake.state()).toMatchObject({ held: false, sizes: false })
  })

  it("skips the box check where the typist is told to", async () => {
    const fake = terminal({ inputBox: [false] })
    const typist = createTypist(fake.target, {
      profile: fake.inputBox,
      boxCheck: false,
      timing: fast,
    })
    const delivered = await run(
      typist.deliver(fake.entry, line, { calmSince: 0, start: () => true, still: () => true }),
    )
    expect(delivered).toMatchObject({ entered: true })
  })

  it("fails when the terminal goes, counted, without a line of its own", async () => {
    const fake = terminal()
    const delivered = await typing(fake).deliver({
      start: () => {
        // The terminal goes between the watch and the paste.
        Object.assign(fake.target, { screen: () => Promise.resolve(undefined) })
        return true
      },
    })
    expect(delivered).toMatchObject({ entered: false, reason: "gone", counted: true })
    expect(fake.written).toEqual([])
  })

  it("lets the resizes go and passes the throw on when reading the screen throws once it is under way", async () => {
    const fake = terminal({ screenThrowsAfterPaste: true })
    await expect(typing(fake).deliver()).rejects.toThrow("no screen")
    expect(fake.state()).toMatchObject({ held: false, sizes: false })
  })

  it("is put off, nothing begun or held, when the screen was resized since the calm began", async () => {
    const resized = terminal()
    resized.resize()
    const put = await typing(resized).deliver({ calmSince: resized.target.resizedAt - 1 })
    expect(put).toEqual({ entered: false, started: false, reason: "resized" })
    expect(resized.written).toEqual([])
    expect(resized.state().holds).toBe(0)
  })

  it("is not begun when the caller's start says no", async () => {
    const fake = terminal()
    const delivered = await typing(fake).deliver({ start: () => false })
    expect(delivered).toEqual({ entered: false, started: false, reason: "declined" })
    expect(fake.written).toEqual([])
    expect(fake.state().holds).toBe(0)
  })

  it("is not begun while a row other than a ticking one changes in the watch", async () => {
    const fake = terminal()
    // A popup opens once, mid-watch: one change is no tick.
    setTimeout(() => (fake.rows[3] = "a popup"), 20)
    const delivered = await typing(fake, { watchMs: 40 }).deliver()
    expect(delivered).toEqual({ entered: false, started: false, reason: "restless" })
    expect(fake.written).toEqual([])
  })

  it("is not begun when the terminal is gone", async () => {
    const delivered = await typing(terminal({ gone: true })).deliver()
    expect(delivered).toEqual({ entered: false, started: false, reason: "restless" })
  })

  it("gives a line the time its platform allows to show, Windows more than elsewhere", async () => {
    expect(pasteMsOn("win32")).toBeGreaterThan(pasteMsOn("linux"))
    // Shown 250 ms after it was written: past 100 ms, within 400.
    const late = terminal({ landMs: 250 })
    expect(await typing(late, { pasteMs: 100 }).deliver()).toMatchObject({ entered: false })
    const slow = terminal({ landMs: 250 })
    expect(await typing(slow, { pasteMs: 400 }).deliver()).toMatchObject({ entered: true })
  })

  describe("on a screen with a row that ticks by itself", () => {
    const ticking = { watchMs: 250, pasteMs: 400 }

    it("still presses Enter: a row far from the box changing is no sign of a popup", async () => {
      const fake = terminal({ tickMs: 60 })
      const delivered = await typing(fake, ticking).deliver()
      fake.stop()
      expect(delivered).toMatchObject({ entered: true })
      expect(enters(fake.written)).toBe(1)
    })

    it("still presses Enter where the profile reads the screen without some rows above it", async () => {
      // The profile sets the first row aside, so every row below moves up one: the ticking
      // row, seen by its index on the screen, is still the one let be as the line lands
      // after a tick, not the one that takes its index.
      const fake = terminal({ tickMs: 60, landMs: 100 })
      const profile = { ...fake.inputBox()!, still: (rows: readonly string[]) => rows.slice(1) }
      const typist = createTypist(fake.target, {
        profile: () => profile,
        timing: { ...fast, ...ticking },
      })
      const delivered = await run(
        typist.deliver(fake.entry, line, { calmSince: 0, start: () => true, still: () => true }),
      )
      fake.stop()
      expect(delivered).toMatchObject({ entered: true })
      expect(enters(fake.written)).toBe(1)
    })

    it("still fails a paste that changed another row far from the box", async () => {
      const fake = terminal({ tickMs: 60, takes: "elsewhere" })
      const delivered = await typing(fake, ticking).deliver()
      fake.stop()
      expect(delivered).toMatchObject({ entered: false, started: true })
      expect(enters(fake.written)).toBe(0)
    })
  })

  it("pastes no line that holds a control character, letting the hold go and passing the throw on", async () => {
    const fake = terminal()
    const typist = createTypist(fake.target, { profile: fake.inputBox, timing: fast })
    await expect(
      run(
        typist.deliver(fake.entry, (nonce) => `[notice ${nonce}]\x1b[201~\r`, {
          calmSince: 0,
          start: () => true,
          still: () => true,
        }),
      ),
    ).rejects.toThrow(RangeError)
    expect(fake.written).toEqual([])
    expect(fake.state()).toMatchObject({ held: false, sizes: false })
  })

  it("reports each step to the trace", async () => {
    const lines: string[] = []
    const fake = terminal()
    const typist = createTypist(fake.target, {
      profile: fake.inputBox,
      timing: fast,
      trace: (text) => lines.push(text),
    })
    await run(
      typist.deliver(fake.entry, line, { calmSince: 0, start: () => true, still: () => true }),
    )
    expect(lines).toEqual([
      expect.stringMatching(/^ring [A-Za-z0-9]{6} begins \(ticking rows none\)$/),
      expect.stringMatching(/^ring [A-Za-z0-9]{6}: paste accepted, Enter$/),
    ])
  })
})

describe("the trace of a paste its check rejected", () => {
  it("names the rows that changed and the line's, and none of their text", async () => {
    const lines: string[] = []
    const fake = terminal({ takes: "elsewhere" })
    const typist = createTypist(fake.target, {
      profile: fake.inputBox,
      timing: fast,
      trace: (text) => lines.push(text),
    })
    await run(
      typist.deliver(fake.entry, line, { calmSince: 0, start: () => true, still: () => true }),
    )
    const failed = lines.find((text) => text.includes("paste not accepted"))
    expect(failed).toMatch(
      /^ring [A-Za-z0-9]{6}: paste not accepted: elsewhere; rows changed 0 changed, 6 changed of 9 \(was 9\); line at 6-6$/,
    )
    expect(failed).not.toContain("popup")
    expect(failed).not.toContain("notice")
  })

  it("names at most twelve rows, and how many more", () => {
    const before = Array.from({ length: 20 }, () => "")
    const after = before.map((_, at) => `row ${at}`)
    expect(changeFacts(before, after, "[notice abc]")).toBe(
      "rows changed 0 appeared, 1 appeared, 2 appeared, 3 appeared, 4 appeared, 5 appeared, 6 appeared, 7 appeared, 8 appeared, 9 appeared, 10 appeared, 11 appeared, 8 more of 20 (was 20); line at none",
    )
    expect(changeFacts(["a", "b"], ["a", ""], "x")).toBe(
      "rows changed 1 went of 2 (was 2); line at none",
    )
  })
})

describe("a delivery over the screens each program drew", () => {
  // The recorded pastes (src/fixtures/paste-*.json): a's box is ruled and led by `❯`, b's has
  // no frame and is led by `›`, and c's is ruled and led by `>`, as the three harnesses draw.
  type Recorded = {
    readonly name: string
    readonly before: string[]
    readonly after: string[]
  }
  const programs = [
    { program: "a", read: ruledBox, prompt: "❯" },
    { program: "b", read: markedBox, prompt: "›" },
    { program: "c", read: ruledBox, prompt: ">" },
  ] as const
  const recorded = (program: string, name: string): Recorded =>
    loadFixture<{ pairs: Recorded[] }>(`paste-${program}.json`).pairs.find(
      (pair) => pair.name === name,
    )!
  const { line: pastedLine } = loadFixture<{ line: string }>("paste-a.json")

  /**
   * A recorded screen with the cursor at the end of its box's first row; `empty` draws the box
   * holding nothing, its placeholder faint (a key the program has not echoed yet).
   */
  const shown = (rows: readonly string[], prompt: string, empty = false): ScreenText => {
    const at = rows.findLastIndex((row) => row.startsWith(prompt))
    const drawn = rows.map((row, index) => (index === at && empty ? `${prompt} ` : row))
    return screen({
      rows: drawn,
      bright: drawn,
      columns: 100,
      cursor: {
        row: at,
        column: empty ? prompt.length + 1 : drawn[at]!.trimEnd().length,
      },
    })
  }

  /** Delivers the recorded line to a terminal that shows `before`, then `after` once pasted. */
  const deliverOver = async (
    { read, prompt }: (typeof programs)[number],
    before: ScreenText,
    after: ScreenText,
  ) => {
    const written: string[] = []
    let pasted = false
    const target = {
      type: (data: string) => {
        written.push(data)
        if (data.startsWith("\x1b[200~")) pasted = true
        return true
      },
      screen: () => Promise.resolve(pasted ? after : before),
      resizedAt: 0,
      holdsForeground: () => Promise.resolve(true),
    }
    const markers: Markers = { prompt, shell: "!" }
    const profile = {
      read: (drawn: ScreenText) => read(drawn, markers),
      overlay: () => false,
    } as unknown as BoxProfile
    const typist = createTypist(target, {
      profile: () => profile,
      timing: fast,
    })
    const delivered = await run(
      typist.deliver(terminal().entry, () => pastedLine, {
        calmSince: 0,
        start: () => true,
        still: () => true,
      }),
    )
    return { delivered, written }
  }

  for (const program of programs) {
    it(`presses Enter where the line landed alone in ${program.program}'s empty box`, async () => {
      const name =
        program.program === "b"
          ? "empty prompt, width 100, the footer three rows below"
          : "empty prompt, width 100"
      const pair = recorded(program.program, name)
      const { delivered, written } = await deliverOver(
        program,
        shown(pair.before, program.prompt, true),
        shown(pair.after, program.prompt),
      )
      expect(delivered).toMatchObject({ entered: true })
      expect(enters(written)).toBe(1)
    })

    it(`presses no Enter where a key of the person's showed in ${program.program}'s box only with the line`, async () => {
      // The box read empty as the delivery began: the person's draft was still on its way to
      // the screen, and the line appended to it.
      const pair = recorded(program.program, "a half-typed draft; the line appends")
      const { delivered, written } = await deliverOver(
        program,
        shown(pair.before, program.prompt, true),
        shown(pair.after, program.prompt),
      )
      expect(delivered).toMatchObject({
        entered: false,
        started: true,
        reason: "not-landed",
      })
      expect(written).toHaveLength(1)
      expect(enters(written)).toBe(0)
    })
  }
})

describe("a line taller than its box", () => {
  const long = `[reply n7Q2] ${"and say so in the changelog ".repeat(12)}[n7Q2]`
  const end = long.slice(-40)

  /** Delivers the line over an empty box that then shows `rows`, read as its last two rows. */
  const deliverTo = async (
    rows: readonly string[],
    extra: Partial<BoxProfile> = {},
    above = "",
  ) => {
    const written: string[] = []
    const shown = (box: readonly string[]) =>
      screen({
        rows: [
          "history",
          box.length === 1 ? "" : above,
          ...box,
          "footer",
          "",
          ...Array<string>(4 - box.length).fill(""),
        ],
        columns: 40,
        cursor: { row: 1 + box.length, column: 0 },
      })
    let pasted = false
    const target = {
      type: (data: string) => {
        written.push(data)
        if (data.startsWith("\x1b[200~")) pasted = true
        return true
      },
      screen: () => Promise.resolve(shown(pasted ? rows : [">"])),
      resizedAt: 0,
      holdsForeground: () => Promise.resolve(true),
    }
    const profile = {
      read: (drawn: ScreenText) => {
        const last = drawn.rows.indexOf("footer") - 1
        const text = drawn.rows
          .slice(2, last + 1)
          .map((row) => row.replace(/^>\s?/, ""))
          .join("\n")
        return { mode: "prompt", text, first: 2, last }
      },
      overlay: () => false,
      viewport: () => 2,
      ...extra,
    } as unknown as BoxProfile
    const typist = createTypist(target, { profile: () => profile, timing: fast })
    const delivered = await run(
      typist.deliver(terminal().entry, () => long, {
        calmSince: 0,
        start: () => true,
        still: () => true,
      }),
    )
    return { delivered, written }
  }

  it("presses Enter where the program collapsed the line to a placeholder alone in its box", async () => {
    const collapsing = {
      collapses: () => true,
      collapsed: ({ text }: { text: string }) => /^\[Pasted ~\d+ lines?\]$/.test(text),
    }
    const { delivered, written } = await deliverTo(["> [Pasted ~1 lines]"], collapsing)
    expect(delivered).toMatchObject({ entered: true })
    expect(written.at(-1)).toBe("\r")
    // Where it does not certainly collapse, a placeholder is not the line.
    const wrong = await deliverTo(["> [Pasted ~1 lines]"], {
      ...collapsing,
      collapses: () => false,
    })
    expect(wrong.written).not.toContain("\r")
  })

  it("presses Enter where the box, as tall as it gets, shows the line's end", async () => {
    const { delivered, written } = await deliverTo([`> ${end.slice(0, 20)}`, end.slice(20)])
    expect(delivered).toMatchObject({ entered: true })
    expect(enters(written)).toBe(1)
  })

  it("presses Enter where the box says it is cut, its row aside", async () => {
    const { delivered, written } = await deliverTo(
      ["> ↑ 6 more lines", end.slice(0, 20), end.slice(20)],
      {
        viewport: () => 99,
        cut: ({ text }) => text.startsWith("↑"),
        uncut: (text) => text.replace(/^↑ \d+ more lines?\n/, ""),
      },
    )
    expect(delivered).toMatchObject({ entered: true })
    expect(enters(written)).toBe(1)
  })

  it("presses no Enter where the box shows only how the line starts", async () => {
    const { delivered, written } = await deliverTo([`> ${long.slice(0, 20)}`, long.slice(20, 40)])
    expect(delivered).toMatchObject({ entered: false, reason: "not-landed" })
    expect(enters(written)).toBe(0)
  })

  it("presses no Enter where a key follows the line", async () => {
    const { delivered, written } = await deliverTo([`> ${end.slice(0, 20)}`, `${end.slice(20)}x`])
    expect(delivered).toMatchObject({ entered: false, reason: "not-landed" })
    expect(enters(written)).toBe(0)
  })

  // The box's own reading is what says where the line went, as what is above it may be redrawn.
  it("presses no Enter where the line's end shows outside the box", async () => {
    const { delivered, written } = await deliverTo([">", ""], {}, end)
    expect(delivered).toMatchObject({ entered: false, reason: "not-landed" })
    expect(enters(written)).toBe(0)
  })

  it("presses no Enter where the line's end lands under something drawn over the box", async () => {
    const { delivered, written } = await deliverTo([`> ${end.slice(0, 20)}`, end.slice(20)], {
      overlay: (drawn) => drawn.rows.some((row) => row.includes("n7Q2")),
    })
    expect(delivered).toMatchObject({ entered: false, reason: "not-landed" })
    expect(enters(written)).toBe(0)
  })

  it("presses no Enter where the line's end shows twice", async () => {
    const { delivered, written } = await deliverTo(
      [`> ${end.slice(0, 20)}`, end.slice(20)],
      {},
      end,
    )
    expect(delivered).toMatchObject({ entered: false, reason: "not-landed" })
    expect(enters(written)).toBe(0)
  })

  it("presses no Enter where the box shows it in its shell mode", async () => {
    const shell = async (rows: readonly string[]) => {
      const read = (drawn: ScreenText) => {
        const last = drawn.rows.indexOf("footer") - 1
        const text = drawn.rows
          .slice(2, last + 1)
          .map((row) => row.replace(/^>\s?/, ""))
          .join("\n")
        return { mode: text === "" ? "prompt" : "shell", text, first: 2, last } as const
      }
      return await deliverTo(rows, { read })
    }
    const { delivered, written } = await shell([`> ${end.slice(0, 20)}`, end.slice(20)])
    expect(delivered).toMatchObject({ entered: false, reason: "not-landed" })
    expect(enters(written)).toBe(0)
  })

  it("presses no Enter where the box isn't full, so it hides nothing", async () => {
    const { delivered, written } = await deliverTo([`> ${end.slice(0, 20)}`, end.slice(20)], {
      viewport: () => 5,
    })
    expect(delivered).toMatchObject({ entered: false, reason: "not-landed" })
    expect(enters(written)).toBe(0)
  })
})

describe("a line that pushes a ruled box's closing rule off the screen", () => {
  // What stands over the box (Claude Code's feedback-draft card, a notice) left it no room to
  // grow upwards, so the line took the screen's last rows, the rule and the footer under them.
  const reply = `[Novadeck Inbox reply, n7Q2] Re your ask "Which one?": I picked "B". [n7Q2]`
  const rule = "─".repeat(40)
  const markers: Markers = { prompt: "❯", shell: "!" }

  const deliverTo = async (box: readonly string[], card = "card") => {
    const written: string[] = []
    let pasted = false
    // The card stands as far over the box as Claude Code's did, its rows apart from the box's.
    const rows = (lines: readonly string[], drawn = "card") => [
      "history",
      drawn,
      "",
      "notice",
      "",
      rule,
      ...lines,
    ]
    const first = rows([]).length
    const before = screen({
      rows: rows(["❯ ", rule, "footer"]),
      columns: 40,
      cursor: { row: first, column: 2 },
    })
    const after = screen({
      rows: rows(box, card),
      columns: 40,
      cursor: { row: first + box.length - 1, column: box.at(-1)!.length },
    })
    const target = {
      type: (data: string) => {
        written.push(data)
        if (data.startsWith("\x1b[200~")) pasted = true
        return true
      },
      screen: () => Promise.resolve(pasted ? after : before),
      resizedAt: 0,
      holdsForeground: () => Promise.resolve(true),
    }
    const profile = {
      read: (drawn: ScreenText) => ruledBox(drawn, markers),
      overlay: () => false,
    } as unknown as BoxProfile
    const typist = createTypist(target, {
      profile: () => profile,
      timing: fast,
    })
    const delivered = await run(
      typist.deliver(terminal().entry, () => reply, {
        calmSince: 0,
        start: () => true,
        still: () => true,
      }),
    )
    return { delivered, written }
  }

  it("presses Enter where the box shows the whole line down to the screen's end", async () => {
    const { delivered, written } = await deliverTo([
      "❯ [Novadeck Inbox reply, n7Q2] Re your",
      '  ask "Which one?": I picked "B".',
      "  [n7Q2]",
    ])
    expect(delivered).toMatchObject({ entered: true })
    expect(enters(written)).toBe(1)
  })

  it("presses no Enter where the screen ends before the line does", async () => {
    const { delivered, written } = await deliverTo([
      "❯ [Novadeck Inbox reply, n7Q2] Re your",
      '  ask "Which one?": I picked',
      '  "B".',
    ])
    expect(delivered).toMatchObject({ entered: false, reason: "not-landed" })
    expect(enters(written)).toBe(0)
  })

  it("presses no Enter where a row far from the box changed as the line landed", async () => {
    const { delivered, written } = await deliverTo(
      ["❯ [Novadeck Inbox reply, n7Q2] Re your", '  ask "Which one?": I picked "B".', "  [n7Q2]"],
      "another card",
    )
    expect(delivered).toMatchObject({ entered: false })
    expect(enters(written)).toBe(0)
  })

  it("presses no Enter where the box shows the line without its start", async () => {
    const { delivered, written } = await deliverTo([
      "❯ Re your ask",
      '  "Which one?": I picked "B".',
      "  [n7Q2]",
    ])
    expect(delivered).toMatchObject({ entered: false })
    expect(enters(written)).toBe(0)
  })
})

describe("a submission", () => {
  it("presses Enter alone, pasting nothing, while the hold and the caller's nonce stand", async () => {
    const fake = terminal()
    const typist = createTypist(fake.target, { profile: fake.inputBox, timing: fast })
    const nonces: string[] = []
    const delivered = await run(
      typist.submit(fake.entry, "k3f9Xz", (nonce) => {
        nonces.push(nonce)
        return true
      }),
    )
    expect(delivered).toMatchObject({ entered: true, nonce: "k3f9Xz" })
    expect(fake.written).toEqual(["\r"])
    expect(nonces).toEqual(["k3f9Xz"])
    expect(fake.state()).toEqual({ holds: 1, held: false, sizes: true })
  })

  it("presses nothing once the nonce is no longer the caller's", async () => {
    const fake = terminal()
    const typist = createTypist(fake.target, { profile: fake.inputBox, timing: fast })
    const delivered = await run(typist.submit(fake.entry, "k3f9Xz", () => false))
    expect(delivered).toMatchObject({
      entered: false,
      reason: "not-pressed",
      counted: true,
    })
    expect(fake.written).toEqual([])
    expect(fake.state()).toMatchObject({ held: false, sizes: false })
  })
})

describe("a look and the gate on it", () => {
  const looking = (fake: ReturnType<typeof terminal>): Typist =>
    createTypist(fake.target, { profile: fake.inputBox, timing: fast })

  it("measures how long the screen has been still, and a change starts it over", async () => {
    const fake = terminal()
    const typist = looking(fake)
    const first = await typist.look()
    expect(first?.calm).toBe(false)
    await sleep(40)
    const second = await typist.look()
    expect(second).toMatchObject({ calm: true })
    expect(second!.calmFor).toBe(40)
    expect(second!.calmSince).toBe(first!.at)
    fake.rows[1] = "a clock ticked"
    expect((await typist.look())?.calm).toBe(false)
  })

  it("reads the calm without what the profile says ticks by itself while idle", async () => {
    const fake = terminal()
    // An elapsed time counting up on its first row, which the profile reads without.
    const profile = { ...fake.inputBox()!, still: (rows: readonly string[]) => rows.slice(1) }
    const typist = createTypist(fake.target, { profile: () => profile, timing: fast })
    fake.rows[0] = "agent 1s"
    await typist.look()
    await sleep(40)
    fake.rows[0] = "agent 2s"
    expect((await typist.look())?.calm).toBe(true)
    // Any other row's change still ends the calm.
    fake.rows[1] = "output"
    expect((await typist.look())?.calm).toBe(false)
  })

  it("calls the screen calm once it has been still for the whole period, not a moment before", async () => {
    const fake = terminal()
    const typist = looking(fake)
    await typist.look()
    await sleep(fast.calmMs - 1)
    expect(await typist.look()).toMatchObject({ calm: false, calmFor: fast.calmMs - 1 })
    await sleep(1)
    expect(await typist.look()).toMatchObject({ calm: true, calmFor: fast.calmMs })
  })

  it("counts a resize as an end to the calm, as the screen may not have redrawn for it yet", async () => {
    const fake = terminal()
    const typist = looking(fake)
    await typist.look()
    await sleep(40)
    fake.resize()
    const look = await typist.look()
    expect(look?.calm).toBe(false)
    expect(look!.calmSince).toBe(fake.target.resizedAt)
  })

  it("forgets what it saw of a terminal that went", async () => {
    const fake = terminal()
    const typist = looking(fake)
    await typist.look()
    await sleep(40)
    typist.forget()
    expect((await typist.look())?.calm).toBe(false)
  })

  it("sees nothing of a terminal that is gone", async () => {
    expect(await looking(terminal({ gone: true })).look()).toBeUndefined()
  })

  it("opens for a calm screen, bracketed paste on, the program in front and its box showing", async () => {
    const fake = terminal()
    const typist = looking(fake)
    await typist.look()
    await sleep(40)
    const look = (await typist.look())!
    expect(await typist.ready(look)).toBe("open")
  })

  it("opens where the platform can't tell the foreground", async () => {
    const fake = terminal({ foreground: undefined })
    const typist = looking(fake)
    await typist.look()
    await sleep(40)
    expect(await typist.ready((await typist.look())!)).toBe("open")
  })

  it("keeps shut without bracketed paste, off the foreground, or with the caller's veto", async () => {
    const cases = [
      [{ bracketedPaste: false }, undefined, "no-bracketed-paste"],
      [{ foreground: false }, undefined, "not-foreground"],
      [{}, () => true, "vetoed"],
      [{ inputBox: [false] }, undefined, "no-input-box"],
    ] as const
    for (const [options, veto, expected] of cases) {
      const fake = terminal(options)
      const typist = looking(fake)
      // eslint-disable-next-line no-await-in-loop -- One terminal at a time.
      await typist.look()
      // eslint-disable-next-line no-await-in-loop -- As above.
      await sleep(40)
      // eslint-disable-next-line no-await-in-loop -- As above.
      expect(await typist.ready((await typist.look())!, veto)).toBe(expected)
    }
  })

  it("is restless on a screen not calm for the period", async () => {
    const fake = terminal()
    const typist = looking(fake)
    expect(await typist.ready((await typist.look())!)).toBe("restless")
  })

  it("reads the box by a profile, empty and taking a prompt, with no view over it", async () => {
    let text = ""
    let overlay = false
    const profile = {
      read: () => ({ mode: "prompt", text }),
      overlay: () => overlay,
    } as unknown as BoxProfile
    const fake = terminal()
    const typist = createTypist(fake.target, { profile: () => profile, timing: fast })
    await typist.look()
    await sleep(40)
    const look = (await typist.look())!
    expect(await typist.ready(look)).toBe("open")
    text = "a draft"
    expect(await typist.ready(look)).toBe("no-input-box")
    text = ""
    overlay = true
    expect(await typist.ready(look)).toBe("no-input-box")
  })

  it("can't tell whether the box shows without a profile option, and finds none with a getter that has none", async () => {
    let profile: BoxProfile | undefined
    const fake = terminal()
    const bare = createTypist(fake.target, { timing: fast })
    const asked = createTypist(fake.target, { profile: () => profile, timing: fast })
    await Promise.all([bare.look(), asked.look()])
    await sleep(40)
    const look = (await bare.look())!
    expect(await bare.ready(look)).toBe("open")
    expect(await asked.ready((await asked.look())!)).toBe("no-input-box")
    profile = {
      read: () => ({ mode: "prompt", text: "" }),
      overlay: () => false,
    } as unknown as BoxProfile
    expect(await asked.ready((await asked.look())!)).toBe("open")
    profile = undefined
    expect(await asked.ready((await asked.look())!)).toBe("no-input-box")
  })

  it("tells the gate's verdict to the trace", async () => {
    const lines: string[] = []
    const fake = terminal()
    const typist = createTypist(fake.target, {
      profile: fake.inputBox,
      timing: fast,
      trace: (text) => lines.push(text),
    })
    await typist.look()
    await sleep(40)
    await typist.ready((await typist.look())!, () => true)
    expect(lines).toEqual(["gate vetoed (foreground true, input box true, bracketed paste true)"])
  })

  it("tells where the cursor stood when it reads no box, and none of the screen's text", async () => {
    const lines: string[] = []
    const fake = terminal({ inputBox: [false] })
    const typist = createTypist(fake.target, {
      profile: fake.inputBox,
      timing: fast,
      trace: (text) => lines.push(text),
    })
    await typist.look()
    await sleep(40)
    expect(await typist.ready((await typist.look())!)).toBe("no-input-box")
    const [gate] = lines
    expect(gate).toMatch(
      /^gate no-input-box \(.*, cursor \d+,\d+ of 9x\d+, box rules -1,-1, cursor outside\)$/,
    )
    for (const text of ["header", "footer", ">"]) expect(gate).not.toContain(text)
  })
})
