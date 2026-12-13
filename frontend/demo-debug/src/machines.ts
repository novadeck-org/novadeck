import type { Machine } from "@novadeck/core/machines"
import type { Backend } from "@novadeck/core/port"
import {
  demoBrowsers,
  demoDoors,
  demoGpuBox,
  demoLaptop,
  demoPhone,
  demoPoolRunners,
  type DemoPoolScene,
  demoTunnelOff,
  demoTunnelOn,
  demoVps,
  demoVpsMachine,
  isDemoMachineLinks,
  isDemoMachines,
} from "@novadeck/demo/machines"
import { demoServerBehind, isDemoServerUpdates } from "@novadeck/demo/server-update"

import { sessionTarget } from "./terminals"
import type { DemoActionContext, DemoActionGroup } from "./types"

const vps = demoVpsMachine
const gpuBox = demoGpuBox
// Machines are Experimental: what the group shows needs Experimental and its Machines switch on.
const shown = "With Experimental and Machines on, "

// The panel's groups for other machines: those a terminal can run on, and the linked runners.
export const machinesGroups = (
  backend: Partial<Pick<Backend, "machines" | "machineLinks" | "serverUpdates">>,
): readonly DemoActionGroup[] => [
  ...otherMachinesGroups(backend),
  ...linkedMachinesGroups(backend),
  ...sharingGroups(backend),
  ...serverGroups(backend),
  ...tunnelGroups(backend),
]

// Each scene drives the same calls as the runner, so dialogs can be opened and confirmed.
const sharingGroups = (
  backend: Partial<Pick<Backend, "machines" | "machineLinks" | "serverUpdates">>,
): readonly DemoActionGroup[] => {
  const links = isDemoMachineLinks(backend.machineLinks) ? backend.machineLinks : undefined
  if (!links) return []
  const machines = isDemoMachines(backend.machines) ? backend.machines : undefined
  const servers = isDemoServerUpdates(backend.serverUpdates) ? backend.serverUpdates : undefined
  const scenes: readonly { scene: DemoPoolScene; label: string; hint: string }[] = [
    {
      scene: "healthy",
      label: "Healthy direct and indirect list",
      hint: "laptop lists server and vps directly, plus home-pc through server; healthy rows have no phone warning",
    },
    {
      scene: "join-here",
      label: "Join: this machine has phones",
      hint: "Acting as vps, paste any invite into Link a machine and press Join: review laptop, server and home-pc, and the 2 phones that pair again",
    },
    {
      scene: "join-there",
      label: "Join: invited machine has phones",
      hint: "On laptop, paste any invite and press Join: review vps joining these machines, and vps's 2 phones that pair again",
    },
    {
      scene: "outdated",
      label: "Machine needs an update",
      hint: "vps's warning says to update Novadeck there, alongside Update now",
    },
    {
      scene: "exceptions",
      label: "All sharing exceptions",
      hint: "Shows a waiting row blocked by home-pc, indirect outdated home-pc, an insecure link, a full address, a separate phone group, an old relay, a conflict, an excluded link, the member limit and a full admission queue",
    },
    {
      scene: "pending",
      label: "Confirmation waiting",
      hint: "vps has 2 phones of its own; its Confirm… action opens the join review and confirmation clears the waiting line",
    },
    {
      scene: "remove",
      label: "Remove an indirect machine",
      hint: "Press Remove on home-pc to review its removal from every machine, including server, then confirm to remove its row",
    },
    {
      scene: "split",
      label: "Remove splits both sides",
      hint: "Press Remove on server: server and home-pc keep their phones, laptop and vps pair 3 phones again; confirming leaves laptop and vps",
    },
    {
      scene: "forget",
      label: "Forget: Leave out and away",
      hint: "Press Forget every phone: home-pc is away; check Leave out on vps, review who stays and who is unlinked, then forget to rotate and remove those rows",
    },
  ]
  return [
    {
      section: "App",
      title: "Machine sharing",
      actions: scenes.map(({ scene, label, hint }) => ({
        label,
        hint: `Preferences > Machines: ${hint}.`,
        run: () => {
          links.setPoolScene(scene)
          if (machines) {
            const view = links.pool!.getSnapshot()!
            machines.set(
              [view.self, ...view.members.map((member) => member.runner)].map((runner) => ({
                ...runner,
                word: runner.name,
                state: "connected" as const,
              })),
            )
          }
          if (servers) {
            servers.setOutcome({ kind: "ok" })
            servers.setLinked(
              scene === "outdated" ? { [demoPoolRunners.vps.id]: demoServerBehind } : {},
            )
          }
        },
      })),
    },
  ]
}

// The panel's Servers group: a Novadeck server's update (architecture/server-update.md), on the
// server's own page ("This server", as if this app were served by one) and on a linked server's
// row, in each state the server tells. Update now walks the steps, then restarts it.
const serverGroups = (
  backend: Partial<Pick<Backend, "machineLinks" | "serverUpdates">>,
): readonly DemoActionGroup[] => {
  const links = isDemoMachineLinks(backend.machineLinks) ? backend.machineLinks : undefined
  const servers = isDemoServerUpdates(backend.serverUpdates) ? backend.serverUpdates : undefined
  if (!links || !servers) return []
  const here = (label: string, hint: string, update: typeof demoServerBehind | null) => ({
    label: `This server: ${label}`,
    hint: `${shown}Preferences > Machines > This server ${hint}`,
    run: () => {
      servers.setOutcome({ kind: "ok" })
      servers.setHere(update)
    },
  })
  const vpsServer = (
    label: string,
    hint: string,
    update: typeof demoServerBehind,
    state: (typeof demoVps)["state"] = "connected",
  ) => ({
    label: `vps: ${label}`,
    hint: `${shown}vps's row in Preferences > Machines ${hint}`,
    run: () => {
      servers.setOutcome({ kind: "ok" })
      links.set([{ ...demoVps, state }])
      servers.setLinked({ [demoVps.id]: update })
    },
  })
  const outcome = (
    label: string,
    hint: string,
    next: Parameters<typeof servers.setOutcome>[0],
  ) => ({
    label,
    hint,
    run: () => servers.setOutcome(next),
  })
  return [
    {
      section: "App",
      title: "Servers",
      actions: [
        here(
          "update available",
          'says "Update available" (1.21.4 is out on stable, This server runs 1.21.2) with Update now, which walks Downloading, Checking the download, Installing and Restarting, then "Updated to 1.21.4"',
          demoServerBehind,
        ),
        here("up to date", 'says "Runs 1.21.4, the newest on stable."', {
          ...demoServerBehind,
          version: "1.21.4",
          newest: "1.21.4",
          available: false,
        }),
        here(
          "check failed",
          "says \"Runs 1.21.2. Couldn't check for a newer one. Couldn't reach github.com.\"",
          {
            ...demoServerBehind,
            newest: null,
            available: false,
            checkFailed: "couldn't reach github.com",
          },
        ),
        here(
          "started by hand",
          'says "1.21.4 is out on stable. This server runs 1.21.2 outside its service. Update it there with novadeck-server update." with no Update now',
          { ...demoServerBehind, blocked: true },
        ),
        here(
          "downloading",
          'shows "Updating to 1.21.4" over "Downloading." with a spinner, as when another device started it',
          { ...demoServerBehind, running: { step: "downloading", to: "1.21.4" } },
        ),
        here("not a server", "is gone, as on a desktop app's own runner", null),
        vpsServer(
          "update available",
          'adds "Update available" and Update now; while it restarts the row says "Connecting" and "Restarting", then "Updated to 1.21.4"',
          demoServerBehind,
        ),
        vpsServer(
          "prerelease, up to date",
          'adds "Runs 1.22.0-beta.3, the newest on the prerelease channel."',
          {
            ...demoServerBehind,
            channel: "prerelease",
            version: "1.22.0-beta.3",
            newest: "1.22.0-beta.3",
            available: false,
          },
        ),
        vpsServer(
          "prerelease available",
          'adds "Update available" over "1.22.0-beta.4 is out on the prerelease channel. vps runs 1.22.0-beta.3." with Update now',
          {
            ...demoServerBehind,
            channel: "prerelease",
            version: "1.22.0-beta.3",
            newest: "1.22.0-beta.4",
          },
        ),
        vpsServer(
          "updating from another device",
          'shows "Updating to 1.21.4" over "Checking the download." with a spinner, nothing pressed here',
          { ...demoServerBehind, running: { step: "verifying", to: "1.21.4" } },
        ),
        vpsServer(
          "away, update available",
          'says "Update now works once vps is connected." with Update now greyed',
          demoServerBehind,
          "unreachable",
        ),
        vpsServer(
          "away while restarting",
          'shows "Restarting" with a spinner, as last heard; after 3 minutes away it says "Not back yet" with the journalctl command',
          { ...demoServerBehind, running: { step: "restarting", to: "1.21.4" } },
          "unreachable",
        ),
        outcome(
          "Next update: fails its check",
          'The next Update now stops at "Checking the download." and says "Couldn\'t update to 1.21.4" over "The download\'s checksum didn\'t match. vps still runs 1.21.2." with Try again',
          { kind: "fails", words: "the download's checksum didn't match" },
        ),
        outcome(
          "Next update: refused",
          'The next Update now says "No release of 1.21.4 ships the server yet. Try again later." under the row, and nothing starts',
          { kind: "refused", words: "No release of 1.21.4 ships the server yet. Try again later." },
        ),
        outcome(
          "Next update: fails before its version",
          'The next Update now shows "Updating" over "Starting.", then "Couldn\'t update" over "GitHub answered 403. vps still runs 1.21.2." with Try again',
          { kind: "fails-early", words: "GitHub answered 403" },
        ),
        outcome(
          "Next update: nothing newer after all",
          'The next Update now shows "Updating" over "Starting.", then "Nothing newer after all" over "vps runs 1.21.2, the newest on stable."',
          { kind: "nothing-newer" },
        ),
        outcome(
          "Next update: never back",
          'The next Update now restarts vps and it stays away: after 3 minutes its row says "Not back yet" with the journalctl command',
          { kind: "stays-away" },
        ),
      ],
    },
  ]
}

// Where the hints point: the tunnel's section, behind Experimental Machines.
const anywhere = "Preferences > Machines > From anywhere"
const ownRelay = "https://relay.example.com"

// The panel's From anywhere group: this computer's tunnel, a phone reaching it through a relay
// (architecture/tunnel-phase4.md), in each state the runner tells.
const tunnelGroups = (
  backend: Partial<Pick<Backend, "machines" | "machineLinks">>,
): readonly DemoActionGroup[] => {
  const links = isDemoMachineLinks(backend.machineLinks) ? backend.machineLinks : undefined
  const machines = isDemoMachines(backend.machines) ? backend.machines : undefined
  if (!links) return []
  const { tunnel } = links
  const off = { ...demoTunnelOn, connected: false, relayState: "unknown" as const }
  const own = {
    ...demoTunnelOn,
    relay: ownRelay,
    relayAddress: ownRelay,
    mode: "owner" as const,
    binding: "this" as const,
    secret: true,
    origin: ownRelay,
  }
  return [
    {
      section: "App",
      title: "From anywhere",
      actions: [
        {
          label: "Tunnel: off",
          hint: `${anywhere}: the switch is off, Relay offers Novadeck's ("at novadeck.link") or My own; no Forget every phone until it was first on`,
          run: () => tunnel.setTunnel(demoTunnelOff),
        },
        {
          label: "Tunnel: connected, 2 phones",
          hint: `${anywhere}: "Connected. Your phones reach this computer through Novadeck's relay.", Pair a phone, and Forget every phone (its confirm counts 2 phones)`,
          run: () => {
            tunnel.setTunnelFailure(null)
            tunnel.setTunnel(demoTunnelOn)
          },
        },
        {
          label: "Tunnel: library missing",
          hint: `${anywhere}: the switch is greyed, and the line under it says this build can't open the tunnel; no relay choice`,
          run: () =>
            tunnel.setTunnel({ ...demoTunnelOff, library: "missing", reason: "no-library" }),
        },
        {
          label: "Tunnel: reconnecting",
          hint: `${anywhere}: "Reconnecting to the relay.", no Pair a phone`,
          run: () => tunnel.setTunnel({ ...off, reason: "reconnecting" }),
        },
        {
          label: "Tunnel: can't reach the relay",
          hint: `${anywhere}: "Can't reach the relay. Novadeck keeps trying."`,
          run: () => tunnel.setTunnel({ ...off, reason: "unreachable" }),
        },
        {
          label: "Tunnel: relay paused",
          hint: `${anywhere}: connected, but "The relay is paused: phones can't reach this computer through it for now." in the warning ink, and no Pair a phone`,
          run: () => tunnel.setTunnel({ ...demoTunnelOn, relayState: "paused", reason: "paused" }),
        },
        {
          label: "Tunnel: relay takes no new addresses",
          hint: `${anywhere}: "The relay takes no new addresses for now. Novadeck tries again in an hour.", no Pair a phone`,
          run: () => tunnel.setTunnel({ ...off, reason: "full" }),
        },
        {
          label: "Tunnel: address full",
          hint: `${anywhere}: "This address has no room for another computer. Novadeck tries again in an hour.", no Pair a phone`,
          run: () => tunnel.setTunnel({ ...off, reason: "slot-full" }),
        },
        {
          label: "Tunnel: older relay, awaiting admission",
          hint: `${anywhere}: the relay needs an update before pairing over r1`,
          run: () =>
            tunnel.setTunnel({
              ...demoTunnelOn,
              connected: false,
              relayProtocol: "r1",
              reason: "update-relay",
            }),
        },
        {
          label: "Tunnel: unknown relay protocol",
          hint: `${anywhere}: says the relay needs an update, no Pair a phone`,
          run: () => tunnel.setTunnel({ ...off, relayProtocol: "unknown" }),
        },
        {
          label: "Tunnel: relay needs an update",
          hint: `${anywhere}: "Novadeck's relay needs an update. Phones pair again once it has one."`,
          run: () => tunnel.setTunnel({ ...off, reason: "update-relay" }),
        },
        {
          label: "Tunnel: Novadeck needs an update",
          hint: `${anywhere}: "Update Novadeck to pair phones through this relay."`,
          run: () => tunnel.setTunnel({ ...off, reason: "update-novadeck" }),
        },
        {
          label: "Tunnel: clock off",
          hint: `${anywhere}: says this computer's clock is off from the relay's`,
          run: () => tunnel.setTunnel({ ...off, reason: "clock" }),
        },
        {
          label: "Tunnel: own relay, connected",
          hint: `${anywhere}: My own is picked, with relay.example.com and "Kept" in the secret field; the promise beside a code says the relay is yours`,
          run: () => tunnel.setTunnel(own),
        },
        {
          label: "Tunnel: own relay, finish setting up",
          hint: `${anywhere}: My own with no secret kept: "Your relay isn't set up yet. Set its secret there, then the same one below."`,
          run: () =>
            tunnel.setTunnel({
              ...own,
              connected: false,
              secret: false,
              relayState: "unconfigured",
              reason: "unconfigured",
            }),
        },
        {
          label: "Tunnel: own relay serves another computer",
          hint: `${anywhere}: says the relay serves another computer, with Take over, which asks first and then connects`,
          run: () =>
            tunnel.setTunnel({
              ...own,
              connected: false,
              binding: "other",
              reason: "other-computer",
            }),
        },
        {
          label: "Tunnel: a phone pairs",
          hint: `With a code shown (Pair a phone), the code goes away and the section says "Paired. It's with your browsers below."; Forget every phone's confirm counts one more`,
          run: () => tunnel.pairPhone(),
        },
        {
          label: "Tunnel: next call fails",
          hint: `The next switch, code, relay change or forget fails, saying "Novadeck can't reach the relay." under the section`,
          run: () => tunnel.setTunnelFailure("Novadeck can't reach the relay."),
        },
        ...(machines
          ? [
              {
                label: "Browsers: a phone paired over the relay",
                hint: 'Browsers lists "Safari on iPhone" with a phone icon, "paired with … over the relay", beside the browsers signed in elsewhere',
                run: () => {
                  tunnel.setTunnel(demoTunnelOn)
                  machines.setBrowsers([...demoBrowsers, demoPhone])
                },
              },
            ]
          : []),
      ],
    },
  ]
}

// The panel's Linked machines group: the runners this one is linked to, as Preferences >
// Machines lists them once Experimental and its Machines switch are on.
const linkedMachinesGroups = (
  backend: Partial<Pick<Backend, "machines" | "machineLinks">>,
): readonly DemoActionGroup[] => {
  const links = isDemoMachineLinks(backend.machineLinks) ? backend.machineLinks : undefined
  const machines = isDemoMachines(backend.machines) ? backend.machines : undefined
  if (!links) return []
  // Whether the browsers' actions fail, and new codes run out at once: each action flips its own.
  let failing = false
  let spent = false
  return [
    {
      section: "App",
      title: "Linked machines",
      actions: [
        {
          label: "vps linked",
          hint: 'Preferences > Machines (Experimental, Machines on) lists vps: "Connected · Dialled at wss://vps.example/api/link"',
          run: () => links.set([demoVps]),
        },
        {
          label: "vps can't be reached, 3 messages waiting",
          hint: "vps's row says \"Can't be reached · 3 messages waiting · Dialled at …\": messages this runner's agents sent its agents, kept until it accepts them",
          run: () => links.set([{ ...demoVps, state: "unreachable", waiting: 3 }]),
        },
        {
          label: "No linked machines",
          hint: 'Preferences > Machines says "No machine is linked yet."',
          run: () => links.set([]),
        },
        {
          label: "This computer: reachable",
          hint: 'Preferences > Machines > This computer is on: "On. Others open https://laptop.tailnet.ts.net/", and Sign in a browser can go through laptop',
          run: () => {
            links.setListenFailure(null)
            links.setListener({
              settable: true,
              settings: { url: "https://laptop.tailnet.ts.net/", port: 8787 },
              state: "on",
            })
          },
        },
        {
          label: "This computer: port taken",
          hint: 'This computer\'s switch stays on with "Port 8787 is taken by something else here. Pick another port." under it',
          run: () =>
            links.setListener({
              settable: true,
              settings: { url: "https://laptop.tailnet.ts.net/", port: 8787 },
              state: "failed",
              failure: "Port 8787 is taken by something else here. Pick another port.",
            }),
        },
        {
          label: "This computer: next turn-on fails",
          hint: "Turning This computer on, or saving it, ends in the port-taken failure until you pick Reachable or Off",
          run: () =>
            links.setListenFailure("Port 8787 is taken by something else here. Pick another port."),
        },
        {
          label: "This computer: off",
          hint: "This computer's switch is off and nothing listens; Sign in a browser can't go through laptop",
          run: () => {
            links.setListenFailure(null)
            links.setListener({ settable: true, settings: null, state: "off" })
          },
        },
        ...(machines
          ? [
              {
                label: "vps signed this app out",
                hint: 'vps\'s row adds "It signed this app out" and a Sign in again button, which signs in and says "This app is connected to it"',
                run: () => {
                  links.set([demoVps])
                  machines.set([demoLaptop, { ...demoVpsMachine, state: "signed-out" }])
                },
              },
              {
                label: "Machines on after this window opened",
                hint: 'Reopen Preferences > Machines: "This window" offers "Reload to see your machines", as in a window that opened with Machines off (its Reload starts the demo afresh); press again to follow them',
                run: (context: DemoActionContext) => {
                  const following = machines.follow === undefined
                  machines.setFollowing(following)
                  context.note(
                    following
                      ? "This window follows the machines again."
                      : "This window opened before Machines came on.",
                  )
                },
              },
              {
                label: "Browsers: two, one this one",
                hint: 'Preferences > Machines shows "This browser" (Firefox on Android, its own Rename and Sign out) over Browsers, which lists it lit as "· This browser" and "Chrome on Windows", last seen, both through vps',
                run: () =>
                  machines.setBrowsers([{ ...demoBrowsers[0]!, thisOne: true }, demoBrowsers[1]!]),
              },
              {
                label: "Browsers: one never seen",
                hint: 'Browsers lists "Safari on iPhone", "Not seen yet", unlit, beside the two',
                run: () =>
                  machines.setBrowsers([
                    ...demoBrowsers,
                    {
                      id: "s".repeat(22),
                      name: "Safari on iPhone",
                      through: demoVpsMachine.id,
                      lastSeenAt: null,
                      connected: false,
                      thisOne: false,
                    },
                  ]),
              },
              {
                label: "Browsers: still asking",
                hint: 'Browsers says "Asking which browsers are signed in." until a machine answers',
                run: () => machines.setBrowsers(null),
              },
              {
                label: "Browsers: actions fail",
                hint: "Rename, Sign out and Sign in a browser fail as an unreachable runner's do, each saying so under its row (This browser stays signed in); press again to make them work",
                run: (context: DemoActionContext) => {
                  failing = !failing
                  machines.setFailing(failing)
                  context.note(
                    failing ? "Browsers' actions fail now." : "Browsers' actions work again.",
                  )
                },
              },
              {
                label: "Sign-in codes: run out at once",
                hint: 'The next code Sign in a browser makes says "This code ran out at …"; press again for codes that last',
                run: (context: DemoActionContext) => {
                  spent = !spent
                  machines.setSpent(spent)
                  context.note(spent ? "New codes run out at once." : "New codes last ten minutes.")
                },
              },
              {
                label: "Browsers: none",
                hint: 'Browsers says "No browser is signed in yet." under Sign in a browser',
                run: () => machines.setBrowsers([]),
              },
              {
                label: "Doors: through vps",
                hint: "Sign in a browser makes its link through vps, the one machine a browser can open (this computer is a desktop app)",
                run: () => machines.setDoors(demoDoors),
              },
              {
                label: "Doors: two",
                hint: 'Sign in a browser offers vps or gpu-box in a "through" picker',
                run: () =>
                  machines.setDoors({
                    ...demoDoors,
                    [demoGpuBox.id]: { url: "https://gpu-box.example/" },
                  }),
              },
              {
                label: "Doors: still asking",
                hint: 'Sign in a browser is greyed, saying "Checking which servers can let a browser in."',
                run: () => machines.setDoors({}),
              },
              {
                label: "Doors: none open",
                hint: 'Sign in a browser is greyed, saying "vps has no public address. Set NOVADECK_PUBLIC_URL there."',
                run: () =>
                  machines.setDoors({
                    [demoLaptop.id]: { reason: "desktop" },
                    [demoVpsMachine.id]: { reason: "no-address" },
                  }),
              },
            ]
          : []),
      ],
    },
  ]
}

// The panel's Machines group: the machines this frontend follows, which no runner offers yet, by
// their runners' ids. Listing more than this one gives "+ Terminal" its menu of them; a terminal
// opened from it, or one the panel moves there, carries a server in its icon's corner and says so
// in its header; a machine's kept projects list greyed in the switcher while it can't be reached.
const otherMachinesGroups = (
  backend: Partial<Pick<Backend, "machines">>,
): readonly DemoActionGroup[] => {
  const machines = isDemoMachines(backend.machines) ? backend.machines : undefined
  if (!machines) return []
  const list = (...others: readonly Machine[]) => machines.set([demoLaptop, ...others])
  // The selected terminal as running on `machine`, a display-only fixture: the demo runs it here.
  const runOn = (machine: Machine) => (context: DemoActionContext) => {
    const key = context.selected()
    if (!key) return context.note("Select a terminal first.")
    const listed = machines.list.getSnapshot()
    if (!listed.some((each) => each.id === machine.id))
      machines.set([...(listed.length ? listed : [demoLaptop]), machine])
    context.dispatch?.([
      {
        type: "terminal/update",
        target: sessionTarget(key),
        terminalId: key.terminalId,
        machine: machine.id,
      },
    ])
  }
  return [
    {
      section: "App",
      title: "Machines",
      actions: [
        {
          label: "One other machine",
          hint: `${shown}"+ Terminal" gets a ⌄ beside it: New terminal on laptop (this computer) or vps; vps opens one whose icon has a server in its corner and whose header says "on vps"`,
          run: () => list(vps),
        },
        {
          label: "Two other machines",
          hint: `${shown}the ⌄ menu lists laptop, vps and gpu-box; Ctrl Shift T's keys sit on the row it opens on: the selected terminal's machine`,
          run: () => list(vps, gpuBox),
        },
        {
          label: "gpu-box can't be reached",
          hint: `${shown}gpu-box's row in the ⌄ menu is greyed out with "can't reach"; its terminals' icons dim, their server and "on gpu-box" turn the warning ink`,
          run: () => list(vps, { ...gpuBox, state: "unreachable" }),
        },
        {
          label: "vps needs an update",
          hint: `${shown}vps's row in the ⌄ menu is greyed out with "needs an update"; its terminals' headers say to update Novadeck on vps`,
          run: () => list({ ...vps, state: "incompatible", update: "there" }, gpuBox),
        },
        {
          label: "No other machines",
          hint: '"+ Terminal" alone, as on every runner yet; terminals the panel moved keep their server, dimmed',
          run: () => machines.set([]),
        },
        {
          label: "Selected runs on vps",
          hint: `${shown}the selected tab's icon gets a server in its corner, its header says "on vps", and a new terminal opens beside it on vps`,
          run: runOn(vps),
        },
        {
          label: "Selected runs on gpu-box",
          hint: 'As on vps, for gpu-box; with gpu-box unreachable its icon dims and "on gpu-box" turns the warning ink',
          run: runOn(gpuBox),
        },
        {
          label: "vps away, with its projects",
          hint: `${shown}vps can't be reached, and the project switcher lists its projects api and web greyed, "on vps · can't be reached"`,
          run: (context: DemoActionContext) => {
            list({ ...vps, state: "unreachable" })
            context.dispatch?.([
              {
                type: "machine/away",
                machine: vps.id,
                projects: [
                  { id: "demo-away-api", name: "api" },
                  { id: "demo-away-web", name: "web" },
                ],
              },
            ])
          },
        },
        {
          label: "vps back",
          hint: `${shown}vps is connected again and its greyed projects leave the switcher`,
          run: (context: DemoActionContext) => {
            list(vps)
            context.dispatch?.([{ type: "machine/away", machine: vps.id, projects: [] }])
          },
        },
      ],
    },
  ]
}
