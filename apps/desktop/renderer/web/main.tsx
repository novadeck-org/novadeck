// First, so its `@layer` order statement leads the bundle.
import "@novadeck/ui/styles.css"
import type { BackendSelection } from "@novadeck/core/port"
import { App } from "@novadeck/ui/app/App"
import { pageTheme } from "@novadeck/ui/app/page-theme"
import { start } from "@novadeck/ui/entries/start"
import { PageGate } from "@novadeck/ui/page/PageGate"
import { readPreferences, writePreferences } from "@novadeck/ui/preferences/preferences-storage"

// The app in a browser. Built with a runner's address and token (`pnpm dev:web`), it reaches that
// runner as its owner. Otherwise it is the page a runner serves (architecture/multi-runner-frontend.md,
// "Step 3b"): it signs in to that runner as a device, by a sign-in link or code, and follows every
// machine the runner links to as a device of each. The runner client and the terminal emulator
// load with the connection instead of the entry point.

const owner = (): BackendSelection => ({
  connect: async (signal, progress) => {
    const { connectRunnerBackend, webTransport } = await import("@novadeck/runner-adapter")
    return connectRunnerBackend(signal, progress, { transport: webTransport, theme: pageTheme })
  },
})

const served = async (): Promise<void> => {
  // A runner serves this page only while the person's Machines switch is on, which their runner's
  // preferences then say. A browser that hasn't heard it yet starts with it on, so the app follows
  // the machines from the start rather than stop and start again once it hears.
  const kept = readPreferences()
  if (!kept.machines) writePreferences({ ...kept, machines: true })
  const { servedUpdates, startPage } = await import("@novadeck/runner-adapter/page")
  const { page, machines } = startPage()
  const selection: BackendSelection = {
    connect: async (signal, progress) => {
      const { connectRunnerBackend } = await import("@novadeck/runner-adapter")
      return connectRunnerBackend(signal, progress, {
        connect: page.connect,
        theme: pageTheme,
        updates: servedUpdates,
        // The runner serves the page only while the Machines switch is on: it follows them.
        machines: machines(async () => true),
      })
    },
  }
  start(<PageGate page={page} session={page.session} app={() => <App selection={selection} />} />)
}

if (import.meta.env.VITE_NOVADECK_RUNNER_TOKEN) start(<App selection={owner()} />)
else void served()
