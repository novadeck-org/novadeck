import { shellSafe } from "./prompts.js"

/**
 * What an agent may not pass a harness in `open_agent`'s `args`, the flags it starts with
 * beyond Novadeck's own: those Novadeck gives itself or takes in a field of its own (the
 * model, the effort, the session to resume, the task), and those that would cut the agent
 * off from Novadeck (its tools, its hooks, its session record). Each spelling maps to what to
 * do instead, in a sentence the agent can act on.
 */
export type OwnedFlags = {
  readonly flags: { readonly [spelling: string]: string }
  /**
   * The config overrides (`-c key=value`) Novadeck sets itself, where the harness has them:
   * the option's spellings, and the keys it owns, or the start of keys (ending in `.` or
   * `_`), each with what to do instead.
   */
  readonly config?: {
    readonly options: readonly string[]
    readonly keys: { readonly [key: string]: string }
  }
  /** That a long option may be written with one dash, as Go's `flag` allows (`-model`). */
  readonly oneDash?: boolean
  /** Its subcommands that run a session other than the one Novadeck opens, with what to do. */
  readonly commands?: { readonly [word: string]: string }
  /** Words its shim reads wherever they stand, a value too, as a run without Novadeck. */
  readonly words?: { readonly [word: string]: string }
}

/** What to say for a flag that sets what `open_agent` has a field for. */
export const useField = (field: "model" | "effort" | "resume" | "message" | "cwd"): string =>
  field === "message"
    ? "Novadeck gives the agent its task itself: put it in message."
    : field === "resume"
      ? "Novadeck resumes a session itself: give its id in resume, and leave the session flags out."
      : field === "cwd"
        ? "Novadeck starts the agent in its folder itself: give the folder in cwd."
        : `Novadeck sets the ${field} itself: give it in ${field}.`

/** What to say for a flag that runs the harness on a prompt and exits. */
export const printRun = "It runs the agent on a prompt and exits, which is no session to open."

/** What to say for a flag that keeps Novadeck's tools or hooks from the agent. */
export const severs = (what: string): string =>
  `It would cut the agent off from Novadeck (${what}), so it could get no task, no messages and no lead.`

/** The words a harness reads as a flag's or as a command's. */
type Words = {
  readonly commands: readonly string[]
  readonly flags: readonly string[]
  readonly takesValue: readonly string[]
  readonly takesMany: readonly string[]
  readonly print: readonly string[]
}

/**
 * Its name, as the harness reads it, and the value written with it: before an `=`; a Go-style
 * one-dash long option as two; and a short option with its value attached (`-mo3`, `-cmodel=x`),
 * as clap and Commander read one whose two letters are a flag the harness or Novadeck knows.
 */
const nameOf = (
  word: string,
  owned: OwnedFlags,
  words: Words,
): { readonly name: string; readonly inline?: string } => {
  const at = word.indexOf("=")
  const name = at < 0 ? word : word.slice(0, at)
  const inline = at < 0 ? undefined : word.slice(at + 1)
  if (owned.oneDash && !name.startsWith("--") && name.length > 2)
    return { name: `-${name}`, ...(inline !== undefined && { inline }) }
  const short = word.slice(0, 2)
  const known = (flag: string) =>
    flag in owned.flags ||
    !!owned.config?.options.includes(flag) ||
    words.takesValue.includes(flag) ||
    words.print.includes(flag) ||
    words.flags.includes(flag)
  if (!word.startsWith("--") && name.length > 2 && !known(name) && known(short))
    return { name: short, inline: word.slice(2).replace(/^=/, "") }
  return { name, ...(inline !== undefined && { inline }) }
}

/**
 * Why `args` can't start this harness, in a sentence the agent can act on, or undefined when
 * they can: the words must be options with their values, never a prompt or a command (the
 * first word is an option, and no later one that isn't an option's value is a command of the
 * harness's), end no option list with `--`, and hold only characters every shell Novadeck
 * starts takes as they are (`shellSafe`), but `<` and `>`, which a Windows shim may be given
 * unquoted, and no empty word, which Windows PowerShell drops; and none may be a flag Novadeck
 * owns (`owned`), a help or version flag (`info`), which exits at once, or a print flag
 * (`print`), nor a word its shim reads anywhere as a run without Novadeck (`words`). Not a
 * security boundary: what an agent may start is the person's to set in their harness.
 */
export const argsRefusal = (
  args: readonly string[],
  owned: OwnedFlags,
  nonSession: Words,
): string | undefined => {
  const [first] = args
  if (first === undefined) return undefined
  if (!first.startsWith("-"))
    return `args are flags, and "${first}" isn't one: give a task in message, and a folder in cwd.`
  // Whether the word is an option's value: the next after one that takes a value, or any after
  // one that takes a list, up to the next option.
  let value: "one" | "many" | undefined
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]!
    if (word === "") return "args hold no empty word: leave out a flag's empty value."
    const shimmed = owned.words?.[word]
    if (shimmed !== undefined) return `"${word}" isn't taken in args: ${shimmed}`
    if (!shellSafe(word) || /[<>]/.test(word))
      return (
        `"${word}" holds a character some shell would read rather than pass on (\\, a quote, $, ` +
        "%, !, ;, &, ^, <, >, a backtick or a letter outside ASCII). Write Windows paths with " +
        "forward slashes, and give settings or JSON as a file."
      )
    if (word === "--")
      return "args end no option list with --: Novadeck puts the task after them itself."
    if (!word.startsWith("-") || word === "-") {
      const command = owned.commands?.[word]
      if (value === undefined && (command !== undefined || nonSession.commands.includes(word)))
        return `"${word}" is a command, which args don't take: ${command ?? "it opens no session of the agent's."}`
      if (value === "one") value = undefined
      continue
    }
    const { name, inline } = nameOf(word, owned, nonSession)
    value =
      inline !== undefined
        ? undefined
        : nonSession.takesMany.includes(name)
          ? "many"
          : nonSession.takesValue.includes(name)
            ? "one"
            : undefined
    const reason =
      owned.flags[name] ??
      (nonSession.print.includes(name) ? printRun : undefined) ??
      (nonSession.flags.includes(name)
        ? "It prints and exits, which is no session to open."
        : undefined)
    if (reason !== undefined) return `${name} isn't taken in args: ${reason}`
    const config = owned.config
    if (config?.options.includes(name)) {
      // `-c key=value`, or the value joined on: `--config=key=value`, `-ckey=value`.
      const setting = inline ?? args[index + 1]
      const key = (setting?.split("=", 1)[0] ?? "").trim()
      const own = Object.keys(config.keys).find((one) =>
        /[._]$/.test(one) ? key.startsWith(one) : key === one,
      )
      if (own !== undefined) return `${name} ${key} isn't taken in args: ${config.keys[own]}`
    }
  }
  return undefined
}
