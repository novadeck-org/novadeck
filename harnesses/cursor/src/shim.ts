import type { KeptFlags } from "@novadeck/harness-core/kept-flags"

export const print: readonly string[] = ["-p", "--single"]

/** Subcommands that do not start an interactive agent session (`agent --help`). */
export const commands = [
  "plugin",
  "sessions",
  "memory",
  "usage",
  "export",
  "trace",
  "persist",
  "help",
  "generate-rule",
]

export const valued = [
  "-m",
  "--model",
  "-r",
  "--resume",
  "-c",
  "--continue",
  "-s",
  "--session-id",
  "--cwd",
  "--agent",
  "-p",
  "--single",
  "--prompt-file",
  "--system-prompt",
  "--system-prompt-file",
  "--append-system-prompt",
]

export const info = ["-h", "--help", "-V", "--version", "version"]

export const kept: KeptFlags = {
  valued: {
    "-m": "--model",
    "--model": "--model",
    "-s": "--session-id",
    "--session-id": "--session-id",
  },
  forgets: [],
  bare: {
    "-c": "--continue",
    "--continue": "--continue",
    "--fork-session": "--fork-session",
    "--always-approve": "--always-approve",
    "--no-plan": "--no-plan",
    "--no-subagents": "--no-subagents",
    "--append-system-prompt": "--append-system-prompt",
  },
  takesValue: valued,
  takesMany: [],
  print,
  sets: (flag) => (flag === "--model" || flag === "-m" ? "model" : undefined),
}