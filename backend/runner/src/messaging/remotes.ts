// Agents on linked runners, as messaging reaches them (architecture/multi-runner.md, step 2):
// what it asks of the links (`Remotes`), and how a roster's agent reads where a local terminal
// would. The links keep each linked runner's roster and its post queue (links/messages.ts);
// messaging keeps the messages and threads, the one record of what was sent.
import { randomBytes } from "node:crypto"

import { isAgentName, type AgentName, type LinkedAgent } from "@novadeck/protocol"

import { projectWord, type Place } from "./addresses.js"
import { peerOf, type Peer } from "./peers.js"

/** A linked runner as messaging names it: its id, its own name, and its word here ("vps"). */
export type LinkedRunner = { readonly id: string; readonly name: string; readonly word: string }

/** A project a linked runner has, as its roster last said, which this runner doesn't. */
export type RemotePlace = Place & { readonly runner: LinkedRunner }

/** A place an address may name: this runner's own project, or one on a linked runner. */
export type AnyPlace = Place & { readonly runner?: LinkedRunner }

/** A terminal on a linked runner, as an address found it in that runner's roster. */
export type RemoteRecipient = {
  readonly runner: LinkedRunner
  readonly place: RemotePlace
  readonly agent: LinkedAgent
}

/** What messaging asks of the links. */
export type Remotes = {
  /** The linked runners' projects this runner doesn't have, each once, as their rosters say. */
  readonly places: () => readonly RemotePlace[]
  /** The agents a linked runner's roster lists in one of its projects. */
  readonly agentsIn: (runnerId: string, projectId: string) => readonly LinkedAgent[]
  /** A linked runner, by id; undefined for one not linked. */
  readonly runner: (runnerId: string) => LinkedRunner | undefined
  /** Whether a linked runner's roster lists the terminal now, open there. */
  readonly listed: (terminalId: string) => boolean
  /** Whether the link to the runner is up now, so a post goes at once. */
  readonly reachable: (runnerId: string) => boolean
  /** A message kept for a linked runner's agent: its post goes on that link's queue. */
  readonly post: (messageId: string) => void
  /** The person released or stopped a thread shared with a linked runner: tell it, in order. */
  readonly pass: (threadId: string) => void
  /** The person resumed messaging: what the pause kept in the links' queues goes. */
  readonly resume: () => void
  /**
   * Waits up to `ms` for the posts of `ids` to be answered, within one tool call's budget;
   * resolves either way.
   */
  readonly settle: (ids: readonly string[], ms: number) => Promise<void>
}

/** How long a `send` waits in all for its posts to linked runners, within the MCP call's 8 s. */
export const postBudgetMs = 3_000

const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"

/** 24 random characters, 124 bits: an id two runners never both draw. */
export const longId = (): string =>
  [...randomBytes(24)].map((byte) => alphabet[byte % alphabet.length]).join("")

/** A message's id minted for another runner: as long as a shared thread's, so never drawn twice. */
export const linkMessageId = (): string => `m-${longId()}`

/** A roster's agent name, where it is a harness this build knows; null otherwise. */
export const knownAgent = (agent: string | null): AgentName | null =>
  agent !== null && isAgentName(agent) ? agent : null

/**
 * Projects as an address finds them: this runner's own, then the linked runners' it doesn't
 * have, each project once by its id (a project on two runners is one project).
 */
export const placesOf = (
  own: readonly Place[],
  remote: readonly RemotePlace[],
): readonly AnyPlace[] => {
  const ids = new Set(own.map(({ id }) => id))
  const seen = new Set<string>()
  return [
    ...own,
    ...remote.filter(({ id }) => !ids.has(id) && !seen.has(id) && seen.add(id) !== undefined),
  ]
}

/**
 * The one project of `named` (those an address's word names) an address means: one alone; else
 * this runner's own over a linked runner's, then the caller's own project; undefined for a tie
 * left after that, which is refused naming them.
 */
export const pickPlace = (named: readonly AnyPlace[], ownProject: string): AnyPlace | undefined => {
  if (named.length <= 1) return named[0]
  const local = named.filter((place) => place.runner === undefined)
  if (local.length === 1) return local[0]
  const pool = local.length > 0 ? local : named
  return pool.find((place) => place.id === ownProject)
}

/** A roster's agent as `agents` describes a peer: what that runner said of it, by its address. */
export const rosterPeer = (agent: LinkedAgent, place: RemotePlace, now: number): Peer => {
  // Hooks untrusted there: its harness runs, but no agent Novadeck can deliver to, as here.
  const untrusted = agent.untrusted === true ? knownAgent(agent.agent) : null
  const bound = untrusted ? null : knownAgent(agent.agent)
  const expecting = knownAgent(agent.expecting)
  const asleep = agent.state === "asleep"
  const busy = agent.state === "busy"
  const described = peerOf({
    terminalId: agent.terminalId,
    handle: agent.handle,
    agent: bound,
    untrusted,
    expecting,
    asleep,
    busy,
    lead: null,
    where: {
      ...(agent.nova === true && { nova: true }),
      title: agent.title,
      summary: agent.summary,
      git: null,
      working: busy,
      since: agent.for === null ? null : now - agent.for * 1000,
      waiting:
        agent.waiting === null
          ? null
          : {
              kind: agent.waiting.kind === "question" ? "question" : "permission",
              tool: "",
              subject: agent.waiting.subject,
              more: 0,
              since: null,
            },
      waitsOn: null,
      startup: null,
      happenings: [],
      standing: false,
      shell: { running: false, command: null },
      background: null,
      shown: [],
      worktrees: [],
      waitingFor: agent.waitingFor === null ? null : { text: agent.waitingFor, at: now },
    },
  })
  return { ...described, handle: `${agent.handle}@${projectWord(place.name)}` }
}
