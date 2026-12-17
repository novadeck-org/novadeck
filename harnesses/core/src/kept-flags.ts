import { type Choice, efforts } from "./harness.js"
import { shellSafe } from "./prompts.js"

/**
 * Which of a harness's launch flags a resume carries over, and how it reads them off the
 * words an agent was started with. A harness remembers some of what it was started with
 * (its session holds the conversation) and not the rest: a permission or approval mode, a
 * sandbox, a model, an effort come back as its defaults, so a resumed agent may stall
 * on a dialog nobody sees. A flag not listed here is never carried: not a prompt, a
 * positional, the session to resume, a print mode, nor any option the harness gained since.
 */
export type KeptFlags = {
  /** The flags that take a value, by each spelling, to the flag a resume gives. */
  readonly valued: { readonly [spelling: string]: string }
  /** The flags that take none, by each spelling, to the flag a resume gives. */
  readonly bare: { readonly [spelling: string]: string }
  /**
   * The flags that take a path or a text, as an agent's own launch flags may (`open_agent`'s
   * `args`): each time it is given, with any value a resume's quotes carry whole (`shellSafe`,
   * `resumeLine`), and with each word of a list where the flag takes one (`takesMany`).
   */
  readonly texts?: { readonly [spelling: string]: string }
  /** Words its shim adds to every launch, which a resume's shim adds again: never kept. */
  readonly shimmed?: readonly string[]
  /**
   * Of its config overrides, those an agent's own flags may give whose key isn't kept or
   * set by Novadeck (`except`, a key or a prefix ending in `.` or `_`): each kept with any
   * value a resume's quotes carry whole, and given as `give`, which `forgets` names.
   */
  readonly configTexts?: { readonly give: string; readonly except: readonly string[] }
  /**
   * The keys of its config overrides (`-c key=value`) that are kept, where it has them, by
   * the spellings of the option, of which the first is the one a resume gives.
   */
  readonly config?: { readonly options: readonly string[]; readonly keys: readonly string[] }
  /** That a long option may be written with one dash, as Go's `flag` allows. */
  readonly oneDash?: boolean
  /**
   * Of those, the flags a resume gives back: only what a probe showed the harness doesn't
   * bring back with its session itself, as one it does would undo what the person changed
   * since (`/model`, Shift+Tab, `/approvals`), and one that raises permissions would raise
   * them again. A flag, or `flag=value` where only that value is forgotten. The rest are
   * still read and saved with the session, so a release that forgets more is mended here alone.
   */
  readonly forgets: readonly string[]
  /** Its options that take a value, and those among them that take a list (`nonSession`). */
  readonly takesValue: readonly string[]
  readonly takesMany: readonly string[]
  /** Its print flags: such a run is no session to resume, and keeps nothing. */
  readonly print: readonly string[]
  /** Whether a kept word, as a resume gives it, sets the model or the effort. */
  readonly sets: (flag: string, value: string | undefined) => "model" | "effort" | undefined
}

/**
 * What a kept value may hold. A resume's words are joined with spaces into the command the
 * person's shell runs, under any shell (sh, zsh, fish, PowerShell, cmd), none of whose
 * quoting is the others': so only characters every one reads as themselves. A model such as
 * `opus[1m]`, which a glob would read, is not kept, nor a value with a comma, which PowerShell
 * splits into two arguments.
 */
const plain = /^[A-Za-z0-9_][A-Za-z0-9_.:@+=/-]{0,199}$/

/** Whether a value, as a model or an effort, is one a launch and its resume both carry whole. */
export const keptWhole = (value: string): boolean => plain.test(value)

const usable = (value: string | undefined): value is string =>
  value !== undefined && plain.test(value)

/** An option's name and the value written with it (`--model=x`), as the harness reads them. */
const split = (word: string, flags: KeptFlags): { name: string; inline?: string } => {
  if (word.startsWith("--")) {
    const at = word.indexOf("=")
    return at < 0 ? { name: word } : { name: word.slice(0, at), inline: word.slice(at + 1) }
  }
  if (!word.startsWith("-") || word.length === 1) return { name: word }
  const at = word.indexOf("=")
  const whole = at < 0 ? word : word.slice(0, at)
  const inline = at < 0 ? undefined : word.slice(at + 1)
  // Go's `flag`: `-model x` is `--model x`.
  if (flags.oneDash && whole.length > 2) return { name: `-${whole}`, ...(inline && { inline }) }
  // A short option with its value attached (`-mgpt-5`), as clap reads it.
  const short = whole.slice(0, 2)
  if (whole.length > 2 && (flags.takesValue.includes(short) || short in flags.valued))
    return { name: short, inline: word.slice(2).replace(/^=/, "") }
  return { name: whole, ...(inline !== undefined && { inline }) }
}

/**
 * The flags of a launch to carry over, from the words after the program, as words a resume
 * can give: each flag spelled as the harness does and its value after it, once per flag
 * (the last one given wins, as it does for the harness). None for a print run.
 */
export const keptFlags = (argv: readonly string[], flags: KeptFlags): readonly string[] => {
  const kept = new Map<string, readonly string[]>()
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index]!
    if (word === "--") break
    if (!word.startsWith("-") || word === "-" || flags.shimmed?.includes(word)) continue
    const { name, inline } = split(word, flags)
    if (flags.print.includes(name)) return []
    const give = flags.valued[name]
    const bare = flags.bare[name]
    const texted = flags.texts?.[name]
    const config = flags.config?.options.includes(name)
    const value = (): string | undefined => {
      if (inline !== undefined) return inline
      index += 1
      return argv[index]
    }
    if (texted !== undefined) {
      const values = [value()]
      if (inline === undefined && flags.takesMany.includes(name))
        while (index + 1 < argv.length && !/^-./.test(argv[index + 1]!)) values.push(argv[++index])
      // Each given again on its own, keyed by its value, so a repeated flag keeps every one.
      for (const one of values)
        if (one !== undefined && shellSafe(one)) kept.set(`${texted}\0${one}`, [texted, one])
    } else if (give !== undefined) {
      const text = value()
      if (usable(text)) kept.set(give, [give, text])
    } else if (bare !== undefined) {
      // A Go boolean may be written `--sandbox=false`.
      if (inline === undefined || /^(?:true|1)$/i.test(inline)) kept.set(bare, [bare])
      else kept.delete(bare)
    } else if (config) {
      const text = value()
      const key = text?.split("=", 1)[0]
      const other = flags.configTexts
      if (usable(text) && key !== undefined && flags.config!.keys.includes(key))
        kept.set(`config:${key}`, [flags.config!.options[0]!, text])
      else if (
        other &&
        text !== undefined &&
        key &&
        shellSafe(text) &&
        !flags.config!.keys.includes(key) &&
        !other.except.some((one) => (/[._]$/.test(one) ? key.startsWith(one) : key === one))
      )
        kept.set(`config:${key}`, [other.give, text])
    } else if (flags.takesValue.includes(name)) {
      if (inline === undefined) index += 1
      if (!flags.takesMany.includes(name)) continue
      // A lone `-` is a value to both Commander and clap, never an option.
      while (index + 1 < argv.length && !/^-./.test(argv[index + 1]!)) index += 1
    }
  }
  return [...kept.values()].flat()
}

/** Whether the harness forgets a kept flag, with its value, on a bare resume (`forgets`). */
const forgot = (
  flags: Pick<KeptFlags, "forgets">,
  flag: string,
  value: string | undefined,
): boolean =>
  flags.forgets.includes(flag) ||
  (value !== undefined && flags.forgets.includes(`${flag}=${value}`))

/** The kept flags as units: a flag with its value, if it takes one. */
const units = (kept: readonly string[], flags: Pick<KeptFlags, "bare">): string[][] => {
  const bare = new Set(Object.values(flags.bare))
  const found: string[][] = []
  for (let index = 0; index < kept.length; index += 1) {
    const flag = kept[index]!
    const value = bare.has(flag) ? undefined : kept[index + 1]
    const unit = value === undefined ? [flag] : [flag, value]
    index += unit.length - 1
    found.push(unit)
  }
  return found
}

/** The words of `kept` that are one flag with its value, if any, and that the harness forgets. */
export const forgottenUnits = (
  kept: readonly string[],
  flags: Pick<KeptFlags, "bare" | "forgets">,
): readonly (readonly string[])[] =>
  units(kept, flags).filter(([flag, value]) => forgot(flags, flag!, value))

/** Whether `words` give the flag with that value, apart (`--flag value`) or joined (`--flag=value`). */
const gives = (words: readonly string[], flag: string, value: string | undefined): boolean =>
  words.some((word, index) =>
    value === undefined
      ? word === flag
      : (word === flag && words[index + 1] === value) || word === `${flag}=${value}`,
  )

/**
 * The kept words a resume gives beside the `choice` it is asked for: only those the harness
 * forgets, and but for a model or an effort `choice` sets itself, which replace the launch's,
 * and those the resume's own flags (`given`, `open_agent`'s `args`) give again.
 */
export const resumeFlags = (
  kept: readonly string[],
  choice: Choice,
  flags: Pick<KeptFlags, "bare" | "sets" | "forgets">,
  given: readonly string[] = [],
): readonly string[] => resumeUnits(kept, choice, flags, given).flat()

/** The words `resumeFlags` gives, as units: a flag with its value, if it takes one. */
export const resumeUnits = (
  kept: readonly string[],
  choice: Choice,
  flags: Pick<KeptFlags, "bare" | "sets" | "forgets">,
  given: readonly string[] = [],
): readonly (readonly string[])[] =>
  forgottenUnits(kept, flags).filter(([flag, value]) => {
    const sets = flags.sets(flag!, value)
    return !(
      (sets === "model" && choice.model !== undefined) ||
      (sets === "effort" && choice.effort) ||
      gives(given, flag!, value)
    )
  })

/**
 * The model and effort the kept words of a launch set, as a new agent of the same harness would
 * start on them: nothing else is read, so no permission or approval mode comes along. A value
 * that is no effort Novadeck knows is left out, and the last word to set each wins.
 */
export const chosenFlags = (
  kept: readonly string[],
  flags: Pick<KeptFlags, "bare" | "sets" | "config">,
): Choice => {
  let choice: Choice = {}
  for (const [flag, text] of units(kept, flags)) {
    const sets = flags.sets(flag!, text)
    if (sets === undefined || text === undefined) continue
    // A config override (`-c key=value`) holds its value after the key.
    const value = flag === flags.config?.options[0] ? text.slice(text.indexOf("=") + 1) : text
    const effort = efforts.find((known) => known === value)
    if (sets === "model") choice = { ...choice, model: value }
    else if (effort !== undefined) choice = { ...choice, effort }
  }
  return choice
}
