import {
  dialogRecord,
  readRecord,
  type DialogRecord,
} from "@novadeck/harness-core/testing/dialog-record"
import { refusalProblems } from "@novadeck/harness-core/testing/refusal-guard"
import { describe, expect, it } from "vitest"

import { dialogs } from "./dialogs.js"
import {
  bash,
  colours,
  permissionFacts,
  questionFacts,
  readOn,
  redrawn,
  rowsOf,
  screens,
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
