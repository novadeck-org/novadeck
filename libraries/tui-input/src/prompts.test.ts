import { setTimeout as sleep } from "node:timers/promises"

import type { ScreenText } from "@novadeck/emulator/headless"
import { describe, expect, it, vi } from "vitest"

import type { BoxProfile, InputBox } from "./box/box.js"
import { PromptRefusal, Prompts, tooTall, type PromptHost } from "./prompts.js"
import { InputQueue, type HoldBudget, type InputEntry, type InputHold } from "./queue.js"
import { screen as screenOf } from "./testing/screens.js"

// The prompts' sleeps go through setTimeout, so a test that fakes the clock fires them as they
// come due (as typist.test.ts does); with the clock real, they wait as before.
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
}))

/**
 * An adapter for the fake terminal's box: its first row led by `> ` (or `!` in its shell
 * mode), the rest indented, the lowest such row the box, and `[Pasted text #1 +4 lines]`
 * for a collapsed paste.
 */
const profileOf = (
  expands: boolean,
  starts = false,
  command?: (command: string) => string | undefined,
): BoxProfile => ({
  read: (screen: ScreenText): InputBox | undefined => {
    const first = screen.rows.findLastIndex((row) => row.startsWith("> ") || row.startsWith("!"))
    if (first < 0) return undefined
    let last = first
    while (screen.rows[last + 1]?.startsWith("  ")) last += 1
    const lines = screen.rows.slice(first, last + 1).map((row) => row.slice(2))
    const mode = screen.rows[first]!.startsWith("!") ? "shell" : "prompt"
    return { text: lines.join("\n").trimEnd(), mode, first, last }
  },
  stands: () => false,
  textWidth: (columns) => columns - 3,
  collapsed: ({ text }) => /^\[Pasted text #\d+ \+\d+ lines\]$/.test(text),
  shell: { expands, starts, footer: () => false, ...(command && { command }) },
  queued: () => false,
  overlay: () => false,
  collapses: (text) => text.length > 500,
  room: (rows) => rows - 3,
})

/**
 * A terminal as prompts see it: a box whose lines a paste changes as `takes` says, a
 * screen around it, and the host's answers about it.
 */
const terminal = (
  options: {
    /** What the TUI makes of a paste: its text in the box, a placeholder, or nothing. */
    takes?: "box" | "placeholder" | "nothing"
    /** Whether a far row changes with every look, as a spinner does. */
    spinner?: boolean
    bracketedPaste?: boolean
    /** Whether the program has exited after the paste, leaving a shell's prompt with the text. */
    exits?: boolean
    /** Whether its screen shows no box at all. */
    noBox?: boolean
    /** How long the box goes on showing a message after its Enter, as a TUI clears it, in ms. */
    clearMs?: number
    /** What the box holds already, as the person's draft. */
    draft?: string
    /** What the screen shows above the box: earlier turns, or anything else. */
    history?: string[]
    /** A draft the box takes on its own as the paste comes, which the screen did not show. */
    lateDraft?: string
    /** A reason `admit` refuses. */
    refuses?: Error
    /** Admits the looks before the paste and refuses the one after it, as a request that comes meanwhile. */
    refusesLater?: Error
    /** How many looks it admits before it refuses. */
    laterFrom?: number
    /** Whether a typed `!` switches the box to its shell mode, which then shows `! ` and the paste. */
    shell?: boolean
    /** How long after it is typed a `!` takes to switch the box, in milliseconds. */
    bangMs?: number
    /** What the box holds at first, in its shell mode, as a `!` left from before. */
    drafted?: string
    /** Whether a paste puts the box in its shell mode, as a `!` left at its start would. */
    shellsPaste?: boolean
    /** Whether its shell mode runs a command shown as a placeholder as the command. */
    expands?: boolean
    /** How long after the first look the session binds, in milliseconds; bound from the start if absent. */
    bindsMs?: number
    /** Whether a shell command starts the session (the box profile's `shell.starts`). */
    startsOnShell?: boolean
    /** The command its shell mode is given for one as written (the box profile's `shell.command`). */
    command?: (command: string) => string | undefined
    /** The nonce of a ring under way, which `ringEnds` ms from the start ends, or else `endRing`. */
    ringing?: string
    ringEnds?: number
    /** How long a hold lasts before it lapses by itself, in milliseconds. */
    holdMs?: number
    /** The box's viewport (the profile's `viewport`): a taller text shows only its last rows. */
    viewport?: number
    /** How many of a taller text's rows the box shows, where not its viewport. */
    shows?: number
    /** A view of the program over its box (`overlay`), its field drawn as an empty box. */
    view?: boolean
    /** How long after the first look the view closes, in milliseconds. */
    viewClosesMs?: number
    /** Whether a view opens over the box as a paste lands. */
    viewOnPaste?: boolean
    /** A key typed just before the hold, which the box shows from the second look on. */
    echo?: string
    /** How long after the first look the person's draft clears, in milliseconds. */
    clearsDraftMs?: number
    /** Whether writing the Enter fails, as once the terminal is gone. */
    enterFails?: boolean
    /** Whether the hold lapses as a paste is written. */
    lapsesOnPaste?: boolean
  } = {},
) => {
  let box: string[] = options.draft === undefined ? [] : options.draft.split("\n")
  // The box in its shell mode shows `!` in place of its prompt.
  let bash = options.drafted !== undefined
  if (options.drafted !== undefined) box = [options.drafted]
  let admits = 0
  let view = options.view ?? false
  let firstLook: number | undefined
  const profile: BoxProfile = {
    ...profileOf(options.expands ?? true, options.startsOnShell ?? false, options.command),
    ...(options.viewport !== undefined && {
      viewport: () => options.viewport!,
    }),
    // A view says so in its footer, as each harness's does.
    overlay: (screen) => screen.rows.at(-1) === "view footer · esc close",
  }
  // A box taller than its viewport shows only the text's tail.
  const tail = (lines: string[]): string[] => {
    const shows = options.shows ?? options.viewport
    return shows === undefined ? lines : lines.slice(-shows)
  }
  const marker = (first: boolean, line: string): string =>
    first ? `${bash ? "!" : ">"} ${line}` : `  ${line}`
  const written: string[] = []
  const started = Date.now()
  let rang = false
  let looks = 0
  const bindStart = Date.now()
  // How many writes had gone out when the session was first seen bound.
  let writesAtBind: number | undefined
  let held = false
  let sizes = false
  let holds = 0
  const budgets: HoldBudget[] = []
  let exited = false
  // A screen of fixed height, its box at the bottom, growing up.
  const history = [...(options.history ?? [])]
  let clearAt = 0
  let sent: string[] = []
  const draw = (): string[] => {
    const body = options.noBox
      ? ["a dialog"]
      : box.length === 0 && Date.now() < clearAt
        ? sent.map((line, index) => marker(index === 0, line))
        : box.length === 0
          ? [bash ? "!" : "> "]
          : tail(box).map((line, index) => marker(index === 0, line))
    const top = [options.spinner ? `spinner ${looks}` : "header", "", ...history]
    return [
      ...top,
      ...Array<string>(Math.max(0, 14 - top.length - body.length)).fill(""),
      ...body,
      view ? "view footer · esc close" : "footer",
    ]
  }
  const host: PromptHost = {
    admit: () => {
      if (options.refuses) throw options.refuses
      admits += 1
      if (options.refusesLater && admits > (options.laterFrom ?? 2)) throw options.refusesLater
      return profile
    },
    bound: () => {
      const is =
        options.bindsMs === undefined || (looks > 0 && Date.now() - bindStart >= options.bindsMs)
      if (is && writesAtBind === undefined) writesAtBind = written.length
      return is
    },
    ringing: () =>
      options.ringing !== undefined &&
      !rang &&
      (options.ringEnds === undefined || Date.now() - started < options.ringEnds)
        ? options.ringing
        : undefined,
    screen: () => {
      looks += 1
      firstLook ??= Date.now()
      if (options.viewClosesMs !== undefined && Date.now() - firstLook >= options.viewClosesMs)
        view = false
      if (
        options.clearsDraftMs !== undefined &&
        written.length === 0 &&
        Date.now() - firstLook >= options.clearsDraftMs
      )
        box = []
      if (options.echo !== undefined && looks === 2 && box.length === 0) box = [options.echo]
      const rows = exited
        ? ["header", "", `$ ${written.join("").length > 0 ? "Hello" : ""}`]
        : draw()
      return Promise.resolve(
        screenOf({
          rows,
          columns: 40,
          // The cursor is on the box's last row, above the footer.
          cursor: { row: exited ? 2 : rows.length - 2, column: 2 },
          bracketedPaste: options.bracketedPaste ?? true,
        }),
      )
    },
    type: (_, data) => {
      written.push(data)
      if (data === "\r" && options.enterFails) return false
      if (data === "!" && options.shell && !bash && box.length === 0) {
        const on = (): void => {
          bash = true
        }
        if (options.bangMs === undefined) on()
        else setTimeout(on, options.bangMs)
        return true
      }
      // A Backspace on the lone `!` leaves the shell mode.
      if (data === "\x7f" && bash && box.length === 0) {
        bash = false
        return true
      }
      // Enter sends the box's text as a turn, whose echo joins the history above it.
      if (data === "\r" && box.length > 0) {
        history.push(`${bash ? "!" : ">"} ${box.join(" ")}`, "", "Done.")
        sent = box
        clearAt = Date.now() + (options.clearMs ?? 0)
        box = []
        bash = false
        return true
      }
      const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)?.[1] // eslint-disable-line no-control-regex -- A bracketed paste's markers.
      if (pasted === undefined || options.takes === "nothing") return true
      if (options.lateDraft !== undefined) box = options.lateDraft.split("\n")
      if (options.takes === "placeholder") box = [...box.slice(0, -1), "[Pasted text #1 +4 lines]"]
      else {
        const [first = "", ...rest] = pasted.split("\r")
        // A paste goes where the cursor is: after what the box holds already.
        box = [...box.slice(0, -1), `${box.at(-1) ?? ""}${first}`, ...rest]
      }
      if (options.shellsPaste) bash = true
      if (options.viewOnPaste) view = true
      if (options.lapsesOnPaste) held = false
      if (options.exits) exited = true
      return true
    },
  }
  // The resizes of a hold let go are taken over by the next one, as the manager does.
  let current = 0
  const hold = (budget: HoldBudget): InputHold => {
    budgets.push(budget)
    if (held)
      return {
        release: () => {},
        settle: () => {},
        settleAfter: () => {},
        holding: () => false,
        discard: () => {},
      }
    holds += 1
    held = true
    sizes = true
    const mine = (current += 1)
    const lapse =
      options.holdMs === undefined ? undefined : setTimeout(() => (held = false), options.holdMs)
    const release = () => {
      clearTimeout(lapse)
      if (current === mine) held = false
    }
    return {
      release,
      settle: () => {
        release()
        if (current === mine) sizes = false
      },
      settleAfter: (ms) => {
        const timer = setTimeout(() => {
          release()
          if (current === mine) sizes = false
        }, ms)
        timer.unref()
      },
      holding: () => held && current === mine,
      discard: () => {},
    }
  }
  const queue = new InputQueue({ hold: (_, budget) => hold(budget) })
  return {
    host: Object.assign(host, { queue }),
    written,
    budgets,
    state: () => ({ held, sizes, holds }),
    writesAtBind: () => writesAtBind,
    endRing: () => {
      rang = true
    },
  }
}

// The paste window is only the most a paste or a shell mode is waited for: a test where it
// shows ends as soon as it does, so the window leaves a loaded runner room (on #685's macOS
// run the first look at a shell mode came past 150 ms). Only a test that waits it out, as
// for a paste that never shows, takes a short one; one whose `!` must still switch first,
// in the same window, takes a second.
const fast = { pollMs: 5, pasteMs: 3_000, ringMs: 100, settleMs: 40, emptyMs: 60 }
const lapsing = { ...fast, pasteMs: 150 }
const switching = { ...fast, pasteMs: 1_000 }
const enters = (written: readonly string[]) => written.filter((data) => data === "\r").length
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  } catch (error) {
    return error instanceof PromptRefusal ? error.reason : (error as Error).message
  }
  return "none"
}

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `Line ${index + 1}`).join("\n")

describe("prompts", () => {
  it("paste a line as one bracketed paste and press Enter once the box shows it", async () => {
    const { host, written, state } = terminal()
    await new Prompts(host, host.queue, fast).prompt("t", "Hello there")
    expect(written).toEqual(["\x1b[200~Hello there\x1b[201~", "\r"])
    expect(state().held).toBe(false)
  })

  it("take a multi-line prompt as one paste whose line breaks are returns", async () => {
    const { host, written } = terminal()
    await new Prompts(host, host.queue, fast).prompt("t", "one\ntwo\r\nthree")
    expect(written).toEqual(["\x1b[200~one\rtwo\rthree\x1b[201~", "\r"])
  })

  it("send a message without the white space around it, a trailing line break included", async () => {
    const { host, written } = terminal()
    await new Prompts(host, host.queue, fast).prompt("t", "\n  Hello there \n\n")
    expect(written).toEqual(["\x1b[200~Hello there\x1b[201~", "\r"])
  })

  it("press Enter on a long paste once the box shows only its placeholder, steady", async () => {
    const { host, written } = terminal({ takes: "placeholder" })
    await new Prompts(host, host.queue, fast).prompt("t", "one\ntwo\nthree\nfour\nfive")
    expect(enters(written)).toBe(1)
  })

  it("never take a placeholder for text a TUI would not collapse", async () => {
    const { host, written } = terminal({ takes: "placeholder" })
    expect(await refusal(new Prompts(host, host.queue, lapsing).prompt("t", "Hello"))).toBe(
      "not-shown",
    )
    expect(enters(written)).toBe(0)
  })

  it("never press Enter after a paste that did not show, and leave the draft", async () => {
    const { host, written, state } = terminal({ takes: "nothing" })
    expect(await refusal(new Prompts(host, host.queue, lapsing).prompt("t", "Hello there"))).toBe(
      "not-shown",
    )
    expect(written).toEqual(["\x1b[200~Hello there\x1b[201~"])
    expect(state()).toMatchObject({ held: false, sizes: false })
  })

  it("never press Enter for a multi-line paste that changed nothing", async () => {
    const { host, written } = terminal({ takes: "nothing" })
    expect(await refusal(new Prompts(host, host.queue, lapsing).prompt("t", "one\ntwo"))).toBe(
      "not-shown",
    )
    expect(enters(written)).toBe(0)
  })

  describe("a short text the screen shows already", () => {
    it.each([
      ["yes", ["Answer yes to continue, or no."]],
      ["1", ["Opus 4.1 · API Usage Billing"]],
      ["go", ["The algorithm is good."]],
      ["Say hello", ["> Say hello", "", "Hello there."]],
    ])("send %s, where the box is empty", async (text, history) => {
      const { host, written } = terminal({ history })
      await new Prompts(host, host.queue, fast).prompt("t", text)
      expect(written).toEqual([`\x1b[200~${text}\x1b[201~`, "\r"])
    })

    it("send the same message twice, each with its own Enter", async () => {
      const { host, written } = terminal({ history: ["> Say hello", "Hello there."] })
      const prompts = new Prompts(host, host.queue, fast)
      await prompts.prompt("t", "Say hello")
      await prompts.prompt("t", "Say hello")
      expect(enters(written)).toBe(2)
    })
  })

  describe("the prompt before it, whose text the TUI is still clearing", () => {
    it("is waited for, one after the other", async () => {
      const { host, written } = terminal({ clearMs: 30 })
      const prompts = new Prompts(host, host.queue, fast)
      await prompts.prompt("t", "First quick")
      await prompts.prompt("t", "Second quick")
      expect(enters(written)).toBe(2)
    })

    it("is waited for, queued together", async () => {
      const { host, written } = terminal({ clearMs: 30 })
      const prompts = new Prompts(host, host.queue, fast)
      await Promise.all([prompts.prompt("t", "Third one"), prompts.prompt("t", "Fourth one")])
      expect(written).toEqual([
        "\x1b[200~Third one\x1b[201~",
        "\r",
        "\x1b[200~Fourth one\x1b[201~",
        "\r",
      ])
    })

    it("is waited for only so long, and a draft that stays is refused", async () => {
      const { host, written } = terminal({ draft: "Mine" })
      const started = Date.now()
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Hello"))).toBe("draft")
      expect(Date.now() - started).toBeGreaterThanOrEqual(55)
      expect(written).toEqual([])
    })
  })

  describe("a program that exits before the text is typed", () => {
    it("never press Enter where the screen turns to a shell's prompt holding the text", async () => {
      const { host, written } = terminal({ exits: true })
      expect(await refusal(new Prompts(host, host.queue, lapsing).prompt("t", "Hello"))).toBe(
        "not-shown",
      )
      expect(enters(written)).toBe(0)
    })
  })

  it("holds the person's keys for the whole wait and paste, and the resizes past the Enter", async () => {
    const { host, budgets } = terminal()
    await new Prompts(host, host.queue, { ...fast, bindMs: 300 }).prompt("t", "Hello")
    // The wait for an empty box, a shell command's switch and the paste's wait, and a
    // margin; then the wait for a session to bind, and the settle.
    const inputMs = fast.emptyMs + 3 * 2_000 + 2 * fast.pasteMs + 2_000
    expect(budgets).toEqual([{ inputMs, sizeMs: inputMs + 300 + 40 }])
  })

  describe("a box that holds text already", () => {
    it("refuse where it holds the person's draft, writing nothing", async () => {
      const { host, written, state } = terminal({ draft: "Say hello" })
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Shall I go on"))).toBe(
        "draft",
      )
      expect(written).toEqual([])
      expect(state()).toMatchObject({ held: false, sizes: false })
    })

    it("refuse where it holds what a failed paste left, writing nothing", async () => {
      const { host, written } = terminal({ draft: "[Pasted text #1 +4 lines]" })
      expect(
        await refusal(new Prompts(host, host.queue, fast).prompt("t", "one\ntwo\nthree")),
      ).toBe("draft")
      expect(written).toEqual([])
    })

    it("refuse a draft of the very text sent, writing nothing", async () => {
      const { host, written } = terminal({ draft: "Hello" })
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Hello"))).toBe("draft")
      expect(written).toEqual([])
    })

    it("never press Enter where a draft came with the paste, merged into it", async () => {
      const { host, written } = terminal({ lateDraft: "Say hello" })
      expect(
        await refusal(new Prompts(host, host.queue, lapsing).prompt("t", "Shall I go on")),
      ).toBe("not-shown")
      expect(enters(written)).toBe(0)
    })

    it("refuse where the screen shows no box, writing nothing", async () => {
      const { host, written } = terminal({ noBox: true })
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Hello"))).toBe("no-box")
      expect(written).toEqual([])
    })

    it("go on with the next prompt after a refused one", async () => {
      const { host, written } = terminal({ draft: "Draft" })
      const prompts = new Prompts(host, host.queue, fast)
      expect(await refusal(prompts.prompt("t", "First"))).toBe("draft")
      expect(written).toEqual([])
    })
  })

  describe("a message taller than the box's room on the screen", () => {
    it("is refused where it shows whole and would scroll its first row off, writing nothing", async () => {
      const { host, written, state } = terminal()
      // The screen has 15 rows, so the box has room for 12.
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", lines(13)))).toBe(
        "too-tall",
      )
      expect(written).toEqual([])
      expect(state()).toMatchObject({ held: false, sizes: false })
    })

    it("counts the rows a long line wraps to", async () => {
      const { host, written } = terminal()
      // 40 columns leave 38 for text: 6 lines of 77 characters take 18 rows.
      const text = Array.from({ length: 6 }, () => "w".repeat(77)).join("\n")
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", text))).toBe("too-tall")
      expect(written).toEqual([])
    })

    it("is told apart before any prompt, as one that makes way for it needs (tooTall)", () => {
      const fifteen = screenOf({ rows: Array.from({ length: 15 }, () => ""), columns: 40 })
      const profile = profileOf(false)
      expect(tooTall(profile, lines(13), fifteen)).toBe(true)
      expect(tooTall(profile, `\r\n${lines(11)}\r\n`, fifteen)).toBe(false)
      // A text the program collapses to a placeholder always fits.
      expect(tooTall(profile, "w".repeat(600), fifteen)).toBe(false)
    })

    it("counts the rows a line wraps to in the box's own pane, narrower than the screen", () => {
      const fifteen = screenOf({ rows: Array.from({ length: 15 }, () => ""), columns: 120 })
      // 6 lines of 77 characters: one row each on 120 columns, 3 each on a pane of 40.
      const text = Array.from({ length: 6 }, () => "w".repeat(77)).join("\n")
      expect(tooTall(profileOf(false), text, fifteen)).toBe(false)
      expect(tooTall({ ...profileOf(false), columns: () => 40 }, text, fifteen)).toBe(true)
    })

    it("is sent where it fits", async () => {
      const { host, written } = terminal()
      await new Prompts(host, host.queue, fast).prompt("t", lines(11))
      expect(enters(written)).toBe(1)
    })

    it("is sent where the box shows only its tail, as tall as the box's viewport lets it be", async () => {
      const { host, written } = terminal({ viewport: 4 })
      await new Prompts(host, host.queue, fast).prompt("t", lines(8))
      expect(enters(written)).toBe(1)
    })

    it("is never sent where the box shows its tail but is shorter than its viewport", async () => {
      const { host, written } = terminal({ viewport: 5, shows: 4 })
      expect(await refusal(new Prompts(host, host.queue, lapsing).prompt("t", lines(8)))).toBe(
        "not-shown",
      )
      expect(enters(written)).toBe(0)
    })

    it("is sent where the TUI collapses it to a placeholder", async () => {
      const { host, written } = terminal({ takes: "placeholder" })
      await new Prompts(host, host.queue, fast).prompt("t", lines(100))
      expect(enters(written)).toBe(1)
    })
  })

  it("refuse a screen that takes no bracketed paste, writing nothing", async () => {
    const { host, written } = terminal({ bracketedPaste: false })
    expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Hello"))).toBe("no-paste")
    expect(written).toEqual([])
  })

  it("refuse as the host does, writing nothing", async () => {
    const { host, written } = terminal({ refuses: new Error("unavailable") })
    expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Hello"))).toBe(
      "unavailable",
    )
    expect(written).toEqual([])
  })

  // The first look after what is typed comes back past `pasteMs`, with what the screen showed
  // before it or after it; the later looks come in time.
  const stalling = (host: PromptHost, written: readonly string[], drawn: boolean): PromptHost => {
    let stalled = false
    return {
      ...host,
      screen: async () => {
        if (written.length === 0 || stalled) return host.screen("t")
        stalled = true
        await sleep(2 * lapsing.pasteMs)
        return drawn ? host.screen("t") : terminal().host.screen("t")
      },
    }
  }

  for (const drawn of [true, false])
    it(`press Enter though a stall used up the time to look, the text ${drawn ? "drawn by then" : "drawn just after"}`, async () => {
      const { host, written } = terminal()
      await new Prompts(stalling(host, written, drawn), host.queue, lapsing).prompt("t", "Hello")
      expect(written).toEqual(["\x1b[200~Hello\x1b[201~", "\r"])
    })

  it("run a command though a stall used up the time to see the box switch", async () => {
    const { host, written } = terminal({ shell: true })
    await new Prompts(stalling(host, written, false), host.queue, lapsing).prompt("t", "!ls")
    expect(written).toEqual(["!", "\x1b[200~ls\x1b[201~", "\r"])
  })

  it("abandon a prompt whose hold lapsed before its Enter, pressing nothing", async () => {
    const { host, written } = terminal({ lapsesOnPaste: true })
    // The lapse comes with the paste, while the screen is looked at, before it has held still.
    const slow: PromptHost = {
      ...host,
      screen: async () => {
        await sleep(30)
        return host.screen("t")
      },
    }
    expect(await refusal(new Prompts(slow, host.queue, fast).prompt("t", "Hello"))).toBe(
      "not-shown",
    )
    expect(written).toEqual(["\x1b[200~Hello\x1b[201~"])
  })

  it("refuse as gone, writing nothing, where the hold lapsed while the box was waited on", async () => {
    // The draft would clear in time, but the hold lapses first.
    const { host, written } = terminal({
      draft: "Mine",
      holdMs: 20,
      clearsDraftMs: 40,
    })
    expect(
      await refusal(new Prompts(host, host.queue, { ...fast, emptyMs: 200 }).prompt("t", "Hello")),
    ).toBe("gone")
    expect(written).toEqual([])
  })

  it("refuse as gone where the Enter can't be written, the terminal gone", async () => {
    const { host, written } = terminal({ enterFails: true })
    expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Hello"))).toBe("gone")
    expect(written).toEqual(["\x1b[200~Hello\x1b[201~", "\r"])
  })

  describe("a view of the program over its box, whose field reads as an empty box", () => {
    it("is no box: the prompt is refused, writing nothing", async () => {
      const { host, written } = terminal({ view: true })
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Hello"))).toBe("no-box")
      expect(written).toEqual([])
    })

    it("refuses a shell command too, typing no !", async () => {
      const { host, written } = terminal({ view: true, shell: true })
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "!ls"))).toBe("no-box")
      expect(written).toEqual([])
    })

    it("is waited out where it closes in time", async () => {
      const { host, written } = terminal({ view: true, viewClosesMs: 20 })
      await new Prompts(host, host.queue, { ...fast, emptyMs: 200 }).prompt("t", "Hello")
      expect(written).toEqual(["\x1b[200~Hello\x1b[201~", "\r"])
    })

    it("opened as the text landed takes no Enter", async () => {
      const { host, written } = terminal({ viewOnPaste: true })
      expect(await refusal(new Prompts(host, host.queue, lapsing).prompt("t", "Hello"))).toBe(
        "not-shown",
      )
      expect(enters(written)).toBe(0)
    })
  })

  describe("a key the person typed just before the hold, which the box shows a moment late", () => {
    it("refuse as a draft, writing nothing, where it shows on the second read", async () => {
      const { host, written } = terminal({ echo: "y" })
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Hello"))).toBe("draft")
      expect(written).toEqual([])
    })

    it("refuse as a draft a text taller than the box's viewport, whose tail alone would show", async () => {
      // The person's key would scroll out of view with the head of the text.
      const tall = lines(6)
      const { host, written } = terminal({ echo: "y", viewport: 3 })
      expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", tall))).toBe("draft")
      expect(written).toEqual([])
    })

    it("still give the prompt into a box that reads empty twice running", async () => {
      const { host, written } = terminal()
      await new Prompts(host, host.queue, { ...fast, emptyMs: 0 }).prompt("t", "Hello")
      expect(written).toEqual(["\x1b[200~Hello\x1b[201~", "\r"])
    })
  })

  it("take a line while a spinner changes the screen around its box", async () => {
    const { host, written } = terminal({ spinner: true })
    await new Prompts(host, host.queue, fast).prompt("t", "Then sum it up")
    expect(enters(written)).toBe(1)
  })

  it("give prompts to one terminal one at a time, each with its own Enter", async () => {
    const { host, written } = terminal()
    const prompts = new Prompts(host, host.queue, fast)
    await Promise.all([prompts.prompt("t", "First"), prompts.prompt("t", "Second")])
    expect(written).toEqual(["\x1b[200~First\x1b[201~", "\r", "\x1b[200~Second\x1b[201~", "\r"])
  })

  it("run what makes way for a prompt first, in its own turn, nothing coming between", async () => {
    const { host, written } = terminal()
    const prompts = new Prompts(host, host.queue, fast)
    const order: string[] = []
    const first = prompts.prompt("t", "First", "alone", undefined, [], undefined, undefined, () => {
      order.push(`before ${written.length}`)
      // A prompt given meanwhile waits for this one's turn to end.
      void prompts.prompt("t", "Second").then(() => order.push("second"))
      return Promise.resolve(undefined)
    })
    await first
    order.push("first")
    await host.queue.run("t", () => Promise.resolve())
    expect(order).toEqual(["before 0", "first", "second"])
    expect(written.slice(0, 2)).toEqual(["\x1b[200~First\x1b[201~", "\r"])
  })

  it("type nothing where what came first gave the words another way, and check them before it", async () => {
    const { host, written } = terminal()
    const prompts = new Prompts(host, host.queue, fast)
    const given = await prompts.prompt(
      "t",
      "Hello",
      "alone",
      undefined,
      [],
      undefined,
      undefined,
      () => Promise.resolve({ returned: undefined }),
    )
    expect(given).toEqual({ returned: undefined })
    expect(written).toEqual([])
    let ran = false
    const refused = new Prompts(host, host.queue, { ...fast, refuse: () => "no" }).prompt(
      "t",
      "Hello",
      "alone",
      undefined,
      [],
      undefined,
      undefined,
      () => {
        ran = true
        return Promise.resolve(undefined)
      },
    )
    expect(await refusal(refused)).toBe("refused")
    expect(ran).toBe(false)
  })

  it("hold the next prompt until the session of a first one binds", async () => {
    const { host, written, writesAtBind } = terminal({ bindsMs: 80 })
    const prompts = new Prompts(host, host.queue, fast)
    await Promise.all([prompts.prompt("t", "First"), prompts.prompt("t", "Second")])
    expect(written).toEqual(["\x1b[200~First\x1b[201~", "\r", "\x1b[200~Second\x1b[201~", "\r"])
    // The session was seen bound with only the first's paste and Enter written: the
    // second's paste came after.
    expect(writesAtBind()).toBe(2)
  })

  it("go on without a session that never binds", async () => {
    const { host, written } = terminal({ bindsMs: 60_000 })
    await new Prompts(host, host.queue, { ...fast, bindMs: 40 }).prompt("t", "First")
    expect(enters(written)).toBe(1)
  })

  describe("a first prompt the program echoes only once it has moved to its session's screen", () => {
    // opencode binds as it sends a session's first prompt, and echoes it only once it has moved
    // from its home screen to the session's, whose box loses keys typed before the move.
    const echoingAfter = (
      host: PromptHost,
      written: string[],
      echoesMs: number | undefined,
    ): {
      host: PromptHost
      writesAtEcho: () => number | undefined
      enteredAt: () => number | undefined
    } => {
      let enteredAt: number | undefined
      let writesAtEcho: number | undefined
      return {
        host: {
          ...host,
          type: (id, data) => {
            if (data === "\r") enteredAt ??= Date.now()
            return host.type(id, data)
          },
          admit: (id) => ({
            ...host.admit(id),
            echoed: () => {
              const shows =
                echoesMs !== undefined &&
                enteredAt !== undefined &&
                Date.now() - enteredAt >= echoesMs
              if (shows) writesAtEcho ??= written.length
              return shows
            },
          }),
        },
        writesAtEcho: () => writesAtEcho,
        enteredAt: () => enteredAt,
      }
    }

    it("hold the next prompt until it echoes, when it binds past the echo wait and echoes after", async () => {
      const { host: plain, written } = terminal({ bindsMs: 150 })
      const { host, writesAtEcho } = echoingAfter(plain, written, 300)
      const prompts = new Prompts(host, plain.queue, { ...fast, echoMs: 100, bindMs: 2_000 })
      await Promise.all([prompts.prompt("t", "First"), prompts.prompt("t", "Second")])
      expect(written).toEqual(["\x1b[200~First\x1b[201~", "\r", "\x1b[200~Second\x1b[201~", "\r"])
      // The echo was read with only the first's paste and Enter written.
      expect(writesAtEcho()).toBe(2)
    })

    it("hold the next prompt until it echoes, when it binds at once", async () => {
      const { host: plain, written } = terminal({ bindsMs: 10 })
      const { host, writesAtEcho } = echoingAfter(plain, written, 250)
      const prompts = new Prompts(host, plain.queue, { ...fast, echoMs: 100, bindMs: 2_000 })
      await Promise.all([prompts.prompt("t", "First"), prompts.prompt("t", "Second")])
      expect(writesAtEcho()).toBe(2)
      expect(enters(written)).toBe(2)
    })

    it("give up on one that never echoes at its echo and bind waits together, counted from its Enter", async () => {
      // On a fake clock, timed from the Enter: a real one gave a loaded Windows runner's time,
      // paste and stalls with it (720 ms against 700 once).
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
      })
      try {
        const { host: plain, written } = terminal()
        const { host: echoing, enteredAt } = echoingAfter(plain, written, undefined)
        // Its session binds 300 ms after its Enter.
        const host: PromptHost = {
          ...echoing,
          bound: () => {
            const at = enteredAt()
            return at !== undefined && Date.now() - at >= 300
          },
        }
        const prompting = new Prompts(host, plain.queue, {
          ...fast,
          echoMs: 100,
          bindMs: 400,
        }).prompt("t", "First")
        const state = { done: false }
        void prompting.finally(() => (state.done = true))
        for (let step = 0; !state.done; step += 1) {
          if (step >= 10_000) throw new Error("The prompt never ended.")
          // eslint-disable-next-line no-await-in-loop -- One timer at a time.
          await vi.advanceTimersToNextTimerAsync()
        }
        await prompting
        // From the Enter, 500 ms, to within one look; from the bind it would be 800, and with
        // only one of the two waits, 400 or 100.
        expect(Date.now() - enteredAt()!).toBeGreaterThanOrEqual(500)
        expect(Date.now() - enteredAt()!).toBeLessThan(500 + 2 * fast.pollMs)
        expect(enters(written)).toBe(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it("wait no longer than the echo wait for a later prompt, its session bound", async () => {
      const { host: plain, written } = terminal()
      const { host } = echoingAfter(plain, written, undefined)
      const started = Date.now()
      await new Prompts(host, plain.queue, { ...fast, echoMs: 100, bindMs: 2_000 }).prompt(
        "t",
        "Later",
      )
      expect(Date.now() - started).toBeLessThan(500)
    })

    it("hold the next entry after a shell command only where the command starts the session", async () => {
      // How long the prompt took, and how often it looked for the echo. A command that starts
      // no session isn't waited on, so it never looks: a count, where a bound on the clock
      // failed a loaded Windows runner at 254 ms against 250.
      const waits = async (startsOnShell: boolean): Promise<{ ms: number; looks: number }> => {
        const { host: plain, written } = terminal({ shell: true, startsOnShell, bindsMs: 10 })
        const { host: echoing } = echoingAfter(plain, written, 300)
        let looks = 0
        const host: PromptHost = {
          ...echoing,
          admit: (id) => {
            const admitted = echoing.admit(id)
            const echoed = admitted.echoed
            return echoed === undefined
              ? admitted
              : {
                  ...admitted,
                  echoed: (...args: Parameters<typeof echoed>) => {
                    looks += 1
                    return echoed(...args)
                  },
                }
          },
        }
        const started = Date.now()
        await new Prompts(host, plain.queue, { ...fast, echoMs: 100, bindMs: 2_000 }).prompt(
          "t",
          "!echo hi",
        )
        return { ms: Date.now() - started, looks }
      }
      const session = await waits(true)
      expect(session.ms).toBeGreaterThanOrEqual(300)
      expect(session.looks).toBeGreaterThan(0)
      expect((await waits(false)).looks).toBe(0)
    })
  })

  it("not wait for a session after a paste that failed", async () => {
    const { host } = terminal({ takes: "nothing", bindsMs: 60_000 })
    const started = Date.now()
    expect(
      await refusal(
        new Prompts(host, host.queue, { ...lapsing, bindMs: 2_000 }).prompt("t", "First"),
      ),
    ).toBe("not-shown")
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it("wait for a session after a shell command only where it starts one", async () => {
    // The session never binds, so a prompt that waits for it takes all of `bindMs`: 300 ms
    // where it should, and 3 s where it shouldn't, which no slow runner's 0.1 s comes near
    // (a 250 ms bound on that 0.1 s was the sibling test's flake).
    const waits = async (startsOnShell: boolean, bindMs: number): Promise<number> => {
      const { host } = terminal({ shell: true, startsOnShell, bindsMs: 60_000 })
      const started = Date.now()
      await new Prompts(host, host.queue, { ...fast, bindMs }).prompt("t", "!echo hi")
      return Date.now() - started
    }
    expect(await waits(false, 3_000)).toBeLessThan(1_500)
    expect(await waits(true, 300)).toBeGreaterThanOrEqual(300)
  })

  it("go on with the next prompt after one that failed", async () => {
    const { host, written } = terminal({ takes: "nothing" })
    const prompts = new Prompts(host, host.queue, lapsing)
    const first = refusal(prompts.prompt("t", "First"))
    const second = refusal(prompts.prompt("t", "Second"))
    expect([await first, await second]).toEqual(["not-shown", "not-shown"])
    expect(written).toHaveLength(2)
  })

  it("wait for a delivery under way to end before it pastes", async () => {
    // The delivery ends when the test says, not by the clock, which a slow runner outlasts.
    const { host, written, endRing } = terminal({ ringing: "abc" })
    const prompt = new Prompts(host, host.queue, { ...fast, ringMs: 500 }).prompt("t", "Hello")
    await sleep(15)
    expect(written).toEqual([])
    endRing()
    await prompt
    expect(enters(written)).toBe(1)
  })

  it("refuse when a ring outlasts its wait, writing nothing", async () => {
    const { host, written } = terminal({ ringing: "abc", ringEnds: 10_000 })
    expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "Hello"))).toBe("ringing")
    expect(written).toEqual([])
  })

  it("hold the app's resizes past its Enter, which the next prompt takes over", async () => {
    const { host, state } = terminal()
    const prompts = new Prompts(host, host.queue, { ...fast, settleMs: 5_000 })
    await prompts.prompt("t", "First")
    expect(state()).toMatchObject({ held: false, sizes: true })
    await prompts.prompt("t", "Second")
    expect(state().holds).toBe(2)
  })

  it("let the app's resizes go once the wait after its Enter passed", async () => {
    const { host, state } = terminal()
    await new Prompts(host, host.queue, fast).prompt("t", "First")
    await sleep(80)
    expect(state().sizes).toBe(false)
  })
})

describe("shell commands", () => {
  const bang = "\x1b[200~"
  const end = "\x1b[201~"

  it("type the !, wait for a lone !, paste the command and press Enter", async () => {
    const { host, written, state } = terminal({ shell: true })
    await new Prompts(host, host.queue, fast).prompt("t", "  !echo hi > f ")
    expect(written).toEqual(["!", `${bang}echo hi > f${end}`, "\r"])
    expect(state().held).toBe(false)
  })

  it("refuse a command while the turn works, typing nothing, where the program drops it", async () => {
    const { host, written } = terminal({ shell: true })
    const dropping = (working: boolean): PromptHost => ({
      ...host,
      working: () => working,
      admit: (id) => {
        const profile = host.admit(id)
        return { ...profile, shell: { ...profile.shell, midTurn: "drops" } }
      },
    })
    expect(
      await refusal(new Prompts(dropping(true), host.queue, fast).prompt("t", "!echo hi")),
    ).toBe("refused")
    expect(written).toEqual([])
    // Once the turn has ended the same command goes, and a program that queues one is not refused.
    await new Prompts(dropping(false), host.queue, fast).prompt("t", "!echo hi")
    expect(written).toEqual(["!", `${bang}echo hi${end}`, "\r"])
  })

  it("wait, after a command's Enter, for the echo of a program that drops one entered while its turn works", async () => {
    // The command's own turn runs for a moment after its Enter, its box already empty: a
    // second command typed then is dropped (opencode, Windows CI).
    const { host } = terminal({ shell: true })
    let looks = 0
    const echoing = (drops: boolean): PromptHost => ({
      ...host,
      admit: (id) => {
        const profile = host.admit(id)
        return {
          ...profile,
          shell: { ...profile.shell, midTurn: drops ? "drops" : "queues" },
          echoed: () => (looks += 1) >= 4,
        }
      },
    })
    await new Prompts(echoing(false), host.queue, fast).prompt("t", "!echo hi")
    expect(looks).toBe(0)
    await new Prompts(echoing(true), host.queue, fast).prompt("t", "!echo hi")
    expect(looks).toBeGreaterThanOrEqual(4)
  })

  it("wait, after the Enter, for a program that loses early keys to show the prompt as taken", async () => {
    const { host, written } = terminal()
    let looks = 0
    const waiting: PromptHost = {
      ...host,
      admit: (id) => ({ ...host.admit(id), echoed: () => (looks += 1) >= 4 }),
    }
    await new Prompts(waiting, host.queue, fast).prompt("t", "Hello there")
    expect(looks).toBeGreaterThanOrEqual(4)
    expect(enters(written)).toBe(1)
  })

  it("paste a multi-line command with its line breaks as returns", async () => {
    const { host, written } = terminal({ shell: true, takes: "box" })
    await new Prompts(host, host.queue, fast).prompt("t", "! echo a\r\necho b")
    expect(written).toEqual(["!", `${bang}echo a\recho b${end}`, "\r"])
  })

  it("paste a command as the TUI's shell mode is given it, and press Enter once it shows", async () => {
    const { host, written } = terminal({
      shell: true,
      takes: "box",
      command: (command) => command.replaceAll("\n", " & "),
    })
    await new Prompts(host, host.queue, fast).prompt("t", "!echo a\necho b")
    expect(written).toEqual(["!", `${bang}echo a & echo b${end}`, "\r"])
  })

  it("refuse a command the TUI's shell mode can't run as written, typing nothing", async () => {
    const { host, written } = terminal({ shell: true, takes: "box", command: () => undefined })
    expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "!echo a\nrem b"))).toBe(
      "unrunnable",
    )
    expect(written).toEqual([])
  })

  it("press Enter for a command a TUI collapsed to a placeholder", async () => {
    const { host, written } = terminal({ shell: true, takes: "placeholder" })
    await new Prompts(host, host.queue, fast).prompt("t", "!one\ntwo\nthree")
    expect(enters(written)).toBe(1)
  })

  it("press no Enter for a collapsed command where the placeholder itself would run", async () => {
    const { host, written } = terminal({ shell: true, takes: "placeholder", expands: false })
    expect(
      await refusal(new Prompts(host, host.queue, switching).prompt("t", "!one\ntwo\nthree")),
    ).toBe("unexpanded")
    expect(enters(written)).toBe(0)
  })

  it("say only of a command that never showed that the placeholder kept it back", async () => {
    const { host } = terminal({
      shell: true,
      takes: "box",
      expands: false,
      refusesLater: new Error("unavailable"),
      laterFrom: 3,
    })
    const failure = await new Prompts(host, host.queue, fast)
      .prompt("t", "!one\ntwo")
      .catch((error: unknown) => error as PromptRefusal)
    expect(failure).toMatchObject({ reason: "not-shown" })
  })

  it("fail where the lone ! never shows, pasting and pressing nothing more", async () => {
    const { host, written, state } = terminal({ shell: false })
    const failure = await new Prompts(host, host.queue, lapsing)
      .prompt("t", "!ls")
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(PromptRefusal)
    expect((failure as PromptRefusal).reason).toBe("not-switched")
    expect(written).toEqual(["!"])
    expect(state()).toMatchObject({ held: false, sizes: false })
  })

  it("never press Enter for a command that did not show after the !", async () => {
    const { host, written } = terminal({ shell: true, takes: "nothing" })
    expect(await refusal(new Prompts(host, host.queue, switching).prompt("t", "!ls"))).toBe(
      "not-shown",
    )
    expect(written).toEqual(["!", `${bang}ls${end}`])
  })

  it("take a command run before, whose history row is still on screen, as landed once", async () => {
    const { host, written } = terminal({ shell: true, history: ["! echo hi > f", "output"] })
    await new Prompts(host, host.queue, fast).prompt("t", "!echo hi > f")
    expect(written).toEqual(["!", `${bang}echo hi > f${end}`, "\r"])
  })

  it("press no Enter for a repeated command that never showed again", async () => {
    const { host, written } = terminal({ shell: true, history: ["! ls"], takes: "nothing" })
    expect(await refusal(new Prompts(host, host.queue, switching).prompt("t", "!ls"))).toBe(
      "not-shown",
    )
    expect(enters(written)).toBe(0)
  })

  it("take a command among a spinner's changes while a turn runs, queued behind it", async () => {
    const busy = terminal({ shell: true, spinner: true })
    await new Prompts(busy.host, busy.host.queue, fast).prompt("t", "!ls")
    expect(busy.written).toEqual(["!", `${bang}ls${end}`, "\r"])
  })

  it("press no Enter once a request waits on the person after the paste", async () => {
    const { host, written } = terminal({
      shell: true,
      refusesLater: new Error("unavailable"),
      laterFrom: 3,
    })
    expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "!ls"))).toBe("not-shown")
    expect(enters(written)).toBe(0)
  })

  it("take the ! back out with a Backspace where a request comes before the command's paste", async () => {
    const { host, written, state } = terminal({
      shell: true,
      refusesLater: new Error("unavailable"),
      laterFrom: 2,
    })
    expect(await refusal(new Prompts(host, host.queue, fast).prompt("t", "!rm -rf build"))).toBe(
      "unavailable",
    )
    expect(written).toEqual(["!", "\x7f"])
    expect(state()).toMatchObject({ held: false, sizes: false })
  })

  it("leave a ! that showed only after its time, which then keeps any message out", async () => {
    const { host, written } = terminal({ shell: true, bangMs: 600 })
    const prompts = new Prompts(host, host.queue, lapsing)
    expect(await refusal(prompts.prompt("t", "!ls"))).toBe("not-switched")
    await sleep(700)
    // The box is in its shell mode now: a message there would run as a command.
    expect(await refusal(prompts.prompt("t", "please summarise the README"))).toBe("shell-mode")
    expect(written).toEqual(["!"])
  })

  it("refuse a message or a command where the box is in its shell mode already, writing nothing", async () => {
    const { host, written } = terminal({ shell: true, drafted: "ls" })
    const prompts = new Prompts(host, host.queue, fast)
    expect(await refusal(prompts.prompt("t", "thanks, now explain it"))).toBe("shell-mode")
    expect(await refusal(prompts.prompt("t", "!pwd"))).toBe("shell-mode")
    expect(written).toEqual([])
  })

  it("press no Enter for a message whose box went into its shell mode as it landed", async () => {
    const { host, written } = terminal({ shellsPaste: true })
    expect(await refusal(new Prompts(host, host.queue, lapsing).prompt("t", "touch it.txt"))).toBe(
      "not-shown",
    )
    expect(enters(written)).toBe(0)
  })

  it("refuse a command or a message where the box can't be read, writing nothing", async () => {
    const { host, written } = terminal({ shell: true, noBox: true })
    const prompts = new Prompts(host, host.queue, fast)
    expect(await refusal(prompts.prompt("t", "!ls"))).toBe("no-box")
    expect(await refusal(prompts.prompt("t", "hello there"))).toBe("no-box")
    expect(written).toEqual([])
  })
})

describe("the rule a prompt is refused by", () => {
  const refuse = (text: string): string | undefined =>
    text.includes("bad") ? "No bad words." : undefined

  it("refuses with `refused` and its wording before the queue, writing nothing", async () => {
    const { host, written } = terminal()
    // The queue is never reached: a text refused by the rule does not wait for its turn.
    const busy = new InputQueue({
      hold: () => {
        throw new Error("the queue was reached")
      },
    })
    const prompts = new Prompts(host, busy, { ...fast, refuse })
    const failures = await Promise.all(
      [
        () => prompts.prompt("t", "something bad"),
        () => prompts.promptIn({} as InputEntry, "t", "something bad"),
      ].map((give) => give().catch((error: unknown) => error)),
    )
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(PromptRefusal)
      expect(failure).toMatchObject({ reason: "refused", message: "No bad words." })
    }
    expect(written).toEqual([])
  })

  it("refuses a control character whatever the rule, before the queue, writing nothing", async () => {
    const { host, written } = terminal()
    const prompts = new Prompts(host, host.queue, fast)
    expect(await refusal(prompts.prompt("t", "Hi\x1b[201~\r!rm -rf x\r"))).toBe("refused")
    expect(await refusal(prompts.prompt("t", "!ls\x15"))).toBe("refused")
    expect(written).toEqual([])
    // Line breaks and tabs are text.
    await prompts.prompt("t", "one\r\n\ttwo")
    expect(written).toEqual(["\x1b[200~one\r\ttwo\x1b[201~", "\r"])
  })

  it("lets a text through that it passes", async () => {
    const { host, written } = terminal()
    const prompts = new Prompts(host, host.queue, { ...fast, refuse })
    await prompts.prompt("t", "something good")
    await host.queue.run("t", (entry) => prompts.promptIn(entry, "t", "something fine"))
    expect(enters(written)).toBe(2)
  })

  it("refuses with `gone` where the screen reads undefined", async () => {
    const { host, written } = terminal()
    const prompts = new Prompts({ ...host, screen: () => Promise.resolve(undefined) }, host.queue, {
      ...fast,
    })
    expect(await refusal(prompts.prompt("t", "Hello"))).toBe("gone")
    expect(written).toEqual([])
  })
})
