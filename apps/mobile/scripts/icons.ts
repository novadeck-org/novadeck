// The app's icon, worked out from the desktop app's (apps/desktop/resources/icon.svg): the same
// Nova mark, copied as it is drawn there, on the same tile colour. Two things change: the tile's
// shape, to what each phone's launcher masks, and the mark's size on it (`larger`). Nothing here
// draws: `render-icons.mjs` does, and a test holds the committed files to what this gives.

/** The mark as the desktop icon draws it, in the mark's own units. */
export type Mark = {
  /** The side of the square the mark is drawn in, and so twice its centre. */
  readonly box: number
  /** Each chevron, as a polyline's points. */
  readonly strokes: readonly string[]
  readonly stroke: string
  readonly strokeWidth: number
  readonly block: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
  readonly blockFill: string
  /** The tile's colour. */
  readonly tile: string
  /** The mark's box over the tile's side: how big the mark sits on the desktop's tile. */
  readonly share: number
}

/**
 * How much larger the mark sits on a phone's tile than on the desktop's. A launcher shows an
 * icon small, among icons that fill their tiles, and the desktop's size looks slight there.
 */
export const larger = 1.15

/** The mark's box over a phone tile's side: the desktop's share, made larger. */
export const phoneShare = (mark: Mark): number => mark.share * larger

const need = (found: RegExpExecArray | null, what: string): RegExpExecArray => {
  if (!found) throw new Error(`The desktop icon has no ${what}`)
  return found
}

/** Reads the mark out of the desktop icon's large drawing (its `.big` group). */
export const markOf = (svg: string): Mark => {
  const from = svg.indexOf('<g class="big">')
  if (from === -1) throw new Error("The desktop icon has no large drawing")
  const big = svg.slice(from)
  const tile = need(
    /<rect x="[\d.]+" y="[\d.]+" width="([\d.]+)" height="[\d.]+" rx="[\d.]+" fill="(#[0-9a-f]{6})"/.exec(
      big,
    ),
    "tile",
  )
  const placed = need(
    /<g transform="translate\(512 512\) scale\(([\d.]+)\) translate\(-([\d.]+) -[\d.]+\)">/.exec(
      big,
    ),
    "placed mark",
  )
  const drawn = big.slice(placed.index, big.indexOf("</g>", big.indexOf("</g>", placed.index) + 1))
  const strokes = need(
    /<g fill="none" stroke="(#[0-9a-f]{6})" stroke-width="([\d.]+)">/.exec(drawn),
    "strokes",
  )
  const block = need(
    /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" fill="(#[0-9a-f]{6})"\/>/.exec(
      drawn,
    ),
    "block",
  )
  const box = Number(placed[2]) * 2
  return {
    box,
    strokes: [...drawn.matchAll(/<polyline points="([^"]+)"\/>/g)].map(
      ([, points]) => points ?? "",
    ),
    stroke: strokes[1] ?? "",
    strokeWidth: Number(strokes[2]),
    block: {
      x: Number(block[1]),
      y: Number(block[2]),
      width: Number(block[3]),
      height: Number(block[4]),
    },
    blockFill: block[5] ?? "",
    tile: tile[2] ?? "",
    share: (box * Number(placed[1])) / Number(tile[1]),
  }
}

/** How far the mark reaches from its centre, in its own units: a chevron's mitred tip. */
export const reach = (mark: Mark): number => {
  const centre = mark.box / 2
  const tips = mark.strokes.flatMap((points) =>
    points.split(" ").map((point) => {
      const [x = 0, y = 0] = point.split(",").map(Number)
      return Math.hypot(x - centre, y - centre)
    }),
  )
  // A right-angled mitre runs half the stroke's width times the square root of two past its point.
  return Math.max(...tips) + (mark.strokeWidth / 2) * Math.SQRT2
}

// Android's adaptive icon: a 108 dp canvas, of which a launcher shows the middle 72 dp under its
// own mask, and never cuts into the middle 66 dp circle.
export const canvas = 108
export const shown = 72
export const safe = 66

/** Units of the mark to one dp of the adaptive icon: the phone's share of the shown tile. */
export const adaptiveScale = (mark: Mark): number => (phoneShare(mark) * shown) / mark.box

const number = (value: number): string => String(Number(value.toFixed(4)))

/**
 * The mark as an Android vector drawable on the adaptive icon's canvas. `mono` draws all of it
 * in one colour, for the launcher to tint (themed icons).
 */
export const vector = (mark: Mark, mono?: string): string => {
  const scale = number(adaptiveScale(mark))
  const centre = number(mark.box / 2)
  const { block } = mark
  const paths = [
    ...mark.strokes.map(
      (points) =>
        `                <path android:pathData="M${points.split(" ").join(" L")}" android:strokeColor="${mono ?? mark.stroke}" android:strokeWidth="${number(mark.strokeWidth)}" />`,
    ),
    `                <path android:pathData="M${number(block.x)},${number(block.y)}h${number(block.width)}v${number(block.height)}h-${number(block.width)}z" android:fillColor="${mono ?? mark.blockFill}" />`,
  ]
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Made by apps/mobile/scripts/render-icons.mjs from the desktop app's icon. Don't edit it here. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="${canvas}dp"
    android:height="${canvas}dp"
    android:viewportWidth="${canvas}"
    android:viewportHeight="${canvas}">
    <group android:translateX="${canvas / 2}" android:translateY="${canvas / 2}">
        <group android:scaleX="${scale}" android:scaleY="${scale}">
            <group android:translateX="-${centre}" android:translateY="-${centre}">
${paths.join("\n")}
            </group>
        </group>
    </group>
</vector>
`
}

/** The tile under the mark in a drawn picture: full-bleed, a disc, or none. */
export type Tile = "square" | "round" | "none"

/**
 * The mark as an SVG picture `size` px a side, on a tile `across` px wide (the whole picture
 * unless said), with the mark at the phone's share of that tile.
 */
export const picture = (
  mark: Mark,
  options: {
    readonly size: number
    readonly tile: Tile
    readonly across?: number
    readonly mono?: string
  },
): string => {
  const { size, tile, mono } = options
  const scale = (phoneShare(mark) * (options.across ?? size)) / mark.box
  const centre = mark.box / 2
  const { block } = mark
  const under =
    tile === "square"
      ? `<rect width="${size}" height="${size}" fill="${mark.tile}"/>`
      : tile === "round"
        ? `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="${mark.tile}"/>`
        : ""
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">${under}<g transform="translate(${size / 2} ${size / 2}) scale(${number(scale)}) translate(-${centre} -${centre})"><g fill="none" stroke="${mono ?? mark.stroke}" stroke-width="${mark.strokeWidth}">${mark.strokes
    .map((points) => `<polyline points="${points}"/>`)
    .join(
      "",
    )}</g><rect x="${block.x}" y="${block.y}" width="${block.width}" height="${block.height}" fill="${mono ?? mark.blockFill}"/></g></svg>`
}

/** Android's launcher icon sizes for a phone without adaptive icons: 48 dp at each density. */
export const densities = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 } as const

/** The adaptive icon: the tile's colour, the mark, and the mark again for a themed icon. */
export const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<!-- Made by apps/mobile/scripts/render-icons.mjs. Don't edit it here. -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
`

export const background = (mark: Mark): string => `<?xml version="1.0" encoding="utf-8"?>
<!-- Made by apps/mobile/scripts/render-icons.mjs: the desktop icon's tile. Don't edit it here. -->
<resources>
    <color name="ic_launcher_background">${mark.tile}</color>
</resources>
`

/** Every text file of the Android icon, by its path under `android/app/src/main/res`. */
export const androidFiles = (mark: Mark): Record<string, string> => ({
  "mipmap-anydpi-v26/ic_launcher.xml": adaptive,
  "mipmap-anydpi-v26/ic_launcher_round.xml": adaptive,
  "drawable/ic_launcher_foreground.xml": vector(mark),
  "drawable/ic_launcher_monochrome.xml": vector(mark, "#ffffff"),
  "values/ic_launcher_background.xml": background(mark),
})
