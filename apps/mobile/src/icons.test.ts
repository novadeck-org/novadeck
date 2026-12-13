import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import {
  adaptiveScale,
  androidFiles,
  canvas,
  densities,
  larger,
  markOf,
  phoneShare,
  picture,
  reach,
  safe,
  shown,
  vector,
} from "../scripts/icons"

// The app's icon is the desktop app's, redrawn for a phone's launcher by
// scripts/render-icons.mjs. These hold the files in the repository to the desktop icon as it is
// now and to the size the script gives the mark, so a change to either fails here until the
// script has been run again.

const root = join(import.meta.dirname, "../../..")
const desktop = readFileSync(join(root, "apps/desktop/resources/icon.svg"), "utf8")
const res = join(import.meta.dirname, "../android/app/src/main/res")
const mark = markOf(desktop)

/** A PNG's width and height, from its header. */
const sizeOf = (file: string): [number, number] => {
  const png = readFileSync(file)
  expect(png.subarray(1, 4).toString("latin1")).toBe("PNG")
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}

describe("the mark", () => {
  it("is read from the desktop icon as it is drawn there", () => {
    expect(mark).toEqual({
      box: 64,
      strokes: ["46,22 56,32 46,42", "18,22 8,32 18,42", "22,18 32,8 42,18", "22,46 32,56 42,46"],
      stroke: "#e8e9ed",
      strokeWidth: 7,
      block: { x: 28, y: 23, width: 8, height: 18 },
      blockFill: "#00e5d6",
      tile: "#1d1f23",
      share: (64 * 8.2) / 824,
    })
  })

  it("is copied whole into every drawing: each stroke, the block, their colours and widths", () => {
    const drawings = [vector(mark), picture(mark, { size: 192, tile: "square" })]
    for (const drawing of drawings) {
      for (const points of mark.strokes) expect(drawing.replaceAll(" L", " ")).toContain(points)
      expect(drawing).toContain(mark.stroke)
      expect(drawing).toContain(mark.blockFill)
      expect(drawing).toMatch(/stroke-?[wW]idth="7"/)
    }
    // Nothing of the desktop's tile comes along: no corner, shadow or edge.
    for (const drawing of drawings) expect(drawing).not.toMatch(/filter|rx=|stroke-opacity/)
  })

  it("fails loudly when the desktop icon is drawn another way", () => {
    expect(() => markOf(desktop.replace('<g class="big">', '<g class="large">'))).toThrow(
      "The desktop icon has no large drawing",
    )
    expect(() => markOf(desktop.replace(/<rect x="28"[^>]*>/, ""))).toThrow(
      "The desktop icon has no block",
    )
  })
})

describe("Android's adaptive icon", () => {
  it("keeps the mark inside the circle no launcher cuts into", () => {
    const across = reach(mark) * 2 * adaptiveScale(mark)
    expect(across).toBeLessThan(safe)
    expect(canvas).toBe(108)
  })

  it("draws the mark larger on the shown tile than the desktop does on its own, by 15%", () => {
    expect(larger).toBe(1.15)
    expect((mark.box * adaptiveScale(mark)) / shown).toBeCloseTo(phoneShare(mark))
    // The file itself, against the desktop's numbers: its mark is drawn at 8.2 px a unit on a
    // tile 824 px wide, and the shown tile here is 72 dp.
    const drawn = /android:scaleX="([\d.]+)"/.exec(
      readFileSync(join(res, "drawable/ic_launcher_foreground.xml"), "utf8"),
    )
    expect(Number(drawn?.[1])).toBeCloseTo(((8.2 * 72) / 824) * 1.15, 3)
  })

  it("has the files the script writes, as it would write them now", () => {
    for (const [name, text] of Object.entries(androidFiles(mark)))
      expect(readFileSync(join(res, name), "utf8"), name).toBe(text)
  })

  // Compared byte for byte, so a Windows checkout mustn't give them its own line endings.
  it("keeps those files' line endings the same on every system", () => {
    const rules = readFileSync(join(import.meta.dirname, "../../../.gitattributes"), "utf8")
    const kept = [
      ...rules.matchAll(/^apps\/mobile\/android\/app\/src\/main\/res\/(\S+) text eol=lf$/gm),
    ].map(
      ([, pattern]) =>
        new RegExp(`^${(pattern ?? "").replaceAll(".", "\\.").replaceAll("*", "[^/]*")}$`),
    )
    for (const name of Object.keys(androidFiles(mark)))
      expect(
        kept.some((pattern) => pattern.test(name)),
        name,
      ).toBe(true)
  })

  it("has a flat tile, the mark, and the mark in one colour for a themed icon", () => {
    const files = androidFiles(mark)
    expect(files["values/ic_launcher_background.xml"]).toContain(">#1d1f23<")
    const adaptive = files["mipmap-anydpi-v26/ic_launcher.xml"]
    expect(adaptive).toContain('<background android:drawable="@color/ic_launcher_background" />')
    expect(adaptive).toContain('<foreground android:drawable="@drawable/ic_launcher_foreground" />')
    expect(adaptive).toContain('<monochrome android:drawable="@drawable/ic_launcher_monochrome" />')
    const mono = files["drawable/ic_launcher_monochrome.xml"] ?? ""
    expect(new Set(mono.match(/#[0-9a-f]{6}/g))).toEqual(new Set(["#ffffff"]))
  })

  it("has a square and a round picture at every density, and none of the template's left", () => {
    for (const [density, size] of Object.entries(densities)) {
      const folder = join(res, `mipmap-${density}`)
      expect(sizeOf(join(folder, "ic_launcher.png"))).toEqual([size, size])
      expect(sizeOf(join(folder, "ic_launcher_round.png"))).toEqual([size, size])
      expect(existsSync(join(folder, "ic_launcher_foreground.png"))).toBe(false)
    }
  })

  it("starts the app on the same mark and tile", () => {
    const styles = readFileSync(join(res, "values/styles.xml"), "utf8")
    expect(styles).toContain(
      '<item name="windowSplashScreenBackground">@color/ic_launcher_background</item>',
    )
    expect(styles).toContain(
      '<item name="windowSplashScreenAnimatedIcon">@drawable/ic_launcher_foreground</item>',
    )
  })
})
