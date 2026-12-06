import type { PreferenceChange } from "@novadeck/protocol"

import { DomainError } from "../errors.js"
import { PreferenceFeed } from "./settings-feed.js"
import type { Settings } from "./settings.js"

/**
 * The person's preferences (`preferences.*`): kept in the runner's settings as the UI wrote
 * them, and told to every client as they change.
 */
export class Preferences {
  private readonly feed: PreferenceFeed
  private readonly changes = new Set<(key: string) => void>()

  constructor(
    private readonly settings: Pick<Settings, "preferences" | "savePreference">,
    private readonly now: () => number = Date.now,
  ) {
    this.feed = new PreferenceFeed(() => this.get())
  }

  /** Every preference kept, a forgotten one as null, each with its stamp, and their revision. */
  get(): PreferenceChange {
    return { ...this.settings.preferences(), writer: null }
  }

  /**
   * Keeps `value` as `key`, or forgets it for null, as `writer` changed it at `at` (carried
   * from another runner where `carried`), and tells every client; resolves the new revision and
   * the key's stamp. A carried value older than the one held changes nothing. A new key past
   * `maxPreferences` is a CONFLICT.
   */
  set(input: {
    readonly key: string
    readonly value: string | null
    readonly writer: string
    readonly at?: number | undefined
    readonly carried?: boolean | undefined
  }): { readonly revision: number; readonly at: number } {
    const saved = this.settings.savePreference(input.key, input.value, {
      at: input.at,
      carried: input.carried,
      now: this.now(),
    })
    if (saved === undefined)
      throw new DomainError("CONFLICT", "The runner keeps no more preferences.")
    if (saved.changed) {
      this.feed.changed(input.key, input.value, saved.revision, input.writer, saved.at)
      for (const changed of this.changes) changed(input.key)
    }
    return { revision: saved.revision, at: saved.at }
  }

  /** Calls `changed` with each key whose value changed, until it is undone. */
  onChange(changed: (key: string) => void): () => void {
    this.changes.add(changed)
    return () => this.changes.delete(changed)
  }

  /** One client's stream: every preference, then each change, until `signal` aborts. */
  watch(signal: AbortSignal): AsyncGenerator<PreferenceChange> {
    return this.feed.watch(signal)
  }
}

/** The person's preferences kept in `settings`. */
export const keptPreferences = (
  settings: Pick<Settings, "preferences" | "savePreference">,
): Preferences => new Preferences(settings)
