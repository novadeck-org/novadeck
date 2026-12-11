// Turns out/results.jsonl into a table: one line per finding, with the variant it ran in.
// Usage: node scripts/summary.mjs out/results.jsonl

import { existsSync, readFileSync } from "node:fs"

const file = process.argv[2]
if (!file || !existsSync(file)) {
  console.log("No results were recorded.")
  process.exit(0)
}
const rows = readFileSync(file, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line))

console.log("| Finding | Result | Build | iOS |")
console.log("| --- | --- | --- | --- |")
for (const row of rows) {
  console.log(`| ${row.item} | ${row.status} | ${row.variant} | ${row.os} |`)
}
console.log("")
console.log(
  `${rows.length} findings: ${["pass", "fail", "info", "n/a"].map((s) => `${rows.filter((r) => r.status === s).length} ${s}`).join(", ")}.`,
)
