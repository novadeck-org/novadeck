import { realpath } from "node:fs/promises"

import type { ActivityEvent } from "@novadeck/harness-core/events"
import {
  companionLimits,
  isAgentName,
  type PageTrouble,
  type TerminalSummary,
} from "@novadeck/protocol"

import type { PlanText } from "../companions/content.js"
import type { CompanionItems, TerminalPlace } from "../companions/items.js"
import type { ItemRecord } from "../companions/records.js"
import {
  readCloseShownRequest,
  readLookRequest,
  readShowRequest,
  type CloseShownAnswer,
  type ShowAnswer,
} from "../companions/request.js"
import type { Binding } from "../harnesses/bindings.js"
import { harnesses } from "../harnesses/registry.js"
import { unanswered, unansweredCalls, type Call } from "../shell/reports.js"
import type { HintFacts } from "../voice/hint.js"
import { callerOf } from "./callers.js"
import { lookText, lookTroubles, pictureAllowed, sameOrigin } from "./looks.js"
import { peerOf, type TerminalPeers } from "./peers-host.js"
import type { Record } from "./record.js"
import type { SavedTerminal } from "./saved-terminals.js"
import { itemGone, lookedAt, troubled } from "./troubles.js"
import type { Work } from "./work.js"

/** What `look` answers: words and the picture, or why there is none. */
export type LookAnswer =
  | {
      readonly ok: true
      readonly text: string
      readonly picture: { readonly data: string; readonly mimeType: "image/jpeg" }
    }
  | { readonly ok: false; readonly reason: string }

/** A terminal, the git checkout (its top folder) it works in now, and whether its agent works. */
export type Checkout = {
  readonly terminalId: string
  readonly sessionId: string
  readonly root: string
  /** Its agent is mid-turn, or a command runs in its shell: the same as a listing's "working". */
  readonly working: boolean
}

/** Where a terminal and its agent are, in a checkout or not: what keeps a worktree from being removed. */
export type Whereabouts = Omit<Checkout, "root"> & {
  readonly root: string | null
  /** Its own folder, and those its agents' sessions were started in, where each wakes. */
  readonly folders: readonly string[]
  /** The folders of its agent's latest tool calls (`Work.places`), the latest first. */
  readonly recent: readonly string[]
  /** When its agent last began or ended a turn. */
  readonly activeAt: number | null
  /** Whether a background shell its agent started still runs. */
  readonly shells: boolean
}

/** The terminals that work in a git checkout, and which. */
export const checkoutsOf = (all: readonly Whereabouts[]): Checkout[] =>
  all.flatMap(({ terminalId, sessionId, root, working }) =>
    root === null ? [] : [{ terminalId, sessionId, root, working }],
  )

// What a terminal's agent session wrote outside the folder the terminal works in, and which
// harness it is, as a place tells it; nothing for a session that wrote none.
// A work kept before it held any, or by a build that knew another shape, has none that is
// shaped so; only those that are are told.
const wroteOf = (work: Work | null): Pick<TerminalPlace, "wrote" | "agent"> => {
  const agent = work?.session?.split(":")[0]
  const wrote = Array.isArray(work?.wrote)
    ? work.wrote.filter(
        (each) =>
          typeof each?.folder === "string" &&
          each.folder.length <= companionLimits.path &&
          Number.isFinite(each.at),
      )
    : []
  return wrote.length > 0 && isAgentName(agent) ? { wrote, agent } : {}
}

// How long a folder's resolved path is kept, and how long a failure to resolve one is.
const resolvedFor = 60_000
const failedFor = 3_000

export type CompanionHost = {
  /** Every terminal the runner holds, by id. */
  readonly records: () => ReadonlyMap<string, Record>
  /** A kept terminal, running or not, as saved. */
  readonly saved: (terminalId: string) => SavedTerminal | undefined
  /** The folder of the session's project; undefined when that cannot be told. */
  readonly projectFolder: (sessionId: string) => string | undefined
  readonly peers: () => TerminalPeers
  /** The runner is stopping: no plan is mirrored any more. */
  readonly stopping: () => boolean
}

/**
 * What agents show beside their terminals (see `CompanionItems`): what they show, list and
 * close on their own terminal's bar through Novadeck's MCP server, and the plans their
 * sessions keep there; nothing without items.
 */
export class Companion {
  constructor(
    private readonly items: CompanionItems | undefined,
    readonly host: CompanionHost,
  ) {
    items?.listen({
      troubled: (item, troubles) => this.troubled(item, troubles),
      gone: (item) => this.untroubled(item),
    })
  }

  /**
   * The pane told of troubles on a page an agent showed: they wait for the terminal it was
   * shown from, to be told at the person's next prompt there (see `Nudges`).
   */
  private troubled(item: ItemRecord, troubles: readonly PageTrouble[]): void {
    const record = item.from && this.host.records().get(item.from.terminalId)
    // A show made before the terminal's current root session began is not that session's.
    if (!record || item.url === null || item.shownAt < record.nudges.since) return
    const page = { itemId: item.id, version: item.version, name: item.name, url: item.url }
    record.nudges = {
      ...record.nudges,
      troubles: troubled(record.nudges.troubles, page, troubles),
    }
  }

  /** An item is gone or shown again: the troubles held of it go. */
  private untroubled(item: ItemRecord): void {
    const record = item.from && this.host.records().get(item.from.terminalId)
    if (record)
      record.nudges = { ...record.nudges, troubles: itemGone(record.nudges.troubles, item.id) }
  }

  /**
   * Shows the person what an agent asked to, through Novadeck's MCP server in one of
   * the terminal's shells, on the terminal's own bar (see `CompanionItems.show`). A call
   * without the shell's own token learns nothing more.
   */
  async show(call: Call): Promise<ShowAnswer> {
    if (!callerOf(this.host.records(), call)) return unanswered
    const read = readShowRequest(call.request)
    if (!read.ok) return read
    const place = this.place(call.terminalId)
    if (!place || !this.items) return unanswered
    return this.items.show(place, read.request)
  }

  /**
   * Closes what the caller's agent showed on its own terminal's bar, through Novadeck's
   * MCP server (see `CompanionItems.closeShown`). A call without the shell's own token
   * learns nothing more.
   */
  async closeShown(call: Call): Promise<CloseShownAnswer> {
    if (!callerOf(this.host.records(), call)) return unansweredCalls.closeShown
    const read = readCloseShownRequest(call.request)
    if (!read.ok) return read
    const place = this.place(call.terminalId)
    if (!place || !this.items) return unansweredCalls.closeShown
    return this.items.closeShown(place, read.request)
  }

  /**
   * What the caller's own terminal's bar holds, as its agent asked through Novadeck's MCP
   * server.
   */
  showing(call: Call): { ok: true; text: string } | typeof unansweredCalls.showing {
    if (!callerOf(this.host.records(), call)) return unansweredCalls.showing
    if (!this.items) return unansweredCalls.showing
    return { ok: true, text: this.items.listing(call.terminalId) }
  }

  /**
   * Pictures a page on the caller's own terminal's bar for its agent, through Novadeck's
   * MCP server (see `CompanionItems.look`): the picture as an MCP image, and in words the
   * page's name, address, title, how it was taken and its troubles, those the runner holds
   * of the person's pane too, which this look then spends, so the next prompt's notice does
   * not repeat them. A page that moved off this machine since is
   * not pictured. A call without the shell's own token learns nothing more.
   */
  async look(call: Call): Promise<LookAnswer> {
    const record = callerOf(this.host.records(), call)
    if (!record) return unansweredCalls.look
    const read = readLookRequest(call.request)
    if (!read.ok) return read
    const place = this.place(call.terminalId)
    if (!place || !this.items) return unansweredCalls.look
    const looked = await this.items.look(place, read.request)
    if (!looked.ok) return looked
    const { item, answer } = looked
    if (!pictureAllowed(answer.url))
      return {
        ok: false,
        reason:
          "The page moved on to an address not served from this machine, and look only " +
          "pictures pages you serve here.",
      }
    // The pane is the person's own: signed in, it may sit on another origin than the one the
    // agent showed, and then it is not what the agent may see.
    if (answer.taken === "pane" && !sameOrigin(answer.url, item.url ?? ""))
      return {
        ok: false,
        reason:
          "The user's pane is no longer on the origin you showed, and look only pictures " +
          "that origin; show the page again.",
      }
    const entry = record.nudges.troubles.get(item.id)
    const held = entry?.version === item.version && !entry.told ? entry : undefined
    const told = lookTroubles(answer, held)
    // The look tells what was held, and a pane's picture is the show it was held for.
    if (answer.taken === "pane" && held)
      record.nudges = {
        ...record.nudges,
        troubles: lookedAt(record.nudges.troubles, item.id, item.version),
      }
    const base64 = answer.picture.slice(answer.picture.indexOf(",") + 1)
    return {
      ok: true,
      text: lookText(
        item,
        answer,
        told,
        item.by === "agent" && item.from?.terminalId === call.terminalId,
      ),
      picture: { data: base64, mimeType: "image/jpeg" },
    }
  }

  /**
   * The folders a terminal and its project work in, as written and, once known, as they resolve
   * through links, with those its agent's harness keeps for itself under the home its session
   * runs in (by its transcript, which is known as a write is told): what its agents' writes
   * are not kept apart from (see `wroteIn`), so a moved home's plans are never stored. A
   * folder is resolved off this call, so a slow mount never holds a report up; until it is
   * known the folder stands as written (the list's read applies the links too).
   */
  ownFolders(record: Record): readonly string[] {
    const { root, transcript } = record
    const kept = root && transcript ? (harnesses[root.agent].bookkeepingOf?.(transcript) ?? []) : []
    const found = [record.summary.cwd, this.host.projectFolder(record.summary.sessionId), ...kept]
    const now = Date.now()
    return [
      ...new Set(
        found.flatMap((folder) => {
          if (folder === undefined) return []
          const known = this.resolved.get(folder)
          if (known === undefined || now - known.at >= resolvedFor) {
            if (this.resolved.size >= 200) this.resolved.clear()
            // Asked once for a while; a failure is asked again after a moment, and until then
            // the folder stands as written.
            this.resolved.set(folder, { at: now, real: known?.real })
            void realpath(folder).then(
              (path) => this.resolved.set(folder, { at: Date.now(), real: path }),
              () => this.resolved.set(folder, { at: Date.now() - resolvedFor + failedFor }),
            )
          }
          return known?.real === undefined ? [folder] : [folder, known.real]
        }),
      ),
    ]
  }

  /** What each folder resolved to, by the folder as written, and when it was asked. */
  private readonly resolved = new Map<
    string,
    { readonly at: number; readonly real?: string | undefined }
  >()

  /**
   * Where a terminal kept by the runner is, running or saved, as items shown in it or
   * placed on it need: its session, handle, directory and project folder.
   */
  place(terminalId: string): TerminalPlace | undefined {
    const live = this.host.records().get(terminalId)
    const terminal = live?.summary ?? this.host.saved(terminalId)
    if (!terminal) return undefined
    return {
      terminalId,
      sessionId: terminal.sessionId,
      handle: terminal.handle,
      cwd: terminal.cwd,
      project: this.host.projectFolder(terminal.sessionId),
      ...wroteOf(live ? live.work : (this.host.saved(terminalId)?.work ?? null)),
      transcript: live?.transcript ?? null,
      ...(live?.bound && {
        shells: { agent: live.bound.binding.agent, shells: live.bound.activity.shells },
      }),
    }
  }

  /**
   * Where each of these terminals and its agent are, running or kept only as saved, with the git
   * checkout it works in now (see `TerminalPeers.workingCheckout`), those in no checkout too.
   */
  whereabouts(terminals: readonly TerminalSummary[]): Promise<Whereabouts[]> {
    return Promise.all(
      terminals.map(async ({ id, sessionId, cwd, activity, shellCommand }) => {
        const live = this.host.records().get(id)
        const saved = live ? undefined : this.host.saved(id)
        const work = live ? live.work : (saved?.work ?? null)
        // A kept terminal's agent is asleep or awaiting restore, where its work was left.
        const agent = live ? live.bound != null : work !== null
        const root = await this.host.peers().workingCheckout(cwd, work, agent)
        const working = activity?.state === "working" || shellCommand != null
        const reports = Object.values((live ?? saved)?.agents ?? {})
        const folders = [cwd, ...reports.flatMap((report) => report.cwd ?? [])]
        const shells = live?.bound?.activity.shells.some(({ exit }) => exit === null) ?? false
        return {
          terminalId: id,
          sessionId,
          root,
          working,
          folders,
          recent: agent ? (work?.places ?? []) : [],
          activeAt: agent ? (work?.activeAt ?? null) : null,
          shells,
        }
      }),
    )
  }

  /**
   * What a running terminal's dictation hint is made of (see `dictationHint`), but its
   * project's name, with the files shown in its bar. Undefined for a terminal not running
   * here.
   */
  async hintFacts(terminalId: string): Promise<Omit<HintFacts, "project"> | undefined> {
    const records = this.host.records()
    const record = records.get(terminalId)
    if (!record) return undefined
    const facts = await this.host
      .peers()
      .hint(peerOf(record), this.items?.bar(terminalId) ?? [], this.items?.environment())
    // The session's open terminals' handles, in the order they were given, so dictation
    // spells them.
    const handles = [...records.values()]
      .filter(({ closed, summary }) => !closed && summary.sessionId === record.summary.sessionId)
      .map(({ summary }) => summary.handle)
    return { ...facts, handles }
  }

  /**
   * A plan presented as text, as the terminal it came from has it live while it still
   * runs the plan's session: the latest its actor presented, and when.
   */
  livePlan(item: ItemRecord): PlanText | undefined {
    const { plan } = item
    const record = item.from && this.host.records().get(item.from.terminalId)
    const { bound } = record ?? {}
    const binding = bound?.binding
    if (!plan || !binding || binding.agent !== plan.agent || binding.sessionId !== plan.session)
      return undefined
    const live = bound?.activity.plans.find(({ actor }) => actor === plan.actor)
    if (live?.source.kind !== "text") return undefined
    return { text: live.source.text, truncated: live.source.truncated, changedAt: live.at }
  }

  /**
   * Mirrors a plan the bound session observed on the terminal's bar: its file, or for one
   * presented as text, the transcript or rollout recording it, which reads it back once
   * the terminal is gone. A text plan with no record to point at is not kept.
   */
  async planned(
    record: Record,
    binding: Binding,
    fact: Extract<ActivityEvent, { type: "plan-observed" }>,
  ): Promise<void> {
    const { items } = this
    const place = this.place(record.summary.id)
    if (!items || !place) return
    const { plan, actor } = fact
    const transcripts = harnesses[binding.agent].transcripts
    const path =
      plan.kind === "file"
        ? plan.path
        : record.transcript && transcripts
          ? await transcripts
              .locate(record.transcript, binding.sessionId, actor)
              .catch(() => undefined)
          : undefined
    if (!path || this.host.stopping()) return
    await items.planObserved(
      place,
      { agent: binding.agent, agentSession: binding.sessionId, actor },
      { source: plan, path },
      fact.startedAt,
    )
  }

  /**
   * The background shells of the terminal's agent changed, or the agent went: its shells
   * item follows (see `CompanionItems.shellsObserved`).
   */
  shelled(record: Record): void {
    const place = this.place(record.summary.id)
    if (place) this.items?.shellsObserved(place)
  }

  /** A session bound in the terminal: the plans its bar mirrored of another session go. */
  bound(terminalId: string, sessionId: string): void {
    this.items?.sessionBound(terminalId, sessionId)
  }

  /** The terminal is closed: what its agents showed goes. */
  closed(terminalId: string): void {
    this.items?.terminalClosed(terminalId)
  }

  /** The owner is released: what waited on it goes. */
  release(ownerId: string): void {
    this.items?.release(ownerId)
  }

  /** The runner shuts down; resolves once what the items made on disk is gone. */
  shutdown(): Promise<void> {
    return this.items?.shutdown() ?? Promise.resolve()
  }
}
