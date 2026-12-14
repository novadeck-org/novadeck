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

/** Its name, as the harness reads it: before an `=`, a Go-style one-dash long option as two. */
const nameOf = (word: string, owned: OwnedFlags): string => {
  const at = word.indexOf("=")
  const name = at < 0 ? word : word.slice(0, at)
  return owned.oneDash && !name.startsWith("--") && name.length > 2 ? `-${name}` : name
}

/**
 * Why `args` can't start this harness, in a sentence the agent can act on, or undefined when
 * they can: the words must be options with their values, never a prompt or a command (the
 * first word is an option), end no option list with `--`, and hold only characters every
 * shell Novadeck starts takes as they are (`shellSafe`); and none may be a flag Novadeck owns
 * (`owned`), a help or version flag (`info`), which exits at once, or a print flag (`print`).
 * Not a security boundary: the person approves what runs, and reads it whole.
 */
export const argsRefusal = (
  args: readonly string[],
  owned: OwnedFlags,
  nonSession: { readonly flags: readonly string[]; readonly print: readonly string[] },
): string | undefined => {
  const [first] = args
  if (first === undefined) return undefined
  if (!first.startsWith("-"))
    return `args are flags, and "${first}" isn't one: give a task in message, and a folder in cwd.`
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]!
    if (!shellSafe(word))
      return (
        `"${word}" holds a character some shell would read rather than pass on (\\, a quote, $, ` +
        "%, !, ;, &, ^ or a backtick). Write Windows paths with forward slashes, and give " +
        "settings or JSON as a file."
      )
    if (word === "--")
      return "args end no option list with --: Novadeck puts the task after them itself."
    if (!word.startsWith("-") || word === "-") continue
    const name = nameOf(word, owned)
    const reason =
      owned.flags[name] ??
      (nonSession.print.includes(name) ? printRun : undefined) ??
      (nonSession.flags.includes(name)
        ? "It prints and exits, which is no session to open."
        : undefined)
    if (reason !== undefined) return `${name} isn't taken in args: ${reason}`
    const config = owned.config
    if (config?.options.includes(name)) {
      // `-c key=value`, or the value joined on: `--config=key=value`.
      const value = word.includes("=") ? word.slice(word.indexOf("=") + 1) : args[index + 1]
      const key = value?.split("=", 1)[0] ?? ""
      const own = Object.keys(config.keys).find((one) =>
        /[._]$/.test(one) ? key.startsWith(one) : key === one,
      )
      if (own !== undefined) return `${name} ${key} isn't taken in args: ${config.keys[own]}`
    }
  }
  return undefined
}
