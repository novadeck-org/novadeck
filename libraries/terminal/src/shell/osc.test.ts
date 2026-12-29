import { describe, expect, it } from "vitest"

import { launchOf, markedCode, markOf, osc7Directory, osc9Directory, withoutMarks } from "./osc.js"

const posix = process.platform !== "win32"

describe.skipIf(!posix)("OSC 7 directory reports", () => {
  it("decodes a percent-encoded path on this machine", () => {
    expect(osc7Directory("file://box/home/ada/My%20Dir/%C5%BC", "box")).toBe("/home/ada/My Dir/ż")
  })

  it("accepts no host, localhost, and the short or full name of this machine", () => {
    expect(osc7Directory("file:///tmp", "box")).toBe("/tmp")
    expect(osc7Directory("file://localhost/tmp", "box")).toBe("/tmp")
    expect(osc7Directory("file://box.lan/tmp", "box")).toBe("/tmp")
    expect(osc7Directory("file://BOX/tmp", "box.example.com")).toBe("/tmp")
  })

  it("ignores another machine, other schemes, and malformed reports", () => {
    expect(osc7Directory("file://server/srv", "box")).toBeUndefined()
    expect(osc7Directory("http://box/tmp", "box")).toBeUndefined()
    expect(osc7Directory("not a url", "box")).toBeUndefined()
    expect(osc7Directory("file://box/bad%E0%A4%A", "box")).toBeUndefined()
  })
})

describe("OSC 9;9 directory reports", () => {
  const path = posix ? "/home/ada/My Dir" : "C:\\Users\\Ada\\My Dir"

  it("reads the path as sent, with or without quotes", () => {
    expect(osc9Directory(`9;${path}`)).toBe(path)
    expect(osc9Directory(`9;"${path}"`)).toBe(path)
  })

  it("leaves other OSC 9 messages, and relative paths, alone", () => {
    expect(osc9Directory("Build finished")).toBeUndefined()
    expect(osc9Directory("4;1;50")).toBeUndefined()
    expect(osc9Directory("9;relative\\path")).toBeUndefined()
  })
})

describe("marks of the terminal showing a session", () => {
  it("are read by their code, and another program's OSC 777 isn't", () => {
    expect(markOf("AbC-_123")).toBe("\u001b]777;novadeck;AbC-_123\u0007")
    expect(markedCode("novadeck;AbC-_123")).toBe("AbC-_123")
    expect(markedCode("notify;Build;done")).toBeUndefined()
    expect(markedCode("novadeck;short")).toBeUndefined()
    expect(markedCode("novadeck;AbC-_123;more")).toBeUndefined()
  })

  it("are taken out of what is drawn again, and nothing else is", () => {
    const other = "\u001b]777;notify;Build;done\u0007"
    expect(withoutMarks(`one${markOf("AbC-_123")}two${other}`)).toBe(`onetwo${other}`)
    expect(withoutMarks("\u001b]777;novadeck;AbC-_123\u001b\\end")).toBe("end")
  })
})

describe("launch reports", () => {
  it("reads the terminal and the program it starts", () => {
    expect(launchOf("launch;00000000-0000-4000-8000-000000000001;claude")).toEqual({
      terminal: "00000000-0000-4000-8000-000000000001",
      program: "claude",
    })
  })

  it("ignores other messages, missing or extra fields, and names no program has", () => {
    expect(launchOf("start;t1;claude")).toBeUndefined()
    expect(launchOf("launch;t1")).toBeUndefined()
    expect(launchOf("launch;;claude")).toBeUndefined()
    expect(launchOf("launch;t1;claude;more")).toBeUndefined()
    expect(launchOf("launch;t1;Claude")).toBeUndefined()
    expect(launchOf("launch;t 1;claude")).toBeUndefined()
    expect(launchOf(`launch;${"t".repeat(65)};claude`)).toBeUndefined()
  })
})
