import { forgePrograms, type ForgeConnection, type ForgeHost } from "@novadeck/core/forges"

// A forge as its row shows it: always on, read with its command-line tool where it is installed.
export type ForgeRow = ForgeConnection

// What the row says of the forge: why the last look failed, or that its tool is missing; nothing
// for one that works, as the section names each tool. `error` is for an alert.
export type ForgeNote = { readonly text: string; readonly error: boolean }

export const forgeNote = ({ forge, available, error }: ForgeRow): ForgeNote | undefined => {
  if (error) return { text: error, error: true }
  if (!available) return { text: `Not installed. Needs ${forgePrograms[forge]}`, error: false }
  return undefined
}

// Whether a forge's row is on: its tool is here and signed in to one of its hosts at least.
export const forgeOn = ({ available, hosts }: ForgeRow): boolean =>
  available && hosts.some(({ state }) => state === "signed-in")

// What a host says of itself, under its forge: its state in words, and the command the person
// can run for it. A signed-out host with a command offers Sign in running it; a refused one
// shows its command to read and run.
export type HostLine = {
  readonly host: string
  readonly state: ForgeHost["state"]
  readonly words: string
  readonly signIn: string | undefined
  readonly fix: string | undefined
}

export const hostLine = ({ host, state, fix }: ForgeHost): HostLine => ({
  host,
  state,
  words:
    state === "signed-in" ? "Signed in" : state === "signed-out" ? "Signed out" : "Token refused",
  signIn: state === "signed-out" ? fix : undefined,
  fix: state === "refused" ? fix : undefined,
})

// What the section is, above the rows.
export const forgesExplanation =
  "The Worktrees panel shows each worktree's pull request and its checks. Novadeck reads them through your signed-in command-line tool (gh, glab or az), and never asks for a password or token."
