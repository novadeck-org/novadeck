import type { PageState, SignInClosed } from "@novadeck/core/page"
import type { ConnectFailure } from "@novadeck/core/port"
import { demoPage } from "@novadeck/demo/page"

import { bootFailures, failureKey } from "./boot-failures"
import type { DemoLaunch, DemoShell } from "./debug-demo"
import { keepAwakeGroup } from "./desktop/keep-awake"
import { sampleFix } from "./desktop/sandbox"
import { iconGuidesGroup } from "./icon-guides"
import { paneTurnsGroup } from "./pane-turns"
import type { DemoActionGroup, DemoStates } from "./types"

// How each boot failure reads in the panel: a label, and what happens after it.
const failureCopy: Record<ConnectFailure["kind"], { label: string; hint: string }> = {
  transient: { label: "Transient", hint: "splash retries and connects" },
  unauthorized: { label: "Unauthorized", hint: "Retry connects" },
  unknown: { label: "Unknown error", hint: "Retry connects" },
  incompatible: { label: "Older runner", hint: "Quit only; says to update the runner" },
  outdated: {
    label: "Newer workspace",
    hint: "Quit only; names the newer Novadeck",
  },
}

// An app older than its runner reads two ways: a page reloads, the desktop app quits; and a
// device refused as signed out reads apart from one never let in.
const copyOf = (failure: ConnectFailure): { label: string; hint: string } =>
  failure.revoked
    ? { label: "Device signed out", hint: "Retry asks again; says the owner can let it in" }
    : failure.update !== "app"
      ? failureCopy[failure.kind]
      : failure.reload
        ? { label: "Older page", hint: "Reload only; loads the runner's newer page" }
        : { label: "Older app", hint: "Quit only; says to update this app" }

// The sign-in screen a runner's page shows a browser before the app (Experimental Machines), by
// its states: in the previews, the page's gate shows it in place of the demo. A phone's page
// signed in shows the app, over the tunnel.
const signInStates: readonly {
  readonly state: PageState
  readonly closed?: SignInClosed
  // A phone's page over the tunnel, rather than a browser's on a server.
  readonly tunnel?: boolean
  // Over the tunnel: signed out while its computer couldn't be told.
  readonly unheard?: boolean
  // Over the tunnel, at Can't reach: the last try's connection didn't check out.
  readonly unchecked?: boolean
  readonly label: string
  readonly hint: string
}[] = [
  {
    state: "needs-sign-in",
    label: "Needs sign-in",
    hint: "The code field and Sign in, and two ways to get a code",
  },
  {
    state: "checking",
    label: "Checking",
    hint: "Connecting, as at start or after a reconnect: a running line and no code field",
  },
  {
    state: "signing-in",
    label: "Signing in",
    hint: "Signing in, the code kept, a running line and nothing to press",
  },
  {
    state: "code-refused",
    label: "Code refused",
    hint: "Says the code didn't work, under the field; a code with WRONG in it is refused again",
  },
  {
    state: "signed-out-here",
    label: "Signed out here",
    hint: "Says this browser was signed out, with Sign in again",
  },
  {
    state: "unreachable",
    label: "Can't reach",
    hint: "Says the server can't be reached, with Try now",
  },
  {
    state: "sign-in-closed",
    closed: "off",
    label: "Sign-in closed: Machines off",
    hint: "Says Machines is off on that runner, with Try again",
  },
  {
    state: "sign-in-closed",
    closed: "full",
    label: "Sign-in closed: full",
    hint: "Says the runner has as many browsers as it takes, with Try again",
  },
  {
    state: "needs-sign-in",
    tunnel: true,
    label: "Phone: pair",
    hint: "Over the tunnel: Pair this phone, the code field, and Scan a QR code, which signs in",
  },
  {
    state: "needs-sign-in",
    tunnel: true,
    unheard: true,
    label: "Phone: signed out, not told",
    hint: "Over the tunnel, after Sign out this phone while the computer was away: Pair this phone, and that the computer still lists it until it's signed out there",
  },
  {
    state: "signed-in",
    tunnel: true,
    label: "Phone: signed in",
    hint: "Over the tunnel: the app, whose Preferences > About has This phone (Safari on iPhone), with Sign out this phone, which goes to Pair this phone",
  },
  {
    state: "signing-in",
    tunnel: true,
    label: "Phone: pairing",
    hint: "Over the tunnel: Pairing, the code kept, a running line and nothing to press",
  },
  {
    state: "code-refused",
    tunnel: true,
    label: "Phone: code refused",
    hint: "Over the tunnel: says the code didn't work, under Pair this phone's field",
  },
  {
    state: "checking",
    tunnel: true,
    label: "Phone: waiting",
    hint: "Over the tunnel: Connecting, waiting for your computer",
  },
  {
    state: "signed-out-here",
    tunnel: true,
    label: "Phone: signed out",
    hint: "Over the tunnel: says this phone was signed out, with Pair again",
  },
  {
    state: "unreachable",
    tunnel: true,
    label: "Phone: can't reach",
    hint: "Over the tunnel: Can't reach your computer, with Try now and Sign out this phone",
  },
  {
    state: "unreachable",
    tunnel: true,
    unchecked: true,
    label: "Phone: connection unchecked",
    hint: "Over the tunnel, where the connection didn't check out: says so, with Try now, Scan a new QR code and Sign out this phone",
  },
  {
    state: "sign-in-closed",
    closed: "full",
    tunnel: true,
    label: "Phone: full",
    hint: "Over the tunnel: says your computer has as many devices as it takes, with Try again",
  },
  {
    state: "relay-outdated",
    tunnel: true,
    label: "Phone: relay outdated",
    hint: "Over the tunnel: This relay needs an update, with Reload, which signs in",
  },
  {
    state: "computer-outdated",
    tunnel: true,
    label: "Phone: computer outdated",
    hint: "Over the tunnel: Your computer needs an update, with Reload, which signs in",
  },
]

// The panel's groups for the shell around the demo: how it starts, how it fails to,
// its runner, its sandbox and the guides drawn over it.
export const shellGroups = ({
  launch,
  shell,
  states,
}: {
  readonly launch: DemoLaunch
  readonly shell: DemoShell
  readonly states: DemoStates
}): readonly DemoActionGroup[] => {
  const { rehearsals } = launch
  return [
    {
      section: "App",
      title: "Startup",
      actions: [
        {
          label: "Hold the splash",
          hint: "Until you press Esc",
          reboots: true,
          run: () => rehearsals.rehearse({ hold: true }),
        },
        {
          label: "Slow attach",
          hint: "Terminals attach over ~3\u00a0s",
          reboots: true,
          run: launch.armSlowAttach,
        },
        {
          label: "Welcome dialog",
          hint: "First-run agent setup",
          run: states.openWelcome,
        },
        {
          label: "App error",
          hint: "A view throws: the crash screen, with Reload",
          run: (context) => context.crash(),
        },
        {
          label: "Views fail to load",
          hint: "Each Markdown, plan, data, folder, 3D model and PDF pane, open or opened next, says Couldn't load this view, with Retry, which loads it",
          run: (context) => context.failViewLoads(),
        },
        {
          label: "Relay without the viewer frame",
          hint: "Over the tunnel, a relay too old for this release's viewer frame: each PDF, 3D model and web page pane opened next says This relay needs an update, with Download. Reload to come back",
          run: (context) => context.missViewerFrame(),
        },
      ],
    },
    {
      section: "App",
      title: "Boot failures",
      actions: bootFailures.map((failure) => {
        const { label, hint } = copyOf(failure)
        return {
          label,
          hint: `${failure.code} \u00b7 ${hint}`,
          reboots: true,
          run: () => rehearsals.rehearse({ fail: failureKey(failure) }),
        }
      }),
    },
    {
      section: "App",
      title: "Sign-in page",
      actions: signInStates.map(
        ({ state, closed, tunnel = false, unheard, unchecked, label, hint }) => ({
          label,
          hint:
            state === "signed-in"
              ? `${hint}. Reload to leave the tunnel`
              : `${hint}. The debug panel goes with the app: reload to come back`,
          run: () => {
            demoPage.set(state, closed, tunnel, unheard, unchecked)
            // Signed in afresh, the app starts again, with the backend a phone's page has.
            if (state === "signed-in") demoPage.session.update((count) => count + 1)
          },
        }),
      ),
    },
    {
      section: "App",
      title: "Runner",
      actions: [
        {
          label: "Reconnect (5 s)",
          hint: "Terminals read Reconnecting…, then go on",
          run: () => shell.reconnect(5_000),
        },
        {
          label: "Toggle offline",
          hint: "Terminals read Runner offline until toggled back",
          run: shell.toggleOffline,
        },
        {
          label: "Crash loop",
          hint: "4 crashes: the dialog, then Restart terminals in the footer",
          run: shell.tripCrashLoop,
        },
      ],
    },
    {
      section: "App",
      title: "Sandbox",
      actions: [
        {
          label: "No sandbox",
          hint: "Footer chip; notice with the fix command",
          reboots: true,
          run: () => launch.setSandbox({ sandboxed: false, fix: sampleFix }),
        },
        {
          label: "No sandbox, no fix",
          hint: "Notice explains, no command",
          reboots: true,
          run: () => launch.setSandbox({ sandboxed: false, fix: "" }),
        },
        {
          label: "Sandboxed",
          hint: "No chip",
          reboots: true,
          run: () => launch.setSandbox({ sandboxed: true }),
        },
      ],
    },
    {
      section: "App",
      title: "Screen reader",
      actions: [
        {
          label: "Desktop, reader running",
          hint: "Preferences > Appearance offers Automatic; on it, the terminal in focus keeps a reader's text",
          reboots: true,
          run: () => launch.setScreenReader(true),
        },
        {
          label: "Desktop, no reader",
          hint: "Preferences > Appearance offers Automatic; on it, terminals keep no reader's text",
          reboots: true,
          run: () => launch.setScreenReader(false),
        },
        {
          label: "As in a browser",
          hint: "Nothing tells: Preferences offers On and Off alone, and shows On for Automatic",
          reboots: true,
          run: () => launch.setScreenReader(undefined),
        },
      ],
    },
    {
      section: "App",
      title: "Window controls",
      actions: [
        {
          label: "macOS, in the header",
          hint: "The rail and the sidebar run to the window's top, and the window's close, minimise and zoom buttons sit on them; with the sidebar closed the header runs the width and its start gives way to them; in Zen they hide, and come back while the pointer is in the top-left corner",
          reboots: true,
          run: () => launch.setWindowControls("inset"),
        },
        {
          label: "macOS, full screen",
          hint: "No buttons over the page, as macOS keeps them in the menu bar that slides down: the header starts at its edge",
          reboots: true,
          run: () => launch.setWindowControls("fullScreen"),
        },
        {
          label: "Windows, in the header",
          hint: "The window's caption buttons hold the header's top-right corner, 32px tall as a Windows 11 title bar; the mark, project and views keep to the header's top, Search and Preferences to its bottom, below them; in Zen a strip holds them",
          reboots: true,
          run: () => launch.setWindowControls("caption"),
        },
        {
          label: "Own title bar",
          hint: "As on Linux and in a browser: nothing over the header",
          reboots: true,
          run: () => launch.setWindowControls(undefined),
        },
      ],
    },
    {
      section: "App",
      title: "Agent worktrees",
      actions: [
        {
          label: "Not offered",
          hint: "Preferences > Agents has no Agent worktrees row, as on a runner without the setting; the rail has no Worktrees toggle",
          reboots: true,
          run: () => launch.setWorktrees(false),
        },
        {
          label: "Offered",
          hint: "Preferences > Agents shows the Agent worktrees row on, and the rail has the Worktrees toggle",
          reboots: true,
          run: () => launch.setWorktrees(true),
        },
      ],
    },
    keepAwakeGroup,
    iconGuidesGroup,
    paneTurnsGroup,
  ]
}
