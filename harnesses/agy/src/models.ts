import { efforts, type Effort, type Model } from "@novadeck/harness-core/harness"

// A model id ends in the one effort it runs at (`gemini-3.8-flash-high`), or in none, and
// then takes no `--effort` at all: Antigravity refuses any other.
const effortOf = (id: string): readonly Effort[] => {
  const suffix = id.slice(id.lastIndexOf("-") + 1)
  return efforts.filter((effort) => effort === suffix)
}

// The ids Antigravity offers (1.6.3, 2026-12-23): `agy models` lists those the account may use,
// which differ by account and plan (Gemini 4 Hydrogen alone on the one checked, 1.5.23), so beside
// them are others its client names: Gemini Helium, Gemini 3.8 Flash, Claude Opus 5.5 and
// Sonnet 5.5. Claude 4.6
// and gpt-oss, which 1.5.17 listed, left its client. The list is kept by hand, and only hints:
// Novadeck doesn't run `agy models` to ask, as it starts Antigravity's language server, which,
// signed in, starts every plugin's MCP server; an id it doesn't list starts all the same.
const ids = [
  "gemini-4-hydrogen-high",
  "gemini-4-hydrogen-xhigh",
  "gemini-4-hydrogen-medium",
  "gemini-4-hydrogen-low",
  "gemini-helium-xhigh",
  "gemini-helium-high",
  "gemini-helium-medium",
  "gemini-helium-low",
  "gemini-3.8-flash-high",
  "gemini-3.8-flash-medium",
  "gemini-3.8-flash-low",
  "claude-opus-5-5-max",
  "claude-opus-5-5-high",
  "claude-opus-5-5-medium",
  "claude-opus-5-5-low",
  "claude-sonnet-5-5-max",
  "claude-sonnet-5-5-high",
  "claude-sonnet-5-5-medium",
  "claude-sonnet-5-5-low",
]

/** The models Antigravity starts with, each taking only the effort its id ends with. */
export const models: readonly Model[] = ids.map((id) => ({ id, efforts: effortOf(id) }))

/** The effort a model it doesn't list takes: the one its id ends with, as for those it does. */
export const unlistedEfforts = (_install: unknown, model: string) =>
  Promise.resolve(effortOf(model))
