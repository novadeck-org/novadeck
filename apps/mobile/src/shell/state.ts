import type { AddResult, Blocked, Closed, Computer, Failed } from "../computers/plugin"

// What the shell shows, and each step from one screen to the next. Nothing here reaches the
// phone: shell.ts does, and hands what came back to these.

/** A line the Add screen shows about the Add before. */
export type AddNote =
  | { readonly kind: "notALink" }
  | { readonly kind: "noCamera" }
  | { readonly kind: "otherRelay"; readonly host: string | undefined }
  /** A computer's loader refused its link for good. */
  | { readonly kind: "linkFailed" }

/** A line the list shows about what just happened. */
export type ListNote =
  | { readonly kind: "alreadyAdded"; readonly name: string }
  | { readonly kind: "removed"; readonly name: string; readonly gone: boolean }
  | { readonly kind: "failed"; readonly name: string; readonly how: Failed["kind"] }
  /**
   * A call to native code failed, which is a bug: the person can only try again. With no list
   * yet, this is the screen that says the list couldn't load.
   */
  | { readonly kind: "wentWrong" }

export type Screen =
  | { readonly name: "computers"; readonly note?: ListNote }
  | { readonly name: "add"; readonly note?: AddNote }
  /** One computer: its name, and removing it. `asked` once the person tapped Remove. */
  | { readonly name: "remove"; readonly id: string; readonly asked: boolean }

export type State = {
  /** `undefined` until native code has answered once. */
  readonly computers: readonly Computer[] | undefined
  readonly blocked: Blocked | undefined
  readonly screen: Screen
}

export const initial: State = {
  computers: undefined,
  blocked: undefined,
  screen: { name: "computers" },
}

/** A listed computer's name. */
export const named = (state: State, id: string): string | undefined =>
  state.computers?.find((each) => each.id === id)?.name

/** The computer a screen is about, if the list still has it. */
export const shown = (state: State): Computer | undefined => {
  const { screen } = state
  return screen.name === "remove"
    ? state.computers?.find((each) => each.id === screen.id)
    : undefined
}

/** The list as native code gave it. A screen about a computer that left it goes back to the list. */
export const listed = (
  state: State,
  list: { readonly computers: readonly Computer[]; readonly blocked?: Blocked },
): State => {
  const next = { ...state, computers: list.computers, blocked: list.blocked }
  return next.screen.name === "remove" && !shown(next)
    ? { ...next, screen: { name: "computers" } }
    : next
}

export const toComputers = (state: State): State => ({ ...state, screen: { name: "computers" } })

export const toAdd = (state: State): State => ({ ...state, screen: { name: "add" } })

export const toRemove = (state: State, id: string): State =>
  named(state, id) === undefined
    ? state
    : { ...state, screen: { name: "remove", id, asked: false } }

/** The person tapped Remove, which asks first. */
export const asked = (state: State): State =>
  state.screen.name === "remove" ? { ...state, screen: { ...state.screen, asked: true } } : state

/** The person changed their mind. */
export const kept = (state: State): State =>
  state.screen.name === "remove" ? { ...state, screen: { ...state.screen, asked: false } } : state

/**
 * An Add ended. An opened computer leaves the list behind its view; a cancel changes nothing;
 * a refusal stays on Add and says why.
 */
export const added = (state: State, result: AddResult): State => {
  if (result.outcome === "cancelled") return state
  if (result.outcome === "failed") return wentWrong(state)
  if (result.outcome === "refused")
    return {
      ...state,
      screen: {
        name: "add",
        note:
          result.why === "otherRelay"
            ? { kind: "otherRelay", host: result.host }
            : { kind: result.why },
      },
    }
  const name = named(state, result.id)
  return {
    ...state,
    screen:
      result.already && name !== undefined
        ? { name: "computers", note: { kind: "alreadyAdded", name } }
        : { name: "computers" },
  }
}

/**
 * A computer was removed: `name` is what it was called when the person confirmed, and `gone` is
 * whether its data went with it.
 */
export const removed = (
  state: State,
  was: { readonly id: string; readonly name: string | undefined; readonly gone: boolean },
): State => ({
  ...state,
  computers: state.computers?.filter((each) => each.id !== was.id),
  screen:
    was.name === undefined
      ? { name: "computers" }
      : { name: "computers", note: { kind: "removed", name: was.name, gone: was.gone } },
})

/** A computer's view closed. A pairing that failed for good goes back to Add for a new link. */
export const closed = (state: State, event: Closed): State =>
  event.why === "unpaired"
    ? {
        ...state,
        computers: state.computers?.filter((each) => each.id !== event.id),
        screen: { name: "add", note: { kind: "linkFailed" } },
      }
    : state

/** A computer's view couldn't go on. */
export const failed = (state: State, event: Failed): State => {
  const name = named(state, event.id)
  return name === undefined
    ? state
    : { ...state, screen: { name: "computers", note: { kind: "failed", name, how: event.kind } } }
}

/** A call to native code failed. */
export const wentWrong = (state: State): State => ({
  ...state,
  screen: { name: "computers", note: { kind: "wentWrong" } },
})
