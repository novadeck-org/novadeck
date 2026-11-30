// How agents name a terminal of another project: `moth@api`, its handle and its project's word
// (see dev-docs/agent-messaging.md, "Across projects"). A bare handle names a terminal of the
// caller's own project, in any of its sessions.

/** A project as addresses name it: its id, and the name the person gave it. */
export type Place = { readonly id: string; readonly name: string }

/** The most characters a project's word has, whatever its name. */
export const projectWordMost = 64

/**
 * A project's name as an address writes it: lowercase, each run of anything but letters and
 * digits one dash, none at either end ("Novadeck Website" is `novadeck-website`), cut to
 * `projectWordMost` characters, never inside one. A name of nothing but such characters keeps
 * them, its spaces as dashes, so it still has a word.
 */
export const projectWord = (name: string): string => {
  const lower = name.normalize("NFKC").toLowerCase()
  const word = lower.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")
  const whole = word || lower.trim().replace(/\s+/g, "-")
  let cut = ""
  for (const character of whole) {
    if (cut.length + character.length > projectWordMost) break
    cut += character
  }
  return cut.replace(/-+$/, "") || cut
}

/** `to` as an agent wrote it, bare: a handle, and the project's word after its `@`, if any. */
export type Address = { readonly handle: string; readonly project: string | null }

/** A bare handle (`moth`), or one of another project (`moth@api`), read. */
export const addressOf = (written: string): Address => {
  const at = written.indexOf("@")
  if (at < 0) return { handle: written, project: null }
  return { handle: written.slice(0, at), project: projectWord(written.slice(at + 1)) }
}

/** The projects whose word is `word`: none, one, or several the person named alike. */
export const projectsNamed = (places: readonly Place[], word: string): readonly Place[] =>
  places.filter((place) => projectWord(place.name) === word)

/** The other projects' words, as the listing names them, each once, in the order given. */
export const otherWords = (places: readonly Place[], own: string): readonly string[] => [
  ...new Set(places.filter((place) => place.id !== own).map((place) => projectWord(place.name))),
]

/**
 * Why an address's project names no one project: none has that word, or several do. It
 * names the projects there are, never their terminals, so a wrong guess costs little.
 */
export const unknownProject = (word: string, matched: number, others: readonly string[]): string =>
  [
    matched > 1
      ? `${matched} projects are named "${word}", so an address can't tell them apart; ask the user which one they mean.`
      : `No project here is named "${word}".`,
    others.length > 0
      ? `Other projects: ${others.join(", ")}.`
      : "There are no other projects here.",
  ].join(" ")

/**
 * Why `handle@word` reaches no terminal: none of that project's running terminals has the
 * handle. It names their handles only; `agents` with `in` describes them.
 */
export const unknownThere = (handle: string, word: string, handles: readonly string[]): string =>
  [
    `"${handle.slice(0, 64)}" is no terminal's handle in project ${word}.`,
    handles.length > 0
      ? `Its terminals: ${handles.map((each) => `${each}@${word}`).join(", ")}.`
      : "No terminal runs there.",
    `To see what each works on, call agents with in: "${word}".`,
  ].join(" ")
