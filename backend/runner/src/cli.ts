import { loadEnvFile } from "node:process"

import { forgetSettings, readConfig } from "./config.js"
import { endOnSignals, superviseRunner } from "./lifecycle.js"
import { linkCommands, runLinkCommand } from "./link-command.js"
import { RunnerLockedError } from "./runner-lock.js"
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
  let server: Awaited<ReturnType<typeof startServer>>
  try {
    server = await startServer(config)
  } catch (error) {
    // Another runner holds the data folder: said plainly, rather than as a crash.
    if (!(error instanceof RunnerLockedError)) throw error
    console.error(error.message)
    process.exitCode = 1
    return
  }

  // A system stop (systemd, Docker) or Ctrl+C saves every terminal, then ends the shells, as
  // quitting the desktop app does; a second one a moment later exits at once. Heard before the
  // runner says it listens, as whoever reads that line may stop it at once.
  endOnSignals(superviseRunner({ runner: server, exit: (code) => process.exit(code) }), {
    heard: (signal) => console.log(`Novadeck runner stopping (${signal}): saving terminals.`),
  })

  console.log(`Novadeck runner listening at ${server.origin}`)
  if (!process.env.NOVADECK_TOKEN) {
    console.log("Terminal API disabled. Set NOVADECK_TOKEN to enable authenticated access.")
  }
}

// `invite`, `join`, `sign-in`, `sign-ins`, `sign-out` and `tunnel` ask the runner already
// running here, and exit. By the exit code rather than process.exit, which would cut off what
// they said into a pipe, written later.
const [command] = process.argv.slice(2)
if ((linkCommands as readonly (string | undefined)[]).includes(command)) {
  process.exitCode = await runLinkCommand(process.argv.slice(2), readConfig(), (line) =>
    console.log(line),
  )
} else await serve()
