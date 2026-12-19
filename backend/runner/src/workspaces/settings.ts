import { randomBytes, randomUUID } from "node:crypto"

import {
  agentMode,
  defaultAgentMode,
  defaultHibernateMinutes,
  defaultTerminalShell,
  maxForgottenPreferences,
  maxPreferences,
  maxStamp,
  personSettings,
  murmurCheck,
  runnerSettings,
  terminalShell,
  voiceCheck,
  voiceLanguage,
  voiceModel,
  winsTie,
  listenerSettings,
  type AgentMode,
  type MurmurCheck,
  type MurmurSettings,
  type PersonSetting,
  type PersonSettingsStamps,
  type RunnerSettings,
  type TerminalShell,
  type VoiceCheck,
  type VoiceSettings,
} from "@novadeck/protocol"
import { z } from "zod"

import type { Queries } from "./queries.js"

// Where the runner's own id is kept (`Settings.runnerId`), and the shape it has: the handshake's
// (`@novadeck/wire`), so a kept id the handshake would refuse to answer with is minted again.
const runnerIdKey = "identity.id"
const uuid = z.uuid()
// Where the id of the runner's own desktop app is kept (`Settings.appId`), and its shape: a
// device id's, as linked runners name it by (`link.device`).
const appIdKey = "identity.app"
const appIdShape = /^[A-Za-z0-9_-]{22}$/
// Where a desktop app's listener for other devices is kept (`Settings.listener`).
const listenerKey = "listener"
// Where the time a runner last ran is kept (`Settings.aliveAt`).
const aliveKey = "runner.aliveAt"
const keptListener = listenerSettings.extend({ on: z.boolean() })
type KeptListener = z.infer<typeof keptListener>

/** Settings to change; those left out, or undefined, stay as they are. */
export type VoiceSettingsChange = {
  readonly [K in Exclude<keyof VoiceSettings, "enabled">]?: VoiceSettings[K] | undefined
} & {
  /** `null` forgets the choice, as when it is turned on before an install. */
  readonly enabled?: boolean | null | undefined
}

/** Why an install found this computer can't run murmur, and the engine build it ran. */
export type MurmurVerdict = { readonly reason: string; readonly engine: string }

/** Murmur's settings to change; `enabled: null` forgets the choice, as when it is turned on before an install. */
export type MurmurSettingsChange = {
  readonly enabled?: boolean | null | undefined
}

export type RunnerSettingsChange = {
  readonly [K in keyof RunnerSettings]?: RunnerSettings[K] | undefined
}

// Inbox entries as saved, by id, or none where they can't be read.
const inboxEntryIdsOf = (text: string | undefined): string[] => {
  if (text === undefined) return []
  try {
    const order = runnerSettings.shape.inboxOrder.safeParse(JSON.parse(text))
    return order.success ? order.data : []
  } catch {
    return []
  }
}

// The Inbox's resolved rows the app kept, or none where they can't be read.
const inboxHistoryOf = (text: string | undefined): string[] => {
  if (text === undefined) return []
  try {
    const history = runnerSettings.shape.inboxHistory.safeParse(JSON.parse(text))
    return history.success ? history.data : []
  } catch {
    return []
  }
}

// How long idle agents wait before they are stopped: the default until chosen, or what can't be
// read. Stopping them can't be turned off: an off saved by an older build (`null`) is the default.
const hibernateOf = (text: string | undefined): number => {
  if (text === undefined) return defaultHibernateMinutes
  try {
    const minutes = runnerSettings.shape.hibernateAfterMinutes.safeParse(JSON.parse(text))
    return minutes.success ? (minutes.data ?? defaultHibernateMinutes) : defaultHibernateMinutes
  } catch {
    return defaultHibernateMinutes
  }
}

// How agents work with each other: Herd until the person picks another, or what can't be read
// (as a mode a newer build saved).
const agentModeOf = (text: string | undefined): AgentMode => {
  if (text === undefined) return defaultAgentMode
  try {
    return agentMode.catch(defaultAgentMode).parse(JSON.parse(text))
  } catch {
    return defaultAgentMode
  }
}

// The shell new terminals start in: the system's until the person picks another, or what can't be
// read (as a shell a newer build saved).
const terminalShellOf = (text: string | undefined): TerminalShell => {
  if (text === undefined) return defaultTerminalShell
  try {
    return terminalShell.catch(defaultTerminalShell).parse(JSON.parse(text))
  } catch {
    return defaultTerminalShell
  }
}

const isPersonSetting = (key: string): key is PersonSetting =>
  (personSettings as readonly string[]).includes(key)

/** What the person chose, kept in the store's settings table: the runner's, voice input's and murmur's. */
export class Settings {
  constructor(private readonly queries: Queries) {}

  /** The saved value of a setting; `undefined` when none is. */
  private setting(key: string): string | undefined {
    const row = this.queries.get`SELECT value FROM settings WHERE key = ${key}` as
      | { value: string }
      | undefined
    return row?.value
  }

  private saveSetting(key: string, value: string): void {
    void this.queries.run`
      INSERT INTO settings (key, value) VALUES (${key}, ${value})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value
    `
  }

  private forgetSetting(key: string): void {
    void this.queries.run`DELETE FROM settings WHERE key = ${key}`
  }

  /** Saves a setting as JSON; `null` forgets it. */
  private saveSettingJson(key: string, value: unknown): void {
    if (value === null) this.forgetSetting(key)
    else this.saveSetting(key, JSON.stringify(value))
  }

  /** Saves what is given under `prefix.`; `null` forgets a setting. */
  private saveGroup(prefix: string, settings: object): void {
    for (const [key, value] of Object.entries(settings)) {
      if (value === null) this.forgetSetting(`${prefix}.${key}`)
      else if (value !== undefined) this.saveSetting(`${prefix}.${key}`, String(value))
    }
  }

  /** A setting saved as JSON, as `read` takes it; `null` when there is none or it can't be read. */
  private settingJson<T>(key: string, read: (saved: unknown) => T | null): T | null {
    const text = this.setting(key)
    if (text === undefined) return null
    try {
      return read(JSON.parse(text))
    } catch {
      return null
    }
  }

  /**
   * The runner's own id: minted the first time it is asked for and kept in the workspace, so it
   * stays the same across restarts and updates, and goes with the database where it is moved.
   * One kept that isn't a UUID the handshake takes is replaced, rather than refusing every client.
   */
  runnerId(): string {
    const saved = this.setting(runnerIdKey)
    if (saved !== undefined && uuid.safeParse(saved).success) return saved
    const id = randomUUID()
    this.saveSetting(runnerIdKey, id)
    return id
  }

  /**
   * The id this runner names its owner's frontend by to linked runners (`link.device`'s `app`):
   * minted the first time it is asked for and kept, so each linked runner keeps one credential
   * for it, which a new one replaces.
   */
  appId(): string {
    const saved = this.setting(appIdKey)
    if (saved !== undefined && appIdShape.test(saved)) return saved
    const id = randomBytes(16).toString("base64url")
    this.saveSetting(appIdKey, id)
    return id
  }

  /**
   * Where a desktop app's runner lets other devices in, as the person set it (`listener.set`),
   * and whether it's on; null for none, or one that can't be read. This computer's own: not a
   * person setting.
   */
  listener(): KeptListener | null {
    return this.settingJson(listenerKey, (saved) => {
      const parsed = keptListener.safeParse(saved)
      return parsed.success ? parsed.data : null
    })
  }

  /** Keeps where the listener lets others in, and whether it's on: off keeps the address. */
  saveListener(kept: KeptListener): void {
    this.saveSettingJson(listenerKey, kept)
  }

  /** When a runner of this workspace was last known to run, in epoch milliseconds; null where none said. */
  aliveAt(): number | null {
    const at = Number(this.setting(aliveKey) ?? Number.NaN)
    return Number.isFinite(at) ? at : null
  }

  /** Keeps that this runner runs now, for the next one to tell how long Novadeck was gone. */
  markAlive(at: number): void {
    this.saveSetting(aliveKey, String(at))
  }

  messagingPaused(): boolean {
    return this.setting("messagingPaused") === "true"
  }

  pauseMessaging(paused: boolean): void {
    this.saveSetting("messagingPaused", String(paused))
  }

  runner(): RunnerSettings {
    const rows = this.queries.all`SELECT key, value FROM settings` as {
      key: string
      value: string
    }[]
    const saved = new Map(rows.map((row) => [row.key, row.value]))
    // Transcripts are kept unless turned off; the welcome dialog waits until seen; the Inbox
    // keeps its own order until the person drags its rows, and snoozes none until they do; idle
    // agents are stopped after the default wait until the person chooses another;
    // agents get worktrees until the person turns them off, main is kept current until they turn that off, and work as a Herd until they pick
    // Solo or Swarm; Murmur runs only once its Experimental switch is on; new terminals start in
    // the system shell until the person picks another. Every mode may be picked
    // (`agentModes`, which UIs before revision 31 read as their Experimental switch).
    return {
      transcripts: saved.get("transcripts") !== "false",
      welcomed: saved.get("welcomed") === "true",
      inboxOrder: inboxEntryIdsOf(saved.get("inboxOrder")),
      inboxSnoozed: inboxEntryIdsOf(saved.get("inboxSnoozed")),
      inboxHistory: inboxHistoryOf(saved.get("inboxHistory")),
      hibernateAfterMinutes: hibernateOf(saved.get("hibernateAfterMinutes")),
      worktrees: saved.get("worktrees") !== "false",
      keepMain: saved.get("keepMain") !== "false",
      agentModes: true,
      agentMode: agentModeOf(saved.get("agentMode")),
      shippingGate: saved.get("shippingGate") === "true",
      // Nova left Experimental (revision 33): always on. Its old switch carries into the Help
      // menu's, which it held: on for whoever had Nova on, until they choose.
      nova: true,
      tourHelp: (saved.get("tourHelp") ?? saved.get("nova")) === "true",
      computerUse: saved.get("computerUse") === "true",
      murmur: saved.get("murmur") === "true",
      // This computer's own, as the shells installed differ: not a person setting.
      shell: terminalShellOf(saved.get("shell")),
    }
  }

  /**
   * Agent worktrees' switch as they left Experimental: on for everyone, once. While Experimental,
   * a stable build saved it off at every launch, so an off saved then says nothing of what the
   * person wants. Done once (`worktreesCarried`), so an off they choose later stays.
   */
  carryWorktreesSwitch(): void {
    if (this.setting("worktreesCarried") !== undefined) return
    this.forgetSetting("worktrees")
    this.saveSetting("worktreesCarried", "true")
  }

  // Each as JSON, which writes a switch as `true` or `false`, as it always was. An off for
  // stopping idle agents, which only an older UI sends, keeps the wait chosen: there is no off.
  // The person's settings (`personSettings`) are stamped as `stamping` says against what is
  // held, and a carried one older than it is dropped. Answers what was saved.
  saveRunner(settings: RunnerSettingsChange, stamping?: Stamping): RunnerSettingsChange {
    const saved: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(settings)) {
      if (value === undefined || (key === "hibernateAfterMinutes" && value === null)) continue
      const text = JSON.stringify(value)
      if (!isPersonSetting(key) || stamping === undefined) {
        this.saveSetting(key, text)
        saved[key] = value
        continue
      }
      const held = this.queries.get`SELECT value, at FROM settings WHERE key = ${key}` as
        | { value: string; at: number | null }
        | undefined
      const at = stamped(stamping, held, text)
      if (at === undefined) continue
      void this.queries.run`
        INSERT INTO settings (key, value, at) VALUES (${key}, ${text}, ${at})
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at`
      saved[key] = value
    }
    return saved as RunnerSettingsChange
  }

  /** When each of the person's settings was set; 0 for one set before stamps, none for one never set. */
  personStamps(): PersonSettingsStamps {
    const rows = this.queries.all`SELECT key, at FROM settings` as {
      key: string
      at: number | null
    }[]
    const kept = new Map(rows.map(({ key, at }) => [key, at ?? 0]))
    return Object.fromEntries(
      personSettings.flatMap((key) => (kept.has(key) ? [[key, kept.get(key)]] : [])),
    ) as PersonSettingsStamps
  }

  /** Voice input's settings: off, on the lighter model, and detecting the language, until chosen. */
  voiceSettings(): VoiceSettings {
    const rows = this.queries.all`SELECT key, value FROM settings WHERE key LIKE 'voice.%'` as {
      key: string
      value: string
    }[]
    const saved = new Map(rows.map((row) => [row.key, row.value]))
    return {
      enabled: saved.get("voice.enabled") === "true",
      model: voiceModel.catch("turbo").parse(saved.get("voice.model")),
      language: voiceLanguage.catch("auto").parse(saved.get("voice.language")),
    }
  }

  /**
   * Whether the person chose voice input on or off: `undefined` until they, or an install,
   * did. A first install forgets an earlier off and turns it on; an off chosen during it,
   * or before a later model's install, survives.
   */
  voiceEnabledChoice(): boolean | undefined {
    const enabled = this.setting("voice.enabled")
    return enabled === undefined ? undefined : enabled === "true"
  }

  /** The check the last install passed, as saved; `null` when there is none or it can't be read. */
  voiceCheck(): VoiceCheck | null {
    return this.settingJson("voice.check", (saved) => {
      // Read leniently: a check an earlier build saved carries more than the wire has now.
      const parsed = voiceCheck.safeParse(
        typeof saved === "object" && saved !== null
          ? {
              model: (saved as Record<string, unknown>).model,
              milliseconds: (saved as Record<string, unknown>).milliseconds,
            }
          : saved,
      )
      return parsed.success ? parsed.data : null
    })
  }

  /** Replaces the saved check; `null` forgets it, as when voice input is removed. */
  saveVoiceCheck(check: VoiceCheck | null): void {
    this.saveSettingJson("voice.check", check)
  }

  /** Saves what is given; `enabled: null` forgets the choice. */
  saveVoiceSettings(settings: VoiceSettingsChange): void {
    this.saveGroup("voice", settings)
  }

  /** Murmur's settings: off until the person turns it on. */
  murmurSettings(): MurmurSettings {
    return { enabled: this.murmurEnabledChoice() === true }
  }

  /** Whether the person chose murmur on or off: `undefined` until they, or an install, did. */
  murmurEnabledChoice(): boolean | undefined {
    const enabled = this.setting("murmur.enabled")
    return enabled === undefined ? undefined : enabled === "true"
  }

  /** The check the last install passed, as saved; `null` when there is none or it can't be read. */
  murmurCheck(): MurmurCheck | null {
    return this.settingJson("murmur.check", (saved) => {
      const parsed = murmurCheck.safeParse(saved)
      return parsed.success ? parsed.data : null
    })
  }

  /** Replaces the saved check; `null` forgets it, as when murmur is removed. */
  saveMurmurCheck(check: MurmurCheck | null): void {
    this.saveSettingJson("murmur.check", check)
  }

  /**
   * Why an install found this computer can't run murmur, with the sha of the engine build
   * it ran; `null` when it never did or the value can't be read.
   */
  murmurUnsupported(): MurmurVerdict | null {
    return this.settingJson("murmur.unsupported", (saved) => {
      const { reason, engine } = saved as Partial<MurmurVerdict>
      return typeof reason === "string" && typeof engine === "string" ? { reason, engine } : null
    })
  }

  /** Remembers that this computer can't run murmur; `null` forgets it. */
  saveMurmurUnsupported(verdict: MurmurVerdict | null): void {
    this.saveSettingJson("murmur.unsupported", verdict)
  }

  /** In how many sessions of the app the one-time offer was shown. */
  murmurOffers(): number {
    const offers = Number(this.setting("murmur.offers"))
    return Number.isInteger(offers) && offers > 0 ? offers : 0
  }

  saveMurmurOffers(offers: number): void {
    this.saveSetting("murmur.offers", String(offers))
  }

  /** Saves what is given; `enabled: null` forgets the choice. */
  saveMurmurSettings(settings: MurmurSettingsChange): void {
    this.saveGroup("murmur", settings)
  }

  /**
   * The person's preferences (`preferences` in the contract), each as the UI wrote it, by its
   * key, a forgotten one as null; when each was set (`at`); and the revision they are at. Kept
   * in the `preferences` table, beside `person.revision` here.
   */
  preferences(): {
    readonly values: Record<string, string | null>
    readonly at: Record<string, number>
    readonly revision: number
  } {
    const rows = this.queries.all`SELECT key, value, at FROM preferences ORDER BY key` as {
      key: string
      value: string | null
      at: number
    }[]
    return {
      values: Object.fromEntries(rows.map(({ key, value }) => [key, value])),
      at: Object.fromEntries(rows.map(({ key, at }) => [key, at])),
      revision: this.preferenceRevision(),
    }
  }

  private preferenceRevision(): number {
    const revision = Number(this.setting(personRevision))
    return Number.isInteger(revision) && revision > 0 ? revision : 0
  }

  /**
   * Keeps `value` as the preference `key`, or forgets it for null (kept as null, stamped),
   * stamped as `stamping` says against what is held (see `stamped`). Answers whether it changed
   * anything, the revision, and the stamp the key has now; `undefined` for a new key past
   * `maxPreferences`, which changes nothing. Forgotten keys past `maxForgottenPreferences` go,
   * the oldest first.
   */
  savePreference(
    key: string,
    value: string | null,
    stamping: Stamping,
  ): { readonly changed: boolean; readonly revision: number; readonly at: number } | undefined {
    const held = this.queries.get`SELECT value, at FROM preferences WHERE key = ${key}` as
      | { value: string | null; at: number }
      | undefined
    const at = stamped(stamping, held, value)
    if (at === undefined)
      return { changed: false, revision: this.preferenceRevision(), at: held?.at ?? 0 }
    if (value !== null && (held === undefined || held.value === null)) {
      const { count } = this.queries.get`
        SELECT count(*) AS count FROM preferences WHERE value IS NOT NULL` as { count: number }
      if (Number(count) >= maxPreferences) return undefined
    }
    void this.queries.run`
      INSERT INTO preferences (key, value, at) VALUES (${key}, ${value}, ${at})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at`
    if (value === null)
      void this.queries.run`
        DELETE FROM preferences WHERE value IS NULL AND key NOT IN (
          SELECT key FROM preferences WHERE value IS NULL
          ORDER BY at DESC, key LIMIT ${maxForgottenPreferences})`
    const revision = this.preferenceRevision() + 1
    this.saveSetting(personRevision, String(revision))
    return { changed: true, revision, at }
  }
}

/**
 * How a change is stamped (`at` in the contract): `at`, when the person made it, by the
 * writer's clock, or the runner's (`now`) where it says none; and whether it is `carried` from
 * another runner, which keeps its own.
 */
export type Stamping = {
  readonly at?: number | undefined
  readonly carried?: boolean | undefined
  readonly now: number
}

/**
 * The stamp a change gets against what the runner holds (`held`), on the hybrid clock: a
 * person's own change is stamped newer than what is held, so it is never ignored; a carried one
 * keeps its own, and is dropped (`undefined`) where it is older than what is held, or at the
 * same stamp where it doesn't win the tie (`winsTie`, which the same value never does). Held
 * values from before stamps count as 0. `value` is the text kept: a preference's, a setting's
 * JSON.
 */
export const stamped = (
  { at, carried, now }: Stamping,
  held: { readonly value: string | null; readonly at: number | null } | undefined,
  value: string | null,
): number | undefined => {
  const heldAt = held?.at ?? 0
  if (carried === true) {
    const given = at ?? 0
    if (held === undefined) return given
    if (given < heldAt || (given === heldAt && !winsTie(value, held.value))) return undefined
    return given
  }
  // Never past the latest stamp, so the next own change is still newer.
  return held === undefined ? (at ?? now) : Math.min(Math.max(at ?? now, heldAt + 1), maxStamp)
}

// Where the revision of the person's preferences is kept.
const personRevision = "person.revision"
