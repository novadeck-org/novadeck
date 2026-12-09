import type { MachineLink } from "@novadeck/core/machine-links"
import type { ServerUpdate, ServerUpdates, ServerUpdateStep } from "@novadeck/core/server-update"
import { createStore } from "@novadeck/core/store"

// The demo's servers' updates (server-update.ts in core): none until the debug panel's Servers
// group makes this app's own runner a server, or a linked machine one. Update now walks the
// steps as a server does, a second or so each, then restarts it on the newest version.

export type DemoServerUpdates = ServerUpdates & {
  // This app's own runner as a server, or null for a desktop app's.
  readonly setHere: (update: ServerUpdate | null) => void
  // The linked machines that are servers, by link id.
  readonly setLinked: (linked: Readonly<Record<string, ServerUpdate>>) => void
  // How the next update goes: as it should, refused at once with words, failed at the check of
  // the download, failed before it knew the version, finding nothing newer after all, or never
  // back from its restart.
  readonly setOutcome: (outcome: DemoServerOutcome) => void
}

export type DemoServerOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "refused"; readonly words: string }
  | { readonly kind: "fails"; readonly words: string }
  | { readonly kind: "fails-early"; readonly words: string }
  | { readonly kind: "nothing-newer" }
  | { readonly kind: "stays-away" }

// A server on 1.21.2 with 1.21.4 out on stable, checked a quarter of an hour ago.
export const demoServerBehind: ServerUpdate = {
  version: "1.21.2",
  channel: "stable",
  blocked: false,
  newest: "1.21.4",
  available: true,
  checkedAt: Date.UTC(2026, 11, 9, 13, 30),
  checkFailed: null,
  running: null,
  last: null,
}

export const isDemoServerUpdates = (
  updates: ServerUpdates | undefined,
): updates is DemoServerUpdates => updates !== undefined && "setOutcome" in updates

const steps: readonly ServerUpdateStep[] = ["starting", "downloading", "verifying", "installing"]
const stepMs = 1_200

export const createDemoServerUpdates = (
  // The linked machines, whose state the demo sets while one restarts; absent where none are.
  links?: {
    readonly getSnapshot: () => readonly MachineLink[]
    readonly set: (list: readonly MachineLink[]) => void
  },
): DemoServerUpdates => {
  const here = createStore<ServerUpdate | null>(null)
  const linked = createStore<Readonly<Record<string, ServerUpdate>>>({})
  let outcome: DemoServerOutcome = { kind: "ok" }
  const reach = (id: string, state: MachineLink["state"]): void =>
    links?.set(links.getSnapshot().map((each) => (each.id === id ? { ...each, state } : each)))
  const read = (id: string | undefined): ServerUpdate | null =>
    id === undefined ? here.getSnapshot() : (linked.getSnapshot()[id] ?? null)
  const write = (id: string | undefined, change: (update: ServerUpdate) => ServerUpdate): void => {
    const now = read(id)
    if (!now) return
    if (id === undefined) here.update(() => change(now))
    else linked.update((all) => ({ ...all, [id]: change(now) }))
  }
  const update = async (id?: string): Promise<void> => {
    const now = read(id)
    if (!now) throw new Error("It isn't a Novadeck server.")
    if (now.running) throw new Error("An update is already running there.")
    if (outcome.kind === "refused") throw new Error(outcome.words)
    if (!now.available || now.newest === null)
      throw new Error("It already runs the newest release on its channel.")
    const from = now.version
    const to = now.newest
    const plan = outcome
    // One that ends before it knows the version it would install: starting, with no version.
    if (plan.kind === "fails-early" || plan.kind === "nothing-newer") {
      write(id, (server) => ({ ...server, running: { step: "starting", to: null } }))
      setTimeout(
        () =>
          write(id, (server) => ({
            ...server,
            running: null,
            ...(plan.kind === "nothing-newer" && { newest: from, available: false }),
            last:
              plan.kind === "nothing-newer"
                ? { ok: true, from, to: null, at: Date.now() }
                : { ok: false, from, to: null, why: plan.words, at: Date.now() },
          })),
        2 * stepMs,
      )
      return
    }
    // A failing one stops at the check of the download.
    const walked = plan.kind === "fails" ? steps.slice(0, steps.indexOf("verifying") + 1) : steps
    walked.forEach((step, i) =>
      setTimeout(() => write(id, (server) => ({ ...server, running: { step, to } })), i * stepMs),
    )
    const after = steps.length * stepMs
    if (plan.kind === "fails") {
      setTimeout(
        () =>
          write(id, (server) => ({
            ...server,
            running: null,
            last: { ok: false, from, to, why: plan.words, at: Date.now() },
          })),
        walked.length * stepMs,
      )
      return
    }
    setTimeout(() => {
      write(id, (server) => ({ ...server, running: { step: "restarting", to } }))
      if (id !== undefined) reach(id, "connecting")
    }, after)
    if (plan.kind === "stays-away") return
    setTimeout(
      () => {
        write(id, (server) => ({
          ...server,
          version: to,
          available: false,
          running: null,
          last: { ok: true, from, to, at: Date.now() },
        }))
        if (id !== undefined) reach(id, "connected")
      },
      after + 3 * stepMs,
    )
  }
  return {
    here,
    linked,
    update,
    setHere: (server) => here.update(() => server),
    setLinked: (all) => linked.update(() => all),
    setOutcome: (next) => {
      outcome = next
    },
  }
}
