import {
  dialogRecord,
  readRecord,
  type DialogRecord,
} from "@novadeck/harness-core/testing/dialog-record"
import { refusalProblems } from "@novadeck/harness-core/testing/refusal-guard"
import { describe, expect, it } from "vitest"

import { sidebarAt } from "./dialog-screen.js"
import { dialogs } from "./dialogs.js"
import {
  bash,
  choice,
  colours,
  permissionFacts,
  questionFacts,
  questionsAnswer,
  read,
  readOn,
  redrawn,
  right,
  rowsOf,
  screens,
  sent,
} from "./dialogs.test-support.js"

describe("opencode's dialogs", () => {
  it("read no plan: it draws none", () => {
    expect(
      readOn(rowsOf("permBash"), { kind: "plan", tool: "plan", cwd: null, input: null }),
    ).toBeUndefined()
    expect(dialogs.screenRequest).toBeUndefined()
  })

  it("read a permission or a question only for the kind the request says", () => {
    expect(readOn(rowsOf("qOne"), bash("echo approved"))).toBeUndefined()
    expect(readOn(rowsOf("permBash"), questionFacts(colours()))).toBeUndefined()
  })

  it("read nothing from its screens at rest or under its other dialogs", () => {
    for (const name of [
      "models",
      "models60",
      "help",
      "palette",
      "connectKey",
      "refused401",
      "noProviders",
    ]) {
      expect(readOn(rowsOf(name), bash("echo approved")), name).toBeUndefined()
      expect(readOn(rowsOf(name), questionFacts(colours())), name).toBeUndefined()
    }
  })

  it("hold still for a spinner on the tool's row, and for nothing else", () => {
    const rows = rowsOf("permExternal")
    const at = rows.findIndex((row) => /^ +⠋ Read \/etc\/hostname/.test(row))
    expect(at).toBeGreaterThanOrEqual(0)
    const turned = rows.map((row, index) => (index === at ? row.replace("⠋", "⠼") : row))
    expect(dialogs.steady!(turned)).toEqual(dialogs.steady!(rows))
    // Only the spinner goes: the rest of its row, and every other row, stay as drawn.
    expect(dialogs.steady!(rows)[at]).toBe(rows[at]!.replace("⠋", " "))
    expect(dialogs.steady!(rows).filter((_, index) => index !== at)).toEqual(
      rows.filter((_, index) => index !== at),
    )
    // A braille character inside a row, as a path's or a message's, is no spinner.
    const quoted = "  ┃  - /tmp/⠋notes/*"
    expect(dialogs.steady!([quoted])).toEqual([quoted])
  })

  it("keep every read's rejection to a static code", () => {
    expect(refusalProblems(import.meta.dirname)).toEqual([])
  })

  it("replay a saved dialog, as the runner wrote it, through the adapter", () => {
    const saved = dialogRecord({
      harness: "opencode",
      version: "1.19.6",
      now: new Date("2026-11-22T12:00:00Z"),
      reason: "unrecognized",
      refusals: [],
      request: bash("echo approved"),
      rows: [...rowsOf("permBash")],
      lit: screens.permBash!.lit,
      columns: 120,
    })
    const file = JSON.parse(JSON.stringify(saved)) as DialogRecord
    expect(readRecord(dialogs, file)).toMatchObject({
      read: { dialog: { type: "choices", detail: "echo approved" } },
    })
  })

  it("replay a saved dialog with the home folder it drew `~` for", () => {
    const rows = redrawn(
      "permExternal",
      ["directory /etc", "directory ~"],
      ["- /etc/*", "- /home/user/*"],
    )
    const saved = dialogRecord({
      harness: "opencode",
      version: "1.19.6",
      now: new Date("2026-12-05T12:00:00Z"),
      reason: "unrecognized",
      refusals: [],
      request: {
        ...permissionFacts("external_directory", {
          patterns: ["/home/user/*"],
          metadata: { parentDir: "/home/user" },
        }),
        home: "/home/user",
      },
      rows: [...rows],
      lit: screens.permExternal!.lit,
      columns: 120,
    })
    const file = JSON.parse(JSON.stringify(saved)) as DialogRecord
    expect(file.request.home).toBe("/home/user")
    expect(readRecord(dialogs, file)).toMatchObject({
      read: { dialog: { title: "Access external directory ~" } },
    })
  })

  it("take a permission's facts as the plugin gives them, whole", () => {
    expect(readOn(rowsOf("permBash"), { ...bash("echo approved"), input: null })).toBeUndefined()
    expect(
      readOn(rowsOf("permBash"), permissionFacts("bash", { patterns: ["echo approved"] })),
    ).toBeUndefined()
  })
})

// Wider than 120 columns opencode shows its sidebar, its last 42 columns, beside the chat: its
// words on the dialog's rows too, past a gap (probed 2026-12-06, 1.19.6, at 140, 160 and 200
// columns). Every dialog reads beside it, as it would without it.
describe("opencode's dialogs beside its sidebar", () => {
  const color = questionFacts({
    question: "Which color should the button be?",
    header: "Color",
    multiple: false,
    options: [
      { label: "Blue", description: "The house color." },
      { label: "Green", description: "Calmer." },
    ],
  })

  it("read a permission as without it, its selection from the colours beside it", () => {
    const narrow = read(rowsOf("permBash"), bash("echo approved"))
    for (const name of [
      "permBash140",
      "permBash160",
      "permBash200",
      "permBashNoSidebar160",
      "permBashFull160",
    ]) {
      const found = read(rowsOf(name), bash("echo approved"))
      expect(found.dialog, name).toEqual(narrow.dialog)
      expect(found.reveal, name).toBeUndefined()
      expect(sent(found.keys(choice("once"))), name).toEqual(["\r"])
      expect(sent(found.keys(choice("reject"))), name).toEqual([right, right, "\r"])
      // Still up, it isn't answered.
      expect(found.answered?.(rowsOf(name)), name).toBe(false)
    }
  })

  it("read a question as without it, and see it still up", () => {
    for (const name of ["qColor160", "qColor200"]) {
      const found = read(rowsOf(name), color)
      expect(found.dialog, name).toMatchObject({
        type: "questions",
        questions: [
          {
            question: "Which color should the button be?",
            options: [{ label: "Blue" }, { label: "Green" }],
          },
        ],
      })
      expect(sent(found.keys(questionsAnswer({ question: "1", options: ["2"] }))), name).toEqual([
        "2",
      ])
      expect(found.answered?.(rowsOf(name)), name).toBe(false)
    }
  })

  it("see a dialog still up beside the sidebar its read found, whatever covers its gap later", () => {
    // A toast's box over the sidebar's top rows, across its gap: found again on this screen, the
    // sidebar would be missed, its words left on the dialog's rows.
    const toast = (rows: readonly string[]) =>
      rows.map((row, at) =>
        at < 2 || at > 4
          ? row
          : `${row.padEnd(160).slice(0, 110)}${`┃${at === 3 ? "  Copied" : ""}`.padEnd(46)}┃`,
      )
    expect(sidebarAt(toast(rowsOf("permBash160")))).not.toBe(120)
    const permission = read(rowsOf("permBash160"), bash("echo approved"))
    expect(permission.answered?.(toast(rowsOf("permBash160")))).toBe(false)
    const question = read(rowsOf("qColor160"), color)
    expect(question.answered?.(toast(rowsOf("qColor160")))).toBe(false)
    // Gone, it is answered.
    expect(permission.answered?.(rowsOf("qColor160"))).toBe(true)
  })

  it("find it where it shows, 40 columns from the screen's edge, and nowhere else", () => {
    expect(sidebarAt(rowsOf("permBash140"))).toBe(100)
    expect(sidebarAt(rowsOf("permBash160"))).toBe(120)
    expect(sidebarAt(rowsOf("permBash200"))).toBe(160)
    expect(sidebarAt(rowsOf("qColor160"))).toBe(120)
    for (const name of ["permBashNoSidebar160", "permBashFull160"])
      expect(sidebarAt(rowsOf(name)), name).toBe(false)
    // Nor does a fullscreen diff drawn side by side, whose right side starts past two blank
    // columns on every row, as the sidebar's words do, but runs on to the screen's edge.
    const sideBySide = Object.keys(screens).filter((name) =>
      /^perm(Edit|Write)\w*Full160$/.test(name),
    )
    expect(sideBySide.length).toBeGreaterThan(6)
    expect(sideBySide.filter((name) => sidebarAt(rowsOf(name)) !== false)).toEqual([])
    // No screen 120 columns wide or narrower shows it.
    const narrow = Object.entries(screens).filter(([, screen]) => screen.columns <= 120)
    expect(narrow.length).toBeGreaterThan(50)
    expect(narrow.filter(([, screen]) => sidebarAt(screen.rows) !== false)).toEqual([])
  })
})
