// The shell new terminals start in, which Preferences > Terminal picks: the system's, or one of
// those the runner says are installed where it runs, each one Novadeck's shell integration starts
// agents in. Open terminals keep theirs; restored ones take the pick.

/** A shell new terminals may start in, by the runner's id for it. */
export type TerminalShell = "system" | "bash" | "zsh" | "fish" | "pwsh" | "powershell" | "cmd"

/** A shell other than the system's. */
export type PickedShell = Exclude<TerminalShell, "system">

/**
 * What the runner offers: its system shell's name (its program's, as "zsh" or "cmd"), and the
 * other shells installed there, in the order Preferences lists them.
 */
export type TerminalShells = {
  readonly system: string
  readonly offered: readonly PickedShell[]
}

/** The name each shell goes by in Preferences. */
export const shellNames: Readonly<Record<PickedShell, string>> = {
  bash: "bash",
  zsh: "zsh",
  fish: "fish",
  pwsh: "PowerShell 7",
  powershell: "Windows PowerShell",
  cmd: "Command Prompt",
}

// A shell's name by its id, or a program name as it is (a system shell's, as "sh" or "nu", or a
// shell a later runner offers that this UI has no name for).
const nameOf = (program: string): string =>
  Object.hasOwn(shellNames, program) ? shellNames[program as PickedShell] : program

/** One choice of the picker: its value, and the words it shows. */
export type ShellChoice = { readonly value: TerminalShell; readonly label: string }

/**
 * The picker's choices, the system shell first, then the others installed: the system shell's own
 * program isn't listed again, unless it's the one picked. A picked shell that isn't installed any
 * more stays listed, marked so, as new terminals start the system's meanwhile.
 */
export const shellChoices = (
  shells: TerminalShells,
  picked: TerminalShell,
): readonly ShellChoice[] => [
  { value: "system", label: `System shell (${nameOf(shells.system)})` },
  ...shells.offered
    .filter((id) => id !== shells.system || id === picked)
    .map((id) => ({ value: id, label: nameOf(id) })),
  ...(missingShell(shells, picked)
    ? [{ value: picked, label: `${nameOf(picked)} (not installed)` }]
    : []),
]

/** Whether the picked shell isn't installed where the runner runs: new terminals start the system's. */
export const missingShell = (shells: TerminalShells, picked: TerminalShell): boolean =>
  picked !== "system" && !shells.offered.includes(picked)

/** What the picker's row says: what it does, or, for a picked shell that's gone, what happens instead. */
export const shellDescription = (shells: TerminalShells, picked: TerminalShell): string =>
  missingShell(shells, picked)
    ? `${nameOf(picked)} isn't installed on the computer your terminals run on, so new terminals start the system shell. Install it there, or pick another.`
    : "New terminals start in this shell, and so do agents in them. Open terminals keep theirs."
