import type { MachineCredential } from "@novadeck/protocol"
import type { MachineAccess } from "@novadeck/protocol/bridge"

import type { CredentialStore } from "./credentials.js"

/**
 * What asking a machine's runner for a credential answers: the credential, or null with why
 * (`refused`: signed out there, can't be reached, too old to mint); null without a why is a
 * sign-out.
 */
export type Minted = Pick<MachineCredential, "credential" | "refused">

/**
 * Asks the own runner to mint a credential on a machine; `asked` says the person asked to sign
 * in again, which a machine that signed the app out needs. Rejects with a runner error:
 * NOT_FOUND (not linked), or CONFLICT where that machine refused in its own words.
 */
export type Mint = (machine: string, asked: boolean) => Promise<Minted>

export type MachineLinks = {
  /**
   * The credential to reach `machine` with: the one held, else a new one, minted one at a time
   * per machine (callers asking together share one mint). Undefined where none can be had: signed
   * out (never minted again unprompted), not linked, or unreachable; `access` says which.
   */
  credential(machine: string): Promise<string | undefined>
  /**
   * A relayed handshake with `credential` was refused: `revoked` means the machine signed this
   * app out, which stays until the person signs in; any other reason drops that credential, so
   * the next request mints again. One held since, as another window's sign-in made, stays.
   */
  refused(machine: string, reason: string | undefined, credential: string): Promise<void>
  /** Mints with the person's ask; resolves whether it got a credential. */
  signIn(machine: string): Promise<boolean>
  /** Each machine's `MachineAccess` that has one. */
  access(): Readonly<Record<string, MachineAccess>>
  /** Tells `listener` each change of `access`. Returns what stops it. */
  watch(listener: (access: Readonly<Record<string, MachineAccess>>) => void): () => void
}

// Any failure but a machine that isn't linked leaves it unreachable for now: the next request
// mints again.
const reasonOf = (error: unknown): "unreachable" | "not-linked" =>
  (error as { code?: unknown } | null)?.code === "NOT_FOUND" ? "not-linked" : "unreachable"

export const machineLinks = (options: {
  readonly store: CredentialStore
  readonly mint: Mint
  /** Told why a mint failed, in the runner's words: as that machine's own refusal. */
  readonly warn?: (message: string, error: unknown) => void
}): MachineLinks => {
  const { store, mint } = options
  const access = new Map<string, MachineAccess>()
  const listeners = new Set<(access: Readonly<Record<string, MachineAccess>>) => void>()
  const snapshot = (): Readonly<Record<string, MachineAccess>> => Object.fromEntries(access)
  const setAccess = (machine: string, next: MachineAccess | undefined): void => {
    if (access.get(machine) === next) return
    if (next === undefined) access.delete(machine)
    else access.set(machine, next)
    for (const listener of listeners) listener(snapshot())
  }
  // The latest mint of each machine, which the next waits for.
  const minting = new Map<string, Promise<unknown>>()
  const run = (machine: string, asked: boolean): Promise<string | undefined> => {
    const before = minting.get(machine) ?? Promise.resolve()
    const next = before
      .then(async (): Promise<string | undefined> => {
        try {
          const { credential, refused = "signed-out" } = await mint(machine, asked)
          if (credential === null) {
            if (refused === "signed-out") await store.drop(machine)
            setAccess(machine, refused)
            return undefined
          }
          await store.set(machine, credential)
          setAccess(machine, undefined)
          return credential
        } catch (error) {
          const reason = reasonOf(error)
          options.warn?.(`No credential on ${machine}.`, error)
          if (reason === "not-linked") {
            await store.drop(machine)
            setAccess(machine, undefined)
          } else setAccess(machine, reason)
          return undefined
        }
      })
      .finally(() => {
        if (minting.get(machine) === next) minting.delete(machine)
      })
    minting.set(machine, next)
    return next
  }
  // The mint a plain request joins, while one is under way.
  const joinable = new Map<string, Promise<string | undefined>>()
  return {
    async credential(machine) {
      const held = await store.get(machine)
      if (held !== undefined) return held
      if (access.get(machine) === "signed-out") return undefined
      let shared = joinable.get(machine)
      if (shared === undefined) {
        shared = run(machine, false).finally(() => joinable.delete(machine))
        joinable.set(machine, shared)
      }
      return shared
    },
    async refused(machine, reason, credential) {
      if ((await store.get(machine)) !== credential) return
      await store.drop(machine)
      if (reason === "revoked") setAccess(machine, "signed-out")
    },
    async signIn(machine) {
      return (await run(machine, true)) !== undefined
    },
    access: snapshot,
    watch(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
