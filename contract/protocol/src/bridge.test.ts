import { describe, expect, it } from "vitest"

import {
  desktopBadgeOf,
  parseKeepAwakeWish,
  parseProjectWindowShown,
  windowKeyOf,
  parseProjectWindowsState,
  parseProjectWindowTarget,
  parseUpdateOffer,
  parseWhatsNew,
  rendererPoolOf,
  webglContextsOf,
} from "./bridge.js"

describe("a WebGL context limit", () => {
  it.each([3, 16, 64, 1024])("is %s, a whole number in range", (value) => {
    expect(webglContextsOf(value)).toBe(value)
  })

  it.each([
    ["too few", 2],
    ["too many", 1025],
    ["a fraction", 62.5],
    ["not finite", Number.NaN],
    ["text", "64"],
    ["nothing", undefined],
  ])("is nothing when %s", (_name, value) => {
    expect(webglContextsOf(value)).toBeUndefined()
  })
})

describe("a renderer pool report", () => {
  const counts = { waits: 2, steals: 1, swaps: 9, lost: 0, failed: 0, resizes: 3, onDom: 1 }

  it("is the counts, whole numbers, and nothing else", () => {
    expect(rendererPoolOf({ ...counts, extra: 5 })).toEqual(counts)
  })

  it.each([
    ["a fraction", { ...counts, waits: 1.5 }],
    ["NaN", { ...counts, waits: Number.NaN }],
    ["Infinity", { ...counts, swaps: Infinity }],
    ["a count past the safe integers", { ...counts, swaps: Number.MAX_SAFE_INTEGER + 2 }],
    ["a negative count", { ...counts, lost: -1 }],
    ["a count as text", { ...counts, lost: "1" }],
    ["a missing count", { waits: 1 }],
    ["an array", [1, 2, 3]],
    ["null", null],
    ["text", "waits"],
  ])("is dropped for %s", (_name, value) => {
    expect(rendererPoolOf(value)).toBeUndefined()
  })
})

describe("an update offer from the app", () => {
  it.each([
    { kind: "downloading", version: "1.2.3", percent: 40 },
    { kind: "available", version: "1.2.3-beta.4", allow: true },
    { kind: "available", version: "1.2.3" },
    { kind: "ready", version: "1.2.3" },
    { kind: "retrying", version: "1.2.3" },
  ])("is taken as $kind", (offer) => {
    expect(parseUpdateOffer(offer)).toEqual(offer)
  })

  it("keeps only what the contract allows", () => {
    expect(parseUpdateOffer({ kind: "ready", version: "1.2.3", percent: 9, extra: 1 })).toEqual({
      kind: "ready",
      version: "1.2.3",
    })
    expect(parseUpdateOffer({ kind: "available", version: "1.2.3", allow: "yes" })).toEqual({
      kind: "available",
      version: "1.2.3",
    })
  })

  it.each([
    ["a version that is no release's", { kind: "ready", version: "1.2" }],
    ["a version that runs on", { kind: "ready", version: `1.2.3-${"a".repeat(65)}` }],
    ["a percent past 100", { kind: "downloading", version: "1.2.3", percent: 101 }],
    ["a fractional percent", { kind: "downloading", version: "1.2.3", percent: 4.5 }],
    ["an unknown kind", { kind: "installed", version: "1.2.3" }],
    ["nothing", null],
  ])("is nothing with %s", (_name, value) => {
    expect(parseUpdateOffer(value)).toBeUndefined()
  })
})

describe("a badge from the page", () => {
  it("is a count from 0 to 999, with no image or a small PNG", () => {
    expect(desktopBadgeOf({ count: 0, image: null })).toEqual({ count: 0, image: null })
    const image = "data:image/png;base64,iVBORw0KGgo="
    expect(desktopBadgeOf({ count: 999, image })).toEqual({ count: 999, image })
  })

  it.each([
    ["a negative count", { count: -1, image: null }],
    ["a count past 999", { count: 1000, image: null }],
    ["a fractional count", { count: 1.5, image: null }],
    ["an image that isn't a PNG", { count: 1, image: "data:image/svg+xml;base64,PHN2Zz4=" }],
    ["an image too large", { count: 1, image: `data:image/png;base64,${"A".repeat(16_384)}` }],
    ["no image at all", { count: 1 }],
  ])("is nothing with %s", (_name, value) => {
    expect(desktopBadgeOf(value)).toBeUndefined()
  })
})

describe("what is new from an older host", () => {
  const item = (n: number) => ({ title: `Title ${n}`, line: `Line ${n}.` })

  it("ignores a heads-up field, and has nothing to show with only heads-ups", () => {
    expect(parseWhatsNew({ version: "1.5.0", highlights: [item(1)], headsUp: [item(2)] })).toEqual({
      version: "1.5.0",
      highlights: [item(1)],
    })
    expect(parseWhatsNew({ version: "1.5.0", highlights: [], headsUp: [item(1)] })).toBeUndefined()
  })
})

describe("a place in a project handed to its window", () => {
  it("is the project, with the terminal and the row when it names them", () => {
    expect(parseProjectWindowTarget({ projectId: "p" })).toEqual({ projectId: "p" })
    expect(parseProjectWindowTarget({ projectId: "p", terminalId: "t", rowId: "r" })).toEqual({
      projectId: "p",
      terminalId: "t",
      rowId: "r",
    })
  })

  it.each([
    ["nothing", undefined],
    ["no project", { terminalId: "t" }],
    ["an empty project", { projectId: "" }],
    ["a project with a control character", { projectId: "p\nq" }],
    ["a terminal that is not text", { projectId: "p", terminalId: 4 }],
    ["a row that is too long", { projectId: "p", rowId: "r".repeat(201) }],
  ])("is nothing for %s", (_name, value) => {
    expect(parseProjectWindowTarget(value)).toBeUndefined()
  })
})

describe("a place an agent handed to a window", () => {
  it("is marked quiet, which only a true mark keeps", () => {
    expect(parseProjectWindowTarget({ projectId: "p", quiet: true })).toEqual({
      projectId: "p",
      quiet: true,
    })
    expect(parseProjectWindowTarget({ projectId: "p", quiet: "yes" })).toEqual({ projectId: "p" })
  })
})

describe("what a window tells the app of its project", () => {
  it("is the project, or none, and the projects its page knows", () => {
    expect(parseProjectWindowShown({ projectId: "p", known: ["p", "q"] })).toEqual({
      projectId: "p",
      known: ["p", "q"],
    })
    expect(parseProjectWindowShown({ projectId: null })).toEqual({ projectId: null, known: [] })
  })

  it.each([
    ["nothing", undefined],
    ["a project that is not an id", { projectId: "", known: [] }],
    ["a list that is not one", { projectId: "p", known: "p" }],
    ["an id that is not text", { projectId: "p", known: [3] }],
    ["more projects than a page may name", { projectId: "p", known: Array(257).fill("p") }],
  ])("is nothing for %s", (_name, value) => {
    expect(parseProjectWindowShown(value)).toBeUndefined()
  })
})

describe("what the app says of its other windows", () => {
  it("is the projects they show and whether this window has the voice", () => {
    expect(parseProjectWindowsState({ elsewhere: ["a", "b"], voice: false })).toEqual({
      elsewhere: ["a", "b"],
      voice: false,
    })
  })

  it.each([
    ["no voice", { elsewhere: [] }],
    ["a list that is not one", { elsewhere: "a", voice: true }],
    ["an id that is not text", { elsewhere: [3], voice: true }],
  ])("is nothing for %s", (_name, value) => {
    expect(parseProjectWindowsState(value)).toBeUndefined()
  })
})

describe("a window's key", () => {
  it("is a UUID, and nothing else", () => {
    const key = "0b0f6a5e-1c3d-4e8f-9a7b-2d4c6e8f0a1b"
    expect(windowKeyOf(key)).toBe(key)
    expect(windowKeyOf("main")).toBeUndefined()
    expect(windowKeyOf(`${key}/..`)).toBeUndefined()
    expect(windowKeyOf(3)).toBeUndefined()
  })
})

describe("a keep-awake wish", () => {
  it("is the switch, whether it holds whatever agents do, and when it ends", () => {
    expect(
      parseKeepAwakeWish({ on: true, always: true, until: 1_700_000_000_000, extra: 1 }),
    ).toEqual({ on: true, always: true, until: 1_700_000_000_000 })
    expect(parseKeepAwakeWish({ on: false, always: false, until: null })).toEqual({
      on: false,
      always: false,
      until: null,
    })
  })

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["a boolean", true],
    ["no fields", {}],
    ["a switch that isn't a boolean", { on: 1, always: false, until: null }],
    ["a hold that isn't a boolean", { on: true, always: "yes", until: null }],
    ["no end given", { on: true, always: true }],
    ["an end as text", { on: true, always: true, until: "1" }],
    ["a negative end", { on: true, always: true, until: -1 }],
    ["a fractional end", { on: true, always: true, until: 1.5 }],
    ["an end past the safe integers", { on: true, always: true, until: 2 ** 53 }],
    ["an end that isn't a number", { on: true, always: true, until: Number.NaN }],
  ])("is dropped for %s", (_name, value) => {
    expect(parseKeepAwakeWish(value)).toBeUndefined()
  })
})
