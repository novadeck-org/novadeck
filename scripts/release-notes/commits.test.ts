import { describe, expect, it } from "vitest"

import { maxWhy, parseCommit, parseCommits, whatOf, whyOf } from "./commits.ts"
import { commit, commits } from "./fixtures.ts"

describe("the commits a release is written from", () => {
  it("keeps the features, fixes and speedups that are the app's, each with its pull request", () => {
    expect(parseCommits(commits).map((each) => each.pr)).toEqual([
      181, 188, 195, 330, 328, 203, 198, 100, 261, 282, 126,
    ])
  })

  it("drops other types and the scopes of the demo, wire, atlas, release, scripts, harnesses and CI", () => {
    const dropped = commits.filter((raw) => !parseCommit(raw))
    expect(dropped.map((raw) => raw.subject.replace(/:.*/, ""))).toEqual([
      "refactor(runner)",
      "fix(scripts)",
      "fix(harnesses)",
      "feat(demo)",
      "feat(wire)",
      "fix(ci)",
      "feat(release)",
    ])
  })

  it("drops the scopes of tests, dependencies and benchmarks, so their fixes are not counted", () => {
    for (const scope of ["test", "tests", "e2e", "deps", "bench", "specs", "flakes"])
      expect(
        parseCommit({ sha: "a", subject: `fix(${scope}): a thing (#1)`, body: "" }),
      ).toBeUndefined()
  })

  it("keeps the phone app's changes, which every release carries", () => {
    for (const type of ["feat", "fix", "perf"] as const)
      expect(
        parseCommit({ sha: "a", subject: `${type}(mobile): a thing (#1)`, body: "" }),
      ).toMatchObject({ type, scope: "mobile", subject: "a thing", pr: 1 })
  })

  it("keeps a commit about the chat view, and the sentences of a What that name it", () => {
    expect(
      parseCommit({ sha: "a", subject: "feat(ui): chat shows plans (#1)", body: "" }),
    ).toMatchObject({ pr: 1 })
    expect(
      parseCommit({ sha: "a", subject: "feat(chat): reply from a chat (#6)", body: "" }),
    ).toMatchObject({
      scope: "chat",
      pr: 6,
    })
    expect(
      parseCommit({ sha: "a", subject: "feat(ui,chat): a thing (#7)", body: "" }),
    ).toMatchObject({ pr: 7 })
    const what = parseCommit({
      sha: "a",
      subject: "feat(ui): plans open beside the terminal (#2)",
      body: "## What\n\nPlans open on their own. The chat view shows them too. They can be edited.\n- The chat renders it.\n- Notes work.\n\n## Why\n\nx",
    })!.what
    expect(what).toBe(
      "Plans open on their own. The chat view shows them too. They can be edited.\n- The chat renders it.\n- Notes work.",
    )
  })

  it("removes a whole sentence about the demos from a hard-wrapped What, plurals included", () => {
    const what = parseCommit({
      sha: "a",
      subject: "feat(ui): answer agents from the Inbox (#3)",
      body: [
        "## What",
        "",
        "Agents are answered from the Inbox. A permission can also be answered from the",
        "chat box, without switching terminals. Rows clear themselves.",
        "",
        "- The demos show the same rows",
        "  on a fake runner.",
        "- Held messages wait for the agent.",
        "1. Open the Inbox. The demo stays out of it.",
        "",
        "## Why",
        "",
        "x",
      ].join("\n"),
    })!.what
    expect(what).toBe(
      "Agents are answered from the Inbox. A permission can also be answered from the chat box, without switching terminals. Rows clear themselves.\n\n- Held messages wait for the agent.\n1. Open the Inbox.",
    )
    expect(
      parseCommit({ sha: "a", subject: "fix(ui): demos load faster (#5)", body: "" }),
    ).toBeUndefined()
  })

  it("keeps sentences naming a chat or the chat view, as #282's did", () => {
    const what = whatOf(
      [
        "## What",
        "",
        "Shortcuts work from a terminal. From terminal input (but not a chat's box), the",
        "keymap's layers run in the capture phase. A chat-approved permission rings. Rows",
        "open in a chat view. A chat box opens. Done.",
      ].join("\n"),
    )
    expect(what).toBe(
      "Shortcuts work from a terminal. From terminal input (but not a chat's box), the keymap's layers run in the capture phase. A chat-approved permission rings. Rows open in a chat view. A chat box opens. Done.",
    )
  })

  it("strips URLs from the What, and keeps the words around them", () => {
    const what = parseCommit({
      sha: "a",
      subject: "feat(ui): a thing (#7)",
      body: "## What\n\nSee https://example.com/x?y=1 and www.example.org now. It works.",
    })!.what
    expect(what).not.toMatch(/example|http|www/)
    expect(what).toContain("It works.")
  })

  it("leaves out a commit and the revert that undoes it, by quoted subject, typed subject or number", () => {
    const raw = (subject: string, body = "") => ({ sha: subject, subject, body })
    const kept = raw("feat(ui): keep me (#1)")
    const quoted = parseCommits([
      raw("feat(ui): add a thing (#2)"),
      kept,
      raw('Revert "feat(ui): add a thing (#2)" (#3)'),
    ])
    expect(quoted.map((each) => each.pr)).toEqual([1])
    const typed = parseCommits([
      raw("fix(runner): stop a loop (#4)"),
      kept,
      raw("revert(runner): stop a loop (#5)"),
    ])
    expect(typed.map((each) => each.pr)).toEqual([1])
    const numbered = parseCommits([
      raw("feat: first (#6)"),
      kept,
      raw("revert: undo the change", "This reverts #6, which broke it."),
    ])
    expect(numbered.map((each) => each.pr)).toEqual([1])
    // A revert of a revert brings the original back: both reverts and the commit's fate follow order.
    const restored = parseCommits([
      raw("feat(ui): add a thing (#2)"),
      raw('Revert "feat(ui): add a thing (#2)" (#3)'),
      raw('Revert "Revert "feat(ui): add a thing (#2)" (#3)" (#4)'),
    ])
    expect(restored.map((each) => each.pr)).toEqual([2])
    // A typed revert names a type-less subject: another scope's commit is not its target.
    const other = parseCommits([
      raw("fix(ui): stop a loop (#4)"),
      raw("revert(runner): stop a loop (#5)"),
    ])
    expect(other.map((each) => each.pr)).toEqual([4])
    // A quoted revert matches the whole subject, type and scope included.
    const quotedOther = parseCommits([
      raw("fix(ui): stop a loop (#4)"),
      raw('Revert "fix(runner): stop a loop" (#5)'),
    ])
    expect(quotedOther.map((each) => each.pr)).toEqual([4])
    // A revert of something outside the range cancels nothing in it.
    expect(parseCommits([kept, raw('Revert "feat: old thing (#9)" (#10)')])).toHaveLength(1)
  })

  it("takes the type, scope and pull request number off the subject", () => {
    expect(parseCommit(commit(330))).toMatchObject({
      type: "feat",
      scope: "ui",
      pr: 330,
      subject: "assistive technology hears who leads whom in a team's tab descriptions",
    })
    expect(parseCommit(commit(181))).toMatchObject({
      scope: undefined,
      subject: "word handles for terminals, shown as @moth",
    })
  })

  it("keeps a subject without a pull request number, and drops one that is not conventional", () => {
    expect(
      parseCommit({ sha: "a", subject: "fix(ui): refine workspace header", body: "" }),
    ).toMatchObject({
      pr: undefined,
    })
    expect(parseCommit({ sha: "a", subject: "Merge branch 'main'", body: "" })).toBeUndefined()
  })

  it("reads only the What of the body", () => {
    const what = parseCommit(commit(330))!.what
    expect(what).toMatch(/^Each team member's sidebar tab now names its team/)
    expect(what).not.toMatch(/Follow-up to #328/)
    expect(what).not.toMatch(/## /)
  })

  it("has no What for a body without one, and cuts a long one", () => {
    expect(whatOf("Just a note.\n\n## Why\n\nBecause.")).toBe("")
    expect(whatOf("## What\n\nShort.\n")).toBe("Short.")
    const long = whatOf(`## What\n\n${"word ".repeat(400)}\n\n## Why\n\nno`)
    expect(long.length).toBeLessThan(710)
    expect(long.endsWith("...")).toBe(true)
  })

  it("reads the Why as it reads the What: to the next heading, unwrapped, without links, cut", () => {
    expect(
      whyOf(
        "## What\n\nA thing.\n\n## Why\n\nYou couldn't tell\nwhich went together. https://x.y/z\n\n## Impact\n\nno",
      ),
    ).toBe("You couldn't tell which went together.")
    expect(whyOf("## What\n\nA thing.")).toBe("")
    expect(whyOf("## Why\n\nThe demo needs it. A real reason.")).toBe("A real reason.")
    expect(whyOf("## Why\n\nBuilds on #373, which split it. Closes #383. A real reason.")).toBe(
      "A real reason.",
    )
    expect(whyOf("## Why\n\n<!-- Name the need or problem. -->\n\n## Impact\n\nno")).toBe("")
    expect(whatOf("## What\n\n<!-- Describe it. -->\nLike #330, tabs name teams.")).toBe(
      "Like #330, tabs name teams.",
    )
    const long = whyOf(`## Why\n\n${"word ".repeat(400)}`)
    expect(long.length).toBeLessThanOrEqual(maxWhy + 3)
    expect(long.endsWith("...")).toBe(true)
  })
})

describe("parseCommit and the scopes", () => {
  const raw = (subject: string) => ({ sha: "a", subject, body: "## What\n\nSomething changed.\n" })

  it("leaves out the excluded scopes, the harnesses' too", () => {
    for (const scope of ["atlas", "scripts", "wire", "ci", "release", "harnesses"])
      expect(parseCommit(raw(`fix(${scope}): x (#1)`))).toBeUndefined()
  })

  it("never keeps what is not announced", () => {
    expect(parseCommit(raw("fix(chat): x (#1)"))).toMatchObject({ pr: 1 })
    expect(parseCommit(raw("fix(demo): x (#1)"))).toBeUndefined()
  })
})
