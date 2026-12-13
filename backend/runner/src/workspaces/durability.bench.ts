// Run with: pnpm --filter @novadeck/runner exec tsx --conditions=development src/workspaces/durability.bench.ts
// Use a scratch HOME/XDG. The temporary databases must live on a real disk, not tmpfs.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"

import { PoolJournal } from "../tunnel/journal.js"
import { WorkspaceStore } from "./store.js"

const mode = process.argv[2] ?? "both"
if (!["both", "normal", "full"].includes(mode)) throw new Error("Expected both, normal, or full")
const count = 500
const trials = 5
const folder = mkdtempSync(join(tmpdir(), "novadeck-durability-bench-"))
try {
  const results: Record<string, number[]> = {}
  for (const sync of mode === "both" ? ["normal", "full"] : [mode]) {
    const samples: number[] = []
    for (let trial = 0; trial < trials; trial += 1) {
      const store = new WorkspaceStore(join(folder, `${sync}-${trial}.sqlite`))
      try {
        const sql = store.queries
        const journal = new PoolJournal(sql)
        void sql.run`PRAGMA wal_autocheckpoint = 0`
        const payload = JSON.stringify({
          phase: "prepared",
          pending: ["peer"],
          vote: "x".repeat(1024),
        })
        const write = (value: string) => {
          void sql.run`INSERT INTO settings (key, value) VALUES ('pool-bench', ${value})
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        }
        for (let i = 0; i < count; i += 1) {
          const value = `${i}:${payload}`
          const start = performance.now()
          if (sync === "full") journal.atomic(() => write(value))
          else {
            void sql.run`SAVEPOINT pool_bench`
            write(value)
            void sql.run`RELEASE pool_bench`
          }
          samples.push(performance.now() - start)
        }
      } finally {
        store.close()
      }
    }
    samples.sort((a, b) => a - b)
    results[sync] = samples
    console.log(
      JSON.stringify({
        sync,
        trials,
        commits: samples.length,
        payloadBytes: 1024,
        medianMs: samples[Math.floor(samples.length / 2)],
        p95Ms: samples[Math.floor(samples.length * 0.95)],
        totalMs: samples.reduce((a, b) => a + b, 0),
      }),
    )
  }
  if (results.normal && results.full)
    console.log(
      JSON.stringify({
        medianRatio:
          results.full[Math.floor(results.full.length / 2)]! /
          results.normal[Math.floor(results.normal.length / 2)]!,
      }),
    )
} finally {
  rmSync(folder, { recursive: true, force: true })
}
