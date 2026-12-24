// Checks that every binary in a universal macOS app runs on both chips.
// Usage: node scripts/mac-architectures.ts <the .app bundle>
//
// A binary for Intel alone makes macOS 26.4 and later warn people on Apple silicon that
// Novadeck "includes a component that will not work with a future release of macOS", and one
// for Apple silicon alone can't run on an Intel Mac. The universal merge joins what differs
// between the x64 and arm64 copies of the app, but takes a file that is the same in both as
// it is when `x64ArchFiles` in electron-builder.yml names it. This reads the binaries' own
// headers, so it needs neither macOS nor lipo.
import { closeSync, openSync, readdirSync, readSync } from "node:fs"
import { join, relative } from "node:path"

/** What a universal app's binaries each carry. */
export const universal = ["arm64", "x86_64"] as const

const cpus = new Map([
  [0x00000007, "i386"],
  [0x01000007, "x86_64"],
  [0x0000000c, "arm"],
  [0x0100000c, "arm64"],
  [0x0200000c, "arm64_32"],
  [0x00000012, "ppc"],
  [0x01000012, "ppc64"],
])
const cpu = (type: number) => cpus.get(type) ?? `cpu ${type}`

// A universal file starts with a count of its architectures, and a Java class file with the
// same four bytes followed by its version, which is 45 or more. No universal file holds that many.
const mostArchitectures = 44

/**
 * The architectures a Mach-O file's header says it holds, or undefined for any other file.
 * `head` is the file's start: 4 KB is more than any header here takes.
 */
export const architectures = (head: Uint8Array): string[] | undefined => {
  if (head.length < 8) return undefined
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const magic = view.getUint32(0)
  // One architecture: the header is in that architecture's byte order.
  if (magic === 0xfeedface || magic === 0xfeedfacf) return [cpu(view.getUint32(4))]
  if (magic === 0xcefaedfe || magic === 0xcffaedfe) return [cpu(view.getUint32(4, true))]
  // Several: a list of them, each entry 20 bytes, or 32 with 64-bit offsets.
  if (magic !== 0xcafebabe && magic !== 0xcafebabf) return undefined
  const count = view.getUint32(4)
  const entry = magic === 0xcafebabe ? 20 : 32
  if (count === 0 || count > mostArchitectures || head.length < 8 + count * entry) return undefined
  return Array.from({ length: count }, (_, index) => cpu(view.getUint32(8 + index * entry)))
}

const head = (path: string): Uint8Array => {
  const buffer = new Uint8Array(4096)
  const file = openSync(path, "r")
  try {
    return buffer.subarray(0, readSync(file, buffer, 0, buffer.length, 0))
  } finally {
    closeSync(file)
  }
}

// Links are left out, to files and to folders (which a recursive readdir would walk into): a
// framework's point at files that are read where they are.
const files = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return files(path)
    return entry.isFile() ? [path] : []
  })

/** Each binary under `bundle`, by its path in the bundle, with the architectures it holds. */
export const binaries = (bundle: string): { path: string; holds: string[] }[] =>
  files(bundle)
    .toSorted()
    .flatMap((path) => {
      const holds = architectures(head(path))
      return holds ? [{ path: relative(bundle, path), holds }] : []
    })

/** The binaries under `bundle` that lack one of `wanted`. */
export const partial = (
  bundle: string,
  wanted: readonly string[] = universal,
): { path: string; holds: string[] }[] =>
  binaries(bundle).filter(
    ({ holds }) => !wanted.every((architecture) => holds.includes(architecture)),
  )

// Not `process.argv[1]` against this file's path: the two differ through a linked folder,
// and the check would then pass without running.
if (import.meta.main) {
  const bundle = process.argv[2]
  if (!bundle) {
    console.error("Usage: node scripts/mac-architectures.ts <the .app bundle>")
    process.exit(2)
  }
  const found = binaries(bundle)
  // An app holds its own executable at least: none read means the wrong folder, not a pass.
  if (found.length === 0) {
    console.error(`::error::No binary was found in ${bundle}.`)
    process.exit(1)
  }
  const lacking = partial(bundle)
  for (const { path, holds } of lacking) {
    console.error(
      `::error::${path} holds ${holds.join(", ")} alone, not ${universal.join(" and ")}.`,
    )
  }
  if (lacking.length > 0) process.exit(1)
  console.log(`Each of the ${found.length} binaries in ${bundle} holds ${universal.join(" and ")}.`)
}
