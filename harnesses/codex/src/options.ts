/**
 * Codex's options that take a value, as its `--help` lists them (0.164.0 to 0.178.0), and those
 * among them that take a list: what tells an option's value from a word of its own, as Novadeck
 * reads a launch (`nonSession` in `index.ts`) and its shims find the subcommand (`shim.ts`).
 */
export const takesValue = [
  "-c",
  "--config",
  "--enable",
  "--disable",
  "--remote",
  "--remote-auth-token-env",
  "-i",
  "--image",
  "-m",
  "--model",
  "--local-provider",
  "-p",
  "--profile",
  "-s",
  "--sandbox",
  "-C",
  "--cd",
  "--add-dir",
  "-a",
  "--ask-for-approval",
]

/** Of `takesValue`, those that take a list: each word after them up to the next option. */
export const takesMany = ["-i", "--image"]
