import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { isFields, parseFields } from "@novadeck/harness-core/fields"
import { efforts, type Model } from "@novadeck/harness-core/harness"

/**
 * The models Codex lists in its `models_cache.json` (those with `visibility: "list"`), each
 * with the reasoning levels it supports that Novadeck names; none for text it can't read.
 */
export const parseModels = (text: string): readonly Model[] => {
  const cache = parseFields(text)
  if (!cache || !Array.isArray(cache.models)) return []
  const models: Model[] = []
  for (const entry of cache.models as unknown[]) {
    if (!isFields(entry) || entry.visibility !== "list") continue
    const { slug, supported_reasoning_levels: levels } = entry
    if (typeof slug !== "string" || !/^[\w.:-]+$/.test(slug)) continue
    const supported = new Set(
      (Array.isArray(levels) ? (levels as unknown[]) : []).map((level) =>
        isFields(level) ? level.effort : undefined,
      ),
    )
    models.push({ id: slug, efforts: efforts.filter((effort) => supported.has(effort)) })
  }
  return models
}

/**
 * The efforts a model its cache doesn't list takes, such as one it hides: any, as
 * `model_reasoning_effort` goes with every model, which then judges it.
 */
export const unlistedEfforts = () => Promise.resolve(efforts)

/** The models in the cache Codex keeps in `home`; none where it is missing or unreadable. */
export const readModels = async (home: string): Promise<readonly Model[]> =>
  parseModels(await readFile(join(home, "models_cache.json"), "utf8").catch(() => ""))
