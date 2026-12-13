import { efforts, type Model } from "@novadeck/harness-core/harness"

// Claude Code's aliases, which it resolves to the latest model of each family, then the full
// names of the latest models (2.1.346, 2026-12-12). `--model` takes any other full name too.
const ids = [
  "opus",
  "sonnet",
  "haiku",
  "fable",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-fable-5-2",
]

/** The models Claude Code starts with, each taking every effort (`--effort`). */
export const models: readonly Model[] = ids.map((id) => ({ id, efforts }))

/** The efforts a model it doesn't list takes: `--effort` goes with any. */
export const unlistedEfforts = () => Promise.resolve(efforts)
