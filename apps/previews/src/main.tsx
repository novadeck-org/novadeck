// First, so its `@layer` order statement leads the bundle.
import "@novadeck/ui/styles.css"
import type { Backend, BackendSelection } from "@novadeck/core/port"
import { createBootRehearsals } from "@novadeck/demo-debug/boot-rehearsal"
import { demoPage } from "@novadeck/demo-debug/page"
import { App, type WorkspacePanel } from "@novadeck/ui/app/App"
import { start } from "@novadeck/ui/entries/start"
import { PageGate } from "@novadeck/ui/page/PageGate"
import { pageTheme } from "@novadeck/ui/theme/source"

import { sharedLoad } from "./load"

// The content preview (`pnpm dev:previews`): the demo with its debug panel, both loaded with
// the connection instead of the entry point, as the desktop app loads a runner's client.
const rehearsals = createBootRehearsals()

// The panel isn't part of what a backend offers, so the selection that made the backend
// hands it to the app, once the demo has loaded.
let panelOf: ((backend: Backend) => WorkspacePanel | undefined) | undefined

// One connection for every attempt, as it remembers the variant and what the panel armed.
// Attempts at once share its load; one that failed is tried again by the next.
const load = sharedLoad(() =>
  import("@novadeck/demo-debug/connect").then(({ connectDemo, debugPanelOf }) => {
    panelOf = debugPanelOf
    return connectDemo(rehearsals, pageTheme)
  }),
)

const demo: BackendSelection = {
  connect: async (signal, progress) => (await load())(signal, progress),
  reboots: rehearsals.reboots,
}

// Behind the sign-in screen a runner's page shows a browser, which the debug panel's Sign-in page
// group brings up.
start(
  <PageGate
    page={demoPage}
    session={demoPage.session}
    app={() => <App selection={demo} panel={(backend) => panelOf?.(backend)} />}
  />,
)
