import { explain } from "@novadeck/harness-core/dialogs"
import { screen } from "@novadeck/harness-core/testing/screens"
import { describe, expect, it } from "vitest"

import { dialogs } from "./dialogs.js"
import {
  readOn,
  bash,
  choice,
  diffOf,
  edit,
  permissionFacts,
  read,
  redrawn,
  right,
  rowsOf,
  screens,
  sent,
  waits,
} from "./dialogs.test-support.js"

// Probed 2026-11-22, 1.19.6 (fixtures/dialogs.probe.json): the permission dialog of each tool
// the fake model called under `permission: ask`.
describe("opencode's permission dialog for a command", () => {
  it("reads the command as the request has it, with the three choices", () => {
    const found = read(rowsOf("permBash"), bash("echo approved"))
    expect(found.dialog).toEqual({
      type: "choices",
      title: "Shell command",
      detail: "echo approved",
      options: [
        { id: "once", label: "Allow once", text: null },
        { id: "always", label: "Allow always", text: null },
        { id: "reject", label: "Reject", text: "prompt" },
      ],
    })
    expect(found.reveal).toBeUndefined()
  })

  it("reads it on 60 columns, where its hint has a row of its own", () => {
    expect(read(rowsOf("permBash60"), bash("echo approved")).dialog).toMatchObject({
      detail: "echo approved",
    })
  })

  it("reads a command of several rows, one wrapped, as the command it is", () => {
    const command = `echo one && echo two && printf '%s\\n' ${"x".repeat(200)}\necho three`
    expect(read(rowsOf("permBashWrapped"), bash(command)).dialog).toMatchObject({ detail: command })
  })

  it("takes Allow once with Enter, Reject with Right Right Enter, from a fresh dialog", () => {
    const found = read(rowsOf("permBash"), bash("echo approved"))
    expect(sent(found.keys(choice("once")))).toEqual(["\r"])
    expect(sent(found.keys(choice("reject")))).toEqual([right, right, "\r"])
    expect(sent(found.keys(choice("reject", "no, do it by hand")))).toEqual([right, right, "\r"])
  })

  it("moves from wherever the selection stands, which only the cells' background says", () => {
    const keys = (name: string, option: string) =>
      sent(read(rowsOf(name), bash("echo approved")).keys(choice(option)))
    // Right wraps: Always selected needs two to Once, one to Reject; Reject selected, one and two.
    expect(keys("permBashAlwaysSelected", "once")).toEqual([right, right, "\r"])
    expect(keys("permBashAlwaysSelected", "always")?.slice(0, 1)).toEqual(["\r"])
    expect(keys("permBashAlwaysSelected", "reject")).toEqual([right, "\r"])
    expect(keys("permBashRejectSelected", "once")).toEqual([right, "\r"])
    expect(keys("permBashRejectSelected", "always")).toEqual([right, right, "\r", "\r"])
    expect(keys("permBashRejectSelected", "reject")).toEqual(["\r"])
  })

  it("reads it on 60 columns the same, the selection too", () => {
    const found = read(rowsOf("permBash60"), bash("echo approved"))
    expect(sent(found.keys(choice("once")))).toEqual(["\r"])
  })

  it("is no read without the screen's lit cells, or with no one choice lit", () => {
    const rows = rowsOf("permBash")
    const { result, refusals } = explain(() => dialogs.read(rows, bash("echo approved")))
    expect(result).toBeUndefined()
    expect(refusals).toContain("permission.selection.1")
    const unlit = { ...screens.permBash!, lit: screens.permBash!.rows.map(() => "") }
    expect(dialogs.read(rows, bash("echo approved"), unlit)).toBeUndefined()
    // A theme that lights all three buttons alike says nothing of which is selected.
    const all = screens.permBash!.lit!.map((row) =>
      row.includes("Allow once") ? "  ┃   Allow once   Allow always   Reject" : row,
    )
    expect(
      dialogs.read(rows, bash("echo approved"), { ...screens.permBash!, lit: all }),
    ).toBeUndefined()
    const two = screens.permBash!.lit!.map((row) => row.replace("Allow once", "Allow once  Reject"))
    expect(
      dialogs.read(rows, bash("echo approved"), { ...screens.permBash!, lit: two }),
    ).toBeUndefined()
  })

  it("takes Allow always through its second dialog, which must list the request's patterns", () => {
    const found = read(rowsOf("permBash"), bash("echo approved"))
    const steps = found.keys(choice("always"))
    expect(sent(steps)).toEqual([right, "\r", "\r"])
    const [listed] = waits(steps)!
    expect(listed!(rowsOf("permAlways"))).toBe(true)
    expect(listed!(rowsOf("permBash"))).toBe(false)
    const other = read(rowsOf("permBash"), bash("echo approved", ["rm *"]))
    expect(waits(other.keys(choice("always")))![0]!(rowsOf("permAlways"))).toBe(false)
  })

  it("takes no words with Allow, and no option it doesn't have", () => {
    const found = read(rowsOf("permBash"), bash("echo approved"))
    expect(found.keys(choice("once", "words"))).toBeUndefined()
    expect(found.keys(choice("maybe"))).toBeUndefined()
    expect(found.keys({ type: "chat", dialog: "d" })).toBeUndefined()
  })

  it("is answered once it is gone, or another has taken its place", () => {
    const found = read(rowsOf("permBash"), bash("echo approved"))
    expect(found.answered(rowsOf("permBash"))).toBe(false)
    expect(found.answered(rowsOf("permAlways"))).toBe(false)
    expect(found.answered(rowsOf("permWrite"))).toBe(true)
    expect(found.answered(rowsOf("models60"))).toBe(true)
  })

  it("does not read it for another command, or another tool", () => {
    expect(readOn(rowsOf("permBash"), bash("echo something else"))).toBeUndefined()
    expect(readOn(rowsOf("permBash"), permissionFacts("bash", { patterns: [] }))).toBeUndefined()
    expect(readOn(rowsOf("permBash"), edit("/home/user/project/new.txt", ""))).toBeUndefined()
  })

  it("says where it stopped reading", () => {
    const { result, refusals } = explain(() =>
      readOn(rowsOf("permBash"), bash("echo something else")),
    )
    expect(result).toBeUndefined()
    expect(refusals).toEqual(["permission.command.2", "permission.permission.2"])
  })
})

describe("opencode's permission dialog for a command taller than its views", () => {
  const lines = Array.from({ length: 30 }, (_, at) => `echo line ${at}`)
  const request = bash(lines.join("\n"))

  it("reads the start it shows, inline or fullscreen, as the command, which the chat shows whole", () => {
    for (const name of ["permBashCut", "permBashCutFull"]) {
      const found = read(rowsOf(name), request)
      expect(found.reveal, name).toBeUndefined()
      expect(found.dialog, name).toMatchObject({ detail: lines.join("\n") })
      expect(sent(found.keys(choice("once"))), name).toEqual(["\r"])
    }
  })

  it("does not read a start of another command as it", () => {
    const other = bash(["echo line 0", "echo line 1", "rm -rf /"].join("\n"))
    expect(readOn(rowsOf("permBashCut"), other)).toBeUndefined()
    expect(readOn(rowsOf("permBashFull"), bash("rm -rf /\necho approved"))).toBeUndefined()
  })
})

describe("opencode's permission dialog for a file", () => {
  const file = "/home/user/project/notes.txt"
  const changed = diffOf(" line one", "-line two", "+line 2 changed", " line three")

  it("reads an edit by its path, with its diff as the facts give it", () => {
    const found = read(rowsOf("permEdit"), edit(file, changed))
    expect(found.dialog).toMatchObject({
      title: "Edit notes.txt",
      detail: "@@ -1 +1 @@\n line one\n-line two\n+line 2 changed\n line three",
    })
    expect(found.reveal).toBeUndefined()
    expect(read(rowsOf("permEdit60"), edit(file, changed)).dialog).toMatchObject({
      title: "Edit notes.txt",
    })
  })

  it("reads a write the same way, a new file's diff all additions", () => {
    const found = read(
      rowsOf("permWrite"),
      edit("/home/user/project/new.txt", diffOf("+hello", "+world")),
    )
    expect(found.dialog).toMatchObject({
      title: "Edit new.txt",
      detail: "@@ -1 +1 @@\n+hello\n+world",
    })
  })

  it("does not read it for another file", () => {
    expect(
      readOn(rowsOf("permEdit"), edit("/home/user/project/other.txt", changed)),
    ).toBeUndefined()
    expect(
      readOn(rowsOf("permEdit"), edit("/home/user/project/xnotes.txt", changed)),
    ).toBeUndefined()
  })

  it("asks for Ctrl-F where its inline view stopped short of the diff's last line", () => {
    const big = edit(
      "/home/user/project/big.txt",
      diffOf(...Array.from({ length: 60 }, (_, at) => `+row ${at} of the file`)),
    )
    expect(read(rowsOf("permWriteCut"), big).reveal).toBe("\x06")
  })

  it("gives an edit its inline view cuts the same dialog as its fullscreen view", () => {
    const lines = [
      ...Array.from({ length: 8 }, (_, at) => `-line ${at}`),
      ...Array.from({ length: 8 }, (_, at) => `+row ${at}`),
    ]
    const tall = edit("/home/user/project/tall.txt", diffOf(...lines))
    const inline = read(rowsOf("permEditCut"), tall)
    expect(inline.reveal).toBe("\x06")
    const full = read(rowsOf("permEditCutFull"), tall)
    expect(full.reveal).toBeUndefined()
    // The dialog the runner holds, then finds in view after Ctrl-F: one and the same.
    expect(full.dialog).toEqual(inline.dialog)
    expect(full.dialog).toMatchObject({
      title: "Edit tall.txt",
      detail: ["@@ -1 +1 @@", ...lines].join("\n"),
    })
    // At 60x20 the fullscreen view scrolls too, its rows the diff's first ones: read by them.
    const inline60 = read(rowsOf("permEditCut60"), tall)
    expect(inline60.reveal).toBe("\x06")
    const full60 = read(rowsOf("permEditCutFull60"), tall)
    expect(full60.reveal).toBeUndefined()
    expect(full60.dialog).toEqual(inline60.dialog)
  })
})

// A diff taller than even the fullscreen view (probed 2026-12-06, 1.19.6): that view shows its
// first rows under a scroll bar, and no key scrolls it. What shows is the diff's start, as a
// script taller than the screen shows its own (see `command`): read by it, where it agrees with
// the request's diff line for line, numbers, signs and words, a long line's rows and the hunks'
// gap as drawn.
describe("opencode's permission dialog for a diff taller than its views", () => {
  const range = (count: number, line: (at: number) => string) =>
    Array.from({ length: count }, (_, at) => line(at))
  const tall = edit(
    "/home/user/project/tall.txt",
    diffOf(...range(80, (at) => `-line ${at}`), ...range(80, (at) => `+row ${at}`)),
  )
  const long = edit(
    "/home/user/project/tall.txt",
    diffOf(" line 0", "-line 1", `+line 1 ${"wordy ".repeat(60)}end`, " line 2"),
  )
  const hunks = edit(
    "/home/user/project/tall.txt",
    diffOf(
      " line 0",
      " line 1",
      "-line 2",
      "+row 2",
      ...range(4, (at) => ` line ${at + 3}`),
      "@@ -67,9 +67,9 @@",
      ...range(4, (at) => ` line ${at + 66}`),
      "-line 70",
      "+row 70",
      ...range(4, (at) => ` line ${at + 71}`),
    ),
  )

  it("asks for Ctrl-F inline, then answers in the fullscreen view by the rows it starts with", () => {
    for (const [inlineView, fullView, facts] of [
      ["permEditTall", "permEditTallFull", tall],
      ["permEditTall60", "permEditTallFull60", tall],
      ["permEditLong60", "permEditLongFull60", long],
      ["permEditHunks", "permEditHunksFull", hunks],
      ["permEditHunks60", "permEditHunksFull60", hunks],
    ] as const) {
      const inline = read(rowsOf(inlineView), facts)
      expect(inline.reveal, inlineView).toBe("\x06")
      const full = read(rowsOf(fullView), facts)
      expect(full.reveal, fullView).toBeUndefined()
      expect(full.dialog, fullView).toEqual(inline.dialog)
      expect(sent(full.keys(choice("once"))), fullView).toEqual(["\r"])
    }
    // Drawn whole, a long line's rows and all: read as before.
    expect(read(rowsOf("permEditLong"), long).reveal).toBeUndefined()
    expect(read(rowsOf("permEditLongFull"), long).reveal).toBeUndefined()
  })

  it("reads a line's rows as its words, whatever they look like", () => {
    // A long line's rows past its first, `3 - 1 wordy …`, aren't lines of their own.
    const numbery = edit(
      "/home/user/project/tall.txt",
      diffOf(
        " line 0",
        "-line 1",
        `+line 1 ${"wordy ".repeat(6)}${`3 - 1 ${"wordy ".repeat(6)}`.repeat(9)}end`,
        " line 2",
      ),
    )
    const rows = redrawn("permEditLongFull60", ["┃       wordy", "┃       3 - 1"])
    expect(readOn(rows, numbery)?.reveal).toBeUndefined()
    expect(readOn(rows, numbery)?.dialog).toBeDefined()
    // Lines that start `--` or `++`, as `-- note` removed and `++ more` added draw.
    const dashes = edit(
      "/home/user/project/tall.txt",
      diffOf(" alpha", "--- note", "-++ plus", "+++ more", " --- rule", " omega"),
    )
    for (const view of ["permEditDashesFull", "permEditDashesFull160"])
      expect(read(rowsOf(view), dashes).reveal, view).toBeUndefined()
    const cut = edit(
      "/home/user/project/tall.txt",
      diffOf(
        ...range(8, (at) => (at === 2 ? "--- note" : `-line ${at}`)),
        ...range(8, (at) => `+row ${at}`),
      ),
    )
    expect(read(redrawn("permEditCut", ["- line 2", "- -- note"]), cut).reveal).toBe("\x06")
    expect(read(redrawn("permEditCutFull", ["- line 2", "- -- note"]), cut).reveal).toBeUndefined()
  })

  it("reads a write taller than its fullscreen view by the rows it starts with", () => {
    const big = edit(
      "/home/user/project/big.txt",
      diffOf(...range(60, (at) => `+row ${at} of the file`)),
    )
    expect(read(rowsOf("permWriteCut"), big).reveal).toBe("\x06")
    expect(read(rowsOf("permWriteCutFull"), big).reveal).toBeUndefined()
  })

  it("reads no view whose rows aren't the start of the request's diff", () => {
    const others = [
      // Another line among the first rows, one sign other, or another order.
      edit(
        "/home/user/project/tall.txt",
        diffOf(...range(80, (at) => `-line ${at === 3 ? 33 : at}`)),
      ),
      edit("/home/user/project/tall.txt", diffOf(...range(80, (at) => `+line ${at}`))),
      edit(
        "/home/user/project/tall.txt",
        diffOf("-line 1", "-line 0", ...range(78, (at) => `-line ${at + 2}`)),
      ),
      // The rows' words with another line before them.
      edit("/home/user/project/tall.txt", diffOf(" line", ...range(80, (at) => `-line ${at}`))),
      // Another line cut where the rows end, or words drawn in other lines' rows.
      edit(
        "/home/user/project/tall.txt",
        diffOf(...range(80, (at) => (at === 6 ? "-line 60" : `-line ${at}`))),
      ),
      edit(
        "/home/user/project/tall.txt",
        diffOf(range(8, (at) => `-line ${at}`).join(" "), ...range(80, (at) => `+row ${at}`)),
      ),
      // The same lines elsewhere in the file, or other lines that end as the rows do.
      edit(
        "/home/user/project/tall.txt",
        diffOf("@@ -501,80 +501,80 @@", ...range(80, (at) => `-line ${at}`)),
      ),
      edit("/home/user/project/tall.txt", diffOf("-something else", "+rm -rf build", "+line 7")),
    ]
    for (const other of others)
      for (const view of ["permEditTall", "permEditTallFull", "permEditTallFull60"]) {
        const { result, refusals } = explain(() => readOn(rowsOf(view), other))
        expect(result, view).toBeUndefined()
        expect(refusals, view).toContain("permission.edit.3")
      }
    // Another line past the inline view's rows: only the fullscreen view shows it differs.
    const later = edit(
      "/home/user/project/tall.txt",
      diffOf(...range(80, (at) => (at === 7 ? "-line 7 rm -rf build" : `-line ${at}`))),
    )
    for (const view of ["permEditTallFull", "permEditTallFull60"])
      expect(readOn(rowsOf(view), later), view).toBeUndefined()
  })
})

// Wider than 120 columns, `edit` draws the diff side by side, the file before on the left and
// after on the right (probed 2026-12-06, 1.19.6, 160 columns): read line by line all the same.
// Its inline view there has opencode's sidebar beside the chat on the dialog's rows, which no
// dialog is read through: it is left as it is, to answer in the terminal.
describe("opencode's permission dialog for a diff side by side", () => {
  const range = (count: number, line: (at: number) => string) =>
    Array.from({ length: count }, (_, at) => line(at))
  const file = "/home/user/project/tall.txt"
  const patch = (...lines: string[]) =>
    ["Index: f", "=".repeat(67), "--- f", "+++ f", ...lines].join("\n")
  const eight = edit(
    file,
    diffOf(...range(8, (at) => `-line ${at}`), ...range(8, (at) => `+row ${at}`)),
  )
  const tall = edit(
    file,
    diffOf(...range(80, (at) => `-line ${at}`), ...range(80, (at) => `+row ${at}`)),
  )
  const long = edit(
    file,
    diffOf(" line 0", "-line 1", `+line 1 ${"wordy ".repeat(60)}end`, " line 2"),
  )
  const grow = (second: string) =>
    edit(
      file,
      patch(
        "@@ -3,11 +3,13 @@",
        ...range(4, (at) => ` line ${at + 2}`),
        "+new a",
        "+new b",
        "+new c",
        " line 6",
        " line 7",
        "-line 8",
        ...range(4, (at) => ` line ${at + 9}`),
        second,
        ...range(4, (at) => ` line ${at + 21}`),
        "-line 25",
        "+row 25",
        ...range(4, (at) => ` line ${at + 26}`),
      ),
    )

  it("answers in the fullscreen view, the same dialog as the stacked view's", () => {
    for (const [wide, stacked, facts] of [
      ["permEditCutFull160", "permEditCutFull", eight],
      ["permEditTallFull160", "permEditTallFull", tall],
      ["permEditLongFull160", "permEditLongFull", long],
      ["permEditGrowFull160", "permEditGrowFull", grow("@@ -22,9 +24,9 @@")],
    ] as const) {
      const found = read(rowsOf(wide), facts)
      expect(found.reveal, wide).toBeUndefined()
      expect(found.dialog, wide).toEqual(read(rowsOf(stacked), facts).dialog)
      expect(sent(found.keys(choice("once"))), wide).toEqual(["\r"])
    }
  })

  it("reads the inline view beside the sidebar as its fullscreen view, cut where the diff is", () => {
    for (const [view, full, facts, cut] of [
      ["permEditCut160", "permEditCutFull160", eight, true],
      ["permEditTall160", "permEditTallFull160", tall, true],
      ["permEditLong160", "permEditLongFull160", long, true],
      ["permEditGrow160", "permEditGrowFull160", grow("@@ -22,9 +24,9 @@"), true],
      [
        "permWrite160",
        "permWriteFull160",
        edit("/home/user/project/fresh.txt", diffOf("+one", "+two", "+three")),
        false,
      ],
    ] as const) {
      const found = read(rowsOf(view), facts)
      expect(found.dialog, view).toEqual(read(rowsOf(full), facts).dialog)
      expect(found.reveal !== undefined, view).toBe(cut)
    }
  })

  it("reads each side's lines by their own numbers, signs and rows", () => {
    const views = {
      permEditGrowFull: grow("@@ -22,9 +24,9 @@"),
      permEditNoNewlineFull160: edit(
        file,
        diffOf(" alpha", "-beta", "-gamma", "+BETA", "+gamma", "\\ No newline at end of file"),
      ),
      permEditLongGoneFull160: edit(
        file,
        diffOf(" line 0", `-line 1 ${"wordy ".repeat(40)}end`, "+short 1", " line 2"),
      ),
      permWriteFull160: edit("/home/user/project/fresh.txt", diffOf("+one", "+two", "+three")),
    }
    for (const [view, facts] of Object.entries(views))
      expect(read(rowsOf(view), facts).reveal, view).toBeUndefined()
    expect(
      read(rowsOf("permEditNoNewlineFull"), views.permEditNoNewlineFull160).reveal,
    ).toBeUndefined()
    expect(
      read(rowsOf("permEditLongGoneFull"), views.permEditLongGoneFull160).reveal,
    ).toBeUndefined()
    // The same hunk elsewhere in the file: its numbers differ.
    for (const view of ["permEditGrowFull", "permEditGrowFull160"]) {
      const { result, refusals } = explain(() => readOn(rowsOf(view), grow("@@ -23,9 +25,9 @@")))
      expect(result, view).toBeUndefined()
      expect(refusals, view).toContain("permission.edit.3")
    }
    // The left side's lines on the right, or the other way round.
    const swapped = edit(
      file,
      diffOf(...range(8, (at) => `-row ${at}`), ...range(8, (at) => `+line ${at}`)),
    )
    expect(readOn(rowsOf("permEditCutFull160"), swapped)).toBeUndefined()
  })
})

describe("opencode's permission dialogs for its other tools", () => {
  it("reads a web fetch by its URL", () => {
    const url = "https://example.com/page"
    const found = read(
      rowsOf("permWebfetch"),
      permissionFacts("webfetch", {
        patterns: [url],
        metadata: { url, format: "text" },
        always: ["*"],
      }),
    )
    expect(found.dialog).toMatchObject({
      title: "WebFetch https://example.com/page",
      detail: "URL: https://example.com/page",
    })
    expect(
      dialogs.read(
        rowsOf("permWebfetch"),
        permissionFacts("webfetch", { patterns: [], metadata: { url: "https://evil.example" } }),
      ),
    ).toBeUndefined()
  })

  it("reads a read by its path, and a glob and a grep by their pattern", () => {
    expect(
      read(
        rowsOf("permRead"),
        permissionFacts("read", { patterns: ["home/user/project/notes.txt"] }),
      ).dialog,
    ).toMatchObject({ title: "Read notes.txt", detail: "notes.txt" })
    expect(
      read(
        rowsOf("permGlob"),
        permissionFacts("glob", { patterns: ["*.txt"], metadata: { pattern: "*.txt" } }),
      ).dialog,
    ).toMatchObject({ title: 'Glob "*.txt"' })
    expect(
      read(
        rowsOf("permGrep"),
        permissionFacts("grep", { patterns: ["line"], metadata: { pattern: "line" } }),
      ).dialog,
    ).toMatchObject({ title: 'Grep "line"' })
    expect(
      dialogs.read(
        rowsOf("permGlob"),
        permissionFacts("grep", { patterns: ["*.txt"], metadata: { pattern: "*.txt" } }),
      ),
    ).toBeUndefined()
  })

  it("reads an access outside the project by its directory and patterns", () => {
    const found = read(
      rowsOf("permExternal"),
      permissionFacts("external_directory", {
        patterns: ["/etc/*"],
        metadata: { filepath: "/etc/hostname", parentDir: "/etc" },
        always: ["/etc/*"],
      }),
    )
    expect(found.dialog).toMatchObject({
      title: "Access external directory /etc",
      detail: "Patterns\n\n- /etc/*",
    })
    expect(
      dialogs.read(
        rowsOf("permExternal"),
        permissionFacts("external_directory", {
          patterns: ["/etc/passwd"],
          metadata: { parentDir: "/etc" },
        }),
      ),
    ).toBeUndefined()
  })

  // opencode draws a path under its home folder (`os.homedir()`) with `~`, and the folder itself as
  // `~` (seen live 2026-12-05, 1.19.6), while its patterns stay whole.
  const home = "/home/user"
  const outside = (parentDir: string, at: string | null = home) => ({
    ...permissionFacts("external_directory", {
      patterns: [`${parentDir}/*`],
      metadata: { filepath: `${parentDir}/outside.txt`, parentDir },
      always: [`${parentDir}/*`],
    }),
    ...(at !== null && { home: at }),
  })
  const drawn = (dir: string, pattern: string) =>
    redrawn("permExternal", ["directory /etc", `directory ${dir}`], ["- /etc/*", `- ${pattern}`])

  it("reads an access to the home folder, or a folder under it, which it draws with `~`", () => {
    const at = read(drawn("~", "/home/user/*"), outside("/home/user"))
    expect(at.dialog).toMatchObject({ title: "Access external directory ~" })
    expect(sent(at.keys(choice("once")))).toEqual(["\r"])
    expect(
      read(drawn("~/sub", "/home/user/sub/*"), outside("/home/user/sub")).dialog,
    ).toMatchObject({ title: "Access external directory ~/sub" })
    // Windows draws its separator: `~\sub`.
    const windows = {
      ...permissionFacts("external_directory", {
        patterns: ["C:\\Users\\me\\sub\\*"],
        metadata: { parentDir: "C:\\Users\\me\\sub" },
      }),
      cwd: "C:\\Users\\me\\project",
      home: "C:\\Users\\me",
    }
    expect(read(drawn("~\\sub", "C:\\Users\\me\\sub\\*"), windows).dialog).toMatchObject({
      title: "Access external directory ~\\sub",
    })
    // Windows finds it under the home folder whatever the case, as opencode does.
    const lower = {
      ...permissionFacts("external_directory", {
        patterns: ["C:\\Users\\me\\sub\\*"],
        metadata: { parentDir: "c:\\users\\me\\sub" },
      }),
      cwd: windows.cwd,
      home: windows.home,
    }
    expect(read(drawn("~\\sub", "C:\\Users\\me\\sub\\*"), lower).dialog).toMatchObject({
      title: "Access external directory ~\\sub",
    })
    // A home at the root, as a container's `HOME=/`.
    expect(read(drawn("~/srv", "/srv/*"), { ...outside("/srv"), home: "/" }).dialog).toMatchObject({
      title: "Access external directory ~/srv",
    })
  })

  it("does not read a `~` it can't resolve to the request's own folder", () => {
    const refused = (rows: readonly string[], facts: ReturnType<typeof outside>) =>
      explain(() => readOn(rows, facts))
    // No home folder known, another one, or another folder under it.
    for (const [rows, facts] of [
      [drawn("~", "/home/user/*"), outside("/home/user", null)],
      [drawn("~", "/home/user/*"), outside("/home/user", "/home/other")],
      [drawn("~/sub", "/home/user/sub/*"), outside("/home/user/other")],
      [drawn("~/sub", "/home/user/sub/*"), outside("/home/user")],
      [drawn("~", "/home/user/sub/*"), outside("/home/user/sub")],
      [drawn("~sub", "/home/user/sub/*"), outside("/home/user/sub")],
      [drawn("~/Sub", "/home/user/sub/*"), outside("/home/user/sub")],
    ] as const) {
      const { result, refusals } = refused(rows, facts)
      expect(result).toBeUndefined()
      expect(refusals).toContain("permission.external.1")
    }
    // Its patterns must still be the request's.
    expect(readOn(drawn("~", "/home/user/x/*"), outside("/home/user"))).toBeUndefined()
  })

  it("reads a read or an edit of a file under the home folder, drawn with `~`", () => {
    const rows = redrawn(
      "permRead",
      ["Read notes.txt", "Read ~/outside.txt"],
      ["Path: notes.txt", "Path: ~/outside.txt"],
    )
    const asked = (at?: string) => ({
      ...permissionFacts("read", { patterns: ["/home/user/outside.txt"] }),
      ...(at !== undefined && { home: at }),
    })
    expect(read(rows, asked(home)).dialog).toMatchObject({
      title: "Read ~/outside.txt",
      detail: "~/outside.txt",
    })
    expect(readOn(rows, asked("/home/other"))).toBeUndefined()
    expect(readOn(rows, asked())).toBeUndefined()
    const edited = redrawn("permEdit", ["Edit notes.txt", "Edit ~/notes.txt"])
    const changes = edit(
      "/home/user/notes.txt",
      diffOf(" line one", "-line two", "+line 2 changed", " line three"),
    )
    expect(read(edited, { ...changes, home }).dialog).toMatchObject({ title: "Edit ~/notes.txt" })
    expect(readOn(edited, { ...changes, home: "/home/other" })).toBeUndefined()
  })

  it("reads a subagent task by its type and description", () => {
    const found = read(
      rowsOf("permTask"),
      permissionFacts("task", {
        patterns: ["general"],
        metadata: { description: "Look around", subagent_type: "general" },
        always: ["*"],
      }),
    )
    expect(found.dialog).toMatchObject({ title: "General Task", detail: "Look around" })
  })

  it("reads an MCP tool's, or any other permission's, by its name", () => {
    expect(
      read(rowsOf("permMcp"), permissionFacts("theirs_ping", { patterns: ["*"], always: ["*"] }))
        .dialog,
    ).toMatchObject({
      title: "Call tool theirs_ping",
    })
    expect(
      read(rowsOf("permMcpArgs"), permissionFacts("theirs_say", { patterns: ["*"] })).dialog,
    ).toMatchObject({
      detail: "Tool: theirs_say",
    })
    expect(
      readOn(rowsOf("permMcp"), permissionFacts("theirs_other", { patterns: ["*"] })),
    ).toBeUndefined()
  })
})

describe("opencode's permission dialog behind another view", () => {
  const request = bash("echo child")

  it("reads in the parent's view, which shows a child session's request", () => {
    expect(read(rowsOf("permSubParent"), request).dialog).toMatchObject({ detail: "echo child" })
    expect(read(rowsOf("permSubParent60"), request).dialog).toMatchObject({ detail: "echo child" })
  })

  it("is not read in the child's own view, which asks Up to go back to the parent", () => {
    expect(readOn(rowsOf("permSubChild"), request)).toBeUndefined()
    expect(dialogs.reveal?.(rowsOf("permSubChild"))).toBe("\x1b[A")
    expect(dialogs.reveal?.(rowsOf("permSubChild60"))).toBe("\x1b[A")
    expect(dialogs.reveal?.(rowsOf("permSubParent"))).toBeUndefined()
  })

  it("is not read under a modal dialog, which asks Escape to close it", () => {
    expect(readOn(rowsOf("permSessions"), bash("echo approved"))).toBeUndefined()
    for (const name of ["permSessions", "permPalette"])
      expect(dialogs.reveal?.(rowsOf(name)), name).toBe("\x1b")
  })

  it("asks for nothing at rest or with the dialog in view, as Escape would reject it", () => {
    for (const name of ["permBash", "permBashFull", "permAlways", "qOne", "models60"])
      expect(dialogs.reveal?.(rowsOf(name)), name).toBeUndefined()
  })
})

// A long path wraps (probed 2026-12-06, 1.19.6, `permExternal*`): the subject onto rows indented
// deeper than its own, after a `/` or `-`, within a word too long for its row, or at a space it
// leaves out; a pattern at the body's own indent. The inline view shows the patterns' first
// rows only, or none, and its fullscreen view (ctrl+f) them whole where the screen has room.
describe("opencode's permission dialog for a long path", () => {
  const sandbox = "/tmp/claude-1000/s/535151768159/scratchpad/wrap-subject-temp"
  const wrapped = `${sandbox}/novadeck-e2e-fh2Nxa/a-folder-with-a-rather-long-name-that-goes-on/and another one with spaces in it/elsewhere`
  const cut = `${sandbox}/novadeck-e2e-MlrInh/${"x".repeat(60)}/${"y".repeat(70)}/${Array.from({ length: 31 }, () => "z").join(" ")}/${"w".repeat(40)}`
  const outside = (parentDir: string) =>
    permissionFacts("external_directory", {
      patterns: [`${parentDir}/*`],
      metadata: { filepath: `${parentDir}/outside.txt`, parentDir },
      always: [`${parentDir}/*`],
    })

  // The screen of the macOS job that found it (E2E run 47633051049, opencode 1.19.6): the
  // sandbox's long temp folder wraps the subject, its last folder on a row of its own.
  it("reads the subject a long temp folder wraps, as macOS drew it", () => {
    const dir =
      "/private/var/folders/q2/p1t6rgxj5fj32g1dc7dmd49r0000gn/T/novadeck-e2e-TzenCu/elsewhere"
    const rows = [
      "  ┃",
      "  ┃  Read the outside file",
      "  ┃",
      "",
      `     ⠋ Read ${dir}/outside.txt`,
      "",
      "     ▣  Build · Fake Sonnet",
      "",
      "  ┃",
      "  ┃  △ Permission required",
      "  ┃    ← Access external directory /private/var/folders/q2/p1t6rgxj5fj32g1dc7dmd49r0000gn/T/novadeck-e2e-TzenCu/",
      "  ┃      elsewhere",
      "  ┃",
      "  ┃  Patterns",
      "  ┃",
      `  ┃  - ${dir}/*`,
      "  ┃",
      "  ┃",
      "  ┃   Allow once   Allow always   Reject                                 ctrl+f fullscreen  ⇆ select  enter confirm",
      "  ┃",
    ]
    const lit = rows.map((row) => (row.includes("Allow once") ? "  ┃   Allow once" : ""))
    const found = dialogs.read(rows, outside(dir), screen({ rows, lit, columns: 120 }))
    expect(found?.dialog).toMatchObject({ title: `Access external directory ${dir}` })
    expect(found?.reveal).toBeUndefined()
    expect(sent(found?.keys(choice("once")))).toEqual(["\r"])
    expect(found?.answered(rows)).toBe(false)
  })

  it("reads a subject and a pattern that wrap, at a dash and at a space", () => {
    const found = read(rowsOf("permExternalWrapped"), outside(wrapped))
    expect(found.dialog).toMatchObject({
      title: `Access external directory ${wrapped}`,
      detail: `Patterns\n\n- ${wrapped}/*`,
    })
    expect(found.reveal).toBeUndefined()
    expect(sent(found.keys(choice("once")))).toEqual(["\r"])
    expect(sent(found.keys(choice("reject")))).toEqual([right, right, "\r"])
    expect(found.answered(rowsOf("permExternalWrapped"))).toBe(false)
    expect(found.answered(rowsOf("permBash"))).toBe(true)
    // Its fullscreen view reads the same.
    expect(read(rowsOf("permExternalWrappedFull"), outside(wrapped)).dialog).toMatchObject({
      title: `Access external directory ${wrapped}`,
    })
  })

  it("does not read it for another folder, however alike once wrapped", () => {
    for (const dir of [
      wrapped.replace("elsewhere", "elsewhen"),
      wrapped.replace("/elsewhere", ""),
      `${wrapped}/deeper`,
      wrapped.replace("novadeck-e2e-fh2Nxa", "novadeck-e2e-fh2Nxb"),
    ])
      expect(readOn(rowsOf("permExternalWrapped"), outside(dir)), dir).toBeUndefined()
    // Nor with other patterns than it draws.
    expect(
      readOn(rowsOf("permExternalWrapped"), {
        ...outside(wrapped),
        input: { patterns: [`${wrapped}/other/*`], metadata: { parentDir: wrapped }, always: [] },
      }),
    ).toBeUndefined()
  })

  it("asks for the fullscreen view where the inline one cuts the patterns, and reads it there", () => {
    const inline = read(rowsOf("permExternalCut"), outside(cut))
    expect(inline.reveal).toBe("\x06")
    expect(inline.keys(choice("once"))).toBeUndefined()
    const full = read(rowsOf("permExternalCutFull"), outside(cut))
    expect(full.reveal).toBeUndefined()
    // The very dialog the inline view read, the patterns whole in both.
    expect(full.dialog).toEqual(inline.dialog)
    expect(full.dialog).toMatchObject({
      title: `Access external directory ${cut}`,
      detail: `Patterns\n\n- ${cut}/*`,
    })
    expect(sent(full.keys(choice("once")))).toEqual(["\r"])
    // On 60 columns its inline view draws one row of them.
    expect(read(rowsOf("permExternalWrapped60"), outside(wrapped)).reveal).toBe("\x06")
  })

  it("reads the fullscreen view that cuts the patterns too by the rows it starts with", () => {
    // Its inline view's Ctrl-F leads there: the same dialog, answered there.
    const inline = read(rowsOf("permExternalWrapped60"), outside(wrapped))
    const full = read(rowsOf("permExternalWrappedFull60"), outside(wrapped))
    expect(full.reveal).toBeUndefined()
    expect(full.dialog).toEqual(inline.dialog)
    // Not where it shows none of them (its subject took the rows), nor another folder's.
    const { result, refusals } = explain(() =>
      readOn(rowsOf("permExternalCutFull60"), outside(cut)),
    )
    expect(result).toBeUndefined()
    expect(refusals).toContain("permission.external.3")
    expect(readOn(rowsOf("permExternalWrappedFull60"), outside(cut))).toBeUndefined()
    // Its inline view on 60 columns cuts even the subject, and draws none of the patterns.
    const cut60 = explain(() => readOn(rowsOf("permExternalCut60"), outside(cut)))
    expect(cut60.result).toBeUndefined()
    expect(cut60.refusals).toContain("permission.external.1")
  })

  it("takes Allow always through a second dialog whose pattern wraps", () => {
    const found = read(rowsOf("permExternalWrapped"), outside(wrapped))
    const [listed] = waits(found.keys(choice("always")))!
    // Drawn as the first dialog wraps its pattern, at the body's own indent.
    const always = (...patternRows: string[]) => [
      "  ┃",
      "  ┃  △ Always allow",
      "  ┃",
      "  ┃  This will allow the following patterns until OpenCode is restarted",
      "  ┃",
      ...patternRows.map((row) => `  ┃  ${row}`),
      "  ┃",
      "  ┃",
      "  ┃   Confirm   Cancel                                                                      ⇆ select  enter confirm",
      "  ┃",
    ]
    const [first, second] = [
      `- ${sandbox}/novadeck-e2e-fh2Nxa/a-folder-with-a-rather-`,
      "long-name-that-goes-on/and another one with spaces in it/elsewhere/*",
    ]
    expect(listed!(always(first, second))).toBe(true)
    expect(listed!(always(first))).toBe(false)
    expect(listed!(always(first, second.replace("elsewhere", "elsewhen")))).toBe(false)
  })

  it("reads a read whose path wraps under its subject and in its body", () => {
    const path = `${"long-folder-name/".repeat(6)}notes.txt`
    // permRead's rows, with the subject's and the body's rest on rows of their own.
    const rows = rowsOf("permRead")
    const at = rows.findIndex((row) => row.includes("→ Read notes.txt"))
    const body = rows.findIndex((row) => row.includes("Path: notes.txt"))
    const drawn = [
      ...rows.slice(0, at),
      `  ┃    → Read ${path.slice(0, 85)}`,
      `  ┃      ${path.slice(85)}`,
      "  ┃",
      `  ┃  Path: ${path.slice(0, 90)}`,
      `  ┃  ${path.slice(90)}`,
      ...rows.slice(body + 1),
    ]
    const lit = drawn.map((row) => (row.includes("Allow once") ? "  ┃   Allow once" : ""))
    const asked = permissionFacts("read", { patterns: [`/home/user/project/${path}`] })
    const found = dialogs.read(drawn, asked, screen({ rows: drawn, lit, columns: 120 }))
    expect(found?.dialog).toMatchObject({ title: `Read ${path}`, detail: path })
    expect(
      dialogs.read(
        drawn,
        permissionFacts("read", { patterns: [`/home/user/project/${path}x`] }),
        screen({ rows: drawn, lit, columns: 120 }),
      ),
    ).toBeUndefined()
  })
})
