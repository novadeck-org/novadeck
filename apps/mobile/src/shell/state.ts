import type { AddResult, Blocked, Closed, Failed, Pool, Registry } from "../computers/plugin"

type Refusal = Extract<AddResult, { outcome: "refused" }>
export type State =
  | { screen: "loading" }
  | { screen: "blocked"; why: Blocked | "error" }
  | { screen: "opening"; id: string }
  | { screen: "pair"; pool?: Pool; note?: Refusal | "failed" | "restored" | "moved" | "revoked" }
  | { screen: "failure"; id: string; why: Failed["kind"] }
  | { screen: "confirm"; id: string; replace: boolean }
  | { screen: "warning"; replace: boolean }

export const initial = ({ pool, blocked, unconfirmed }: Registry): State => {
  if (blocked) return { screen: "blocked", why: blocked }
  if (unconfirmed) return { screen: "warning", replace: false }
  if (!pool) return { screen: "pair" }
  if (pool.state === "pairAgain") return { screen: "pair", pool, note: "restored" }
  return { screen: "opening", id: pool.id }
}

export const added = (state: State, result: AddResult): State => {
  if (state.screen !== "pair") return state
  switch (result.outcome) {
    case "cancelled":
      return state
    case "refused":
      return { ...state, note: result }
    case "failed":
      return { screen: "blocked", why: "error" }
    case "opened":
      return { screen: "opening", id: result.id }
    case "replace":
      // A refused retry of a restored pool leaves a row in native storage.
      // Pair no longer displays it, but native still requires confirmation.
      return !state.pool || state.pool.id === result.id
        ? { screen: "confirm", id: result.id, replace: true }
        : { screen: "blocked", why: "error" }
  }
}

export const closed = (state: State, { id, why }: Closed): State => {
  if (state.screen !== "opening" || state.id !== id) return state
  if (why === "moved" || why === "revoked") return { screen: "pair", note: why }
  if (why === "unpaired") return { screen: "pair", note: "failed" }
  if (why === "unpair") return { screen: "confirm", id, replace: false }
  return { screen: "pair", pool: { id, state: "paired" } }
}

export const failed = (state: State, { id, kind }: Failed): State =>
  state.screen === "opening" && state.id === id ? { screen: "failure", id, why: kind } : state

export const handlesBack = (state: State): boolean =>
  state.screen === "confirm" ||
  (state.screen === "pair" && !!state.pool && state.pool.state !== "pairAgain")
