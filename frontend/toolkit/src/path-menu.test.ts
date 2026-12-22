import { fileManagerLabel, pathMenu } from "./path-menu"
import { describe, expect, it } from "./test"

describe("File and folder menus", () => {
  it("names the file manager on each desktop", () => {
    expect(fileManagerLabel("Win32")).toBe("Open in Explorer")
    expect(fileManagerLabel("MacIntel")).toBe("Open in Finder")
    expect(fileManagerLabel("Linux x86_64")).toBe("Open in file manager")
  })

  it("only offers to copy a path that the desktop cannot open", () => {
    expect(pathMenu("/remote/tiles", "folder", undefined).map(({ label }) => label)).toEqual([
      "Copy path",
    ])
  })
})
