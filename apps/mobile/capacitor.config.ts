import type { CapacitorConfig } from "@capacitor/cli"

// The app's identity and what its own web view may do. There is no `server` here on purpose:
// the shell loads from the binary alone (no `url`), and its web view navigates nowhere (no
// `allowNavigation`). src/config.test.ts holds each line.
const config: CapacitorConfig = {
  appId: "dev.novadeck.app",
  appName: "Novadeck",
  webDir: "dist",
  // Never a bridge call in a device log: a log outlives the app's own care.
  loggingBehavior: "none",
  ios: {
    // With app-bound domains declared (Info.plist), a web view keeps its bridge only by
    // limiting itself to them.
    limitsNavigationsToAppBoundDomains: true,
  },
}

export default config
