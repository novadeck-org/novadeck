import { loadEnvFile } from "node:process"

import { forgetSettings, readConfig } from "./config.js"
import { endOnSignals, superviseRunner } from "./lifecycle.js"
import { linkCommands, runLinkCommand } from "./link-command.js"
import { startServer } from "./server.js"

try {
  loadEnvFile()
} catch (error: unknown) {
  if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
}

const serve = async (): Promise<void> => {
  const config = readConfig()
  // Read once, then kept from the shells and agents the runner starts.
  forgetSettings(process.env)
  const server = await startServer(config)

  console.log(`Novadeck runner listening at ${server.origin}`)
  if (!process.env.NOVADECK_TOKEN) {
    console.log("Terminal API disabled. Set NOVADECK_TOKEN to enable authenticated access.")
  }

  // A system stop (systemd, Docker) or Ctrl+C saves every terminal, then ends the shells, as
  // quitting the desktop app does; a second one a moment later exits at once.
  endOnSignals(superviseRunner({ runner: server, exit: (code) => process.exit(code) }), {
    heard: (signal) => console.log(`Novadeck runner stopping (${signal}): saving terminals.`),
  })
}

// `invite`, `join` and `sign-in` ask the runner already running here, and exit. By the exit code
// rather than process.exit, which would cut off what they said into a pipe, written later.
const [command] = process.argv.slice(2)
if ((linkCommands as readonly (string | undefined)[]).includes(command)) {
  process.exitCode = await runLinkCommand(process.argv.slice(2), readConfig(), (line) =>
    console.log(line),
  )
} else await serve()
