// Renders the phone app's icons from the desktop app's (apps/desktop/resources/icon.svg), as
// apps/desktop/scripts/render-icons.mjs renders the desktop's own:
//
// - Android (android/app/src/main/res): the adaptive icon's layers as vector drawables, its
//   tile colour, and a square and a round PNG at each density.
// - iOS (ios/App/App/Assets.xcassets/AppIcon.appiconset, once the project is there): one
//   1024 px full-bleed square, which iOS masks itself.
//
// Run from the repository's root with `node apps/mobile/scripts/render-icons.mjs` after the
// desktop icon changes, or the mark's size here (`larger` in icons.ts). `--preview <folder>`
// also writes pictures of the icon as a launcher shows it, to look at; they aren't part of the
// app.
/* eslint-disable no-await-in-loop -- One page renders each picture in turn. */
import { existsSync } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { chromium } from "playwright"

import { androidFiles, canvas, densities, markOf, picture, shown } from "./icons.ts"

const here = dirname(fileURLToPath(import.meta.url))
const mark = markOf(await readFile(join(here, "../../desktop/resources/icon.svg"), "utf8"))
const res = join(here, "../android/app/src/main/res")
const ios = join(here, "../ios/App/App/Assets.xcassets/AppIcon.appiconset")
const previewAt = process.argv.indexOf("--preview")
const preview = previewAt === -1 ? undefined : process.argv[previewAt + 1]

const write = async (file, content) => {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
}

for (const [name, text] of Object.entries(androidFiles(mark))) await write(join(res, name), text)
// The template's raster foreground, which the vector one replaces.
for (const density of Object.keys(densities))
  await rm(join(res, `mipmap-${density}/ic_launcher_foreground.png`), { force: true })
await rm(join(res, "drawable-v24/ic_launcher_foreground.xml"), { force: true })
await rm(join(res, "drawable/ic_launcher_background.xml"), { force: true })

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  const draw = async (file, svg, size) => {
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(
      `<html><body style="margin:0;background:transparent">${svg}</body></html>`,
    )
    await mkdir(dirname(file), { recursive: true })
    await page.locator("svg").first().screenshot({ path: file, omitBackground: true })
  }

  for (const [density, size] of Object.entries(densities)) {
    await draw(
      join(res, `mipmap-${density}/ic_launcher.png`),
      picture(mark, { size, tile: "square" }),
      size,
    )
    await draw(
      join(res, `mipmap-${density}/ic_launcher_round.png`),
      picture(mark, { size, tile: "round" }),
      size,
    )
  }

  if (existsSync(join(here, "../ios")))
    await draw(join(ios, "AppIcon-1024.png"), picture(mark, { size: 1024, tile: "square" }), 1024)
  else console.log("No ios/ project yet: its icon is drawn once there is one.")

  if (preview) {
    // The adaptive icon as launchers cut it: the canvas's middle 72 dp, under each mask.
    const side = 432
    const whole = (side * canvas) / shown
    const layers = (mono) =>
      picture(mark, {
        size: whole,
        tile: mono ? "none" : "square",
        across: side,
        ...(mono ? { mono } : {}),
      })
        .replace(/^<svg[^>]*>/, "")
        .replace(/<\/svg>$/, "")
    const masked = (clip, mono, under = "") =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${side}" height="${side}"><defs><clipPath id="mask">${clip}</clipPath></defs><g clip-path="url(#mask)">${under}<g transform="translate(${(side - whole) / 2} ${(side - whole) / 2})">${layers(mono)}</g></g></svg>`
    const circle = `<circle cx="${side / 2}" cy="${side / 2}" r="${side / 2}"/>`
    const squircle = `<rect width="${side}" height="${side}" rx="${side * 0.28}"/>`
    const wash = `<rect width="${side}" height="${side}" fill="#d7e3f8"/>`
    await draw(join(preview, "android-adaptive-circle.png"), masked(circle), side)
    await draw(join(preview, "android-adaptive-squircle.png"), masked(squircle), side)
    await draw(join(preview, "android-themed.png"), masked(circle, "#1b3a6b", wash), side)
    await draw(
      join(preview, "android-legacy-square.png"),
      picture(mark, { size: 192, tile: "square" }),
      192,
    )
    await draw(
      join(preview, "android-legacy-round.png"),
      picture(mark, { size: 192, tile: "round" }),
      192,
    )
    await draw(join(preview, "ios-1024.png"), picture(mark, { size: 1024, tile: "square" }), 1024)
    await draw(
      join(preview, "ios-masked.png"),
      masked(`<rect width="${side}" height="${side}" rx="${side * 0.2237}"/>`),
      side,
    )
    console.log(`Previews are in ${preview}`)
  }
} finally {
  await browser.close()
}
