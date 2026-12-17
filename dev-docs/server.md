# The headless server

Novadeck's runner on its own, for a Linux computer with no screen: a VPS, a home server, a
spare box. Agents run there and keep running while the person's laptop is shut, and a phone or
browser signs in to its page to follow and drive them. It is behind Experimental **Machines**,
like the rest of multi-machine work: the page is served only while Machines is on there, and
the server's `sign-in` command turns it on.

## Installing

On Linux, x86_64 or arm64, with glibc 2.28 or newer (Debian 10, Ubuntu 20.04, RHEL 8 and
later; not Alpine), as the account that will run it, with no root:

```sh
curl -fsSL https://github.com/novadeck-org/novadeck/releases/latest/download/install-server.sh | sh
```

`install-server.sh` ([scripts/install](../scripts/install/install-server.sh)) downloads this
release's tarball for the computer's architecture, checks it against the release's
`SHA256SUMS` (and its build attestation when a signed-in `gh` is there), unpacks it, writes
the settings, installs and starts a systemd user service, and ends with a sign-in link. It
asks for the address phones and browsers reach the server at, unless `--public-url` gives it;
with nothing to ask on, it takes `http://127.0.0.1:8787`.

```sh
curl -fsSL …/install-server.sh | sh -s -- --public-url https://box.tailnet.ts.net
```

| Option                         | What it does                                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `--public-url URL`             | The address phones and browsers open, and other machines link to; changes it on later runs too.             |
| `--port N`                     | The port it listens on, 8787 unless given; changes it on later runs too.                                    |
| `--from FILE`                  | Installs this tarball instead of downloading one, checked against a `SHA256SUMS` beside it if there is one. |
| `--channel stable\|prerelease` | What `update` follows. The first install takes the channel of the release it installs.                      |
| `--no-start`                   | Installs without the service or a sign-in.                                                                  |

A user service stops when its user's last session ends: the installer says to run
`loginctl enable-linger <user>` when linger is off. Without a systemd user manager (some
containers) it installs no service and says to start it with `novadeck-server start`, under
tmux or a supervisor of one's own.

Running the installer again updates in place: the settings and the data stay.

## What goes where

| Path                                             | What                                                                                                                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.local/share/novadeck-server/<version>/`      | A release, unpacked; the one before stays for going back.                                                                                            |
| `~/.local/share/novadeck-server/current`         | A link to the release that runs. The service and the command name the server through it.                                                             |
| `~/.local/share/novadeck-server/data/`           | The runner's data: `workspace.sqlite`, `transcript.key`, `shell/`, `uploads/` (see [backend-api.md](backend-api.md), "Running a standalone runner"). |
| `~/.local/share/novadeck-server/channel`         | `stable` or `prerelease`.                                                                                                                            |
| `~/.config/novadeck-server/env`                  | The settings, mode 600.                                                                                                                              |
| `~/.config/systemd/user/novadeck-server.service` | The service, which runs `current/bin/novadeck-server start` with `KillMode=mixed`.                                                                   |
| `~/.local/bin/novadeck-server`                   | The command.                                                                                                                                         |

`XDG_DATA_HOME` and `XDG_CONFIG_HOME` move the first and second groups, as usual.

The server's data is separate from a desktop app's on the same computer, so the two never
share a database: the desktop app keeps its own in Electron's user data folder,
`~/.config/novadeck/workspace.sqlite` (`~/.local/share/novadeck/` holds only its AppImage).
Keep it so. The runner takes no lock on its database; what keeps one runner to a folder is
the desktop app's single-instance lock, so a `NOVADECK_DATABASE` naming the desktop's would
have two runners writing one database.

## Settings

`~/.config/novadeck-server/env` holds `KEY=value` lines, read by `novadeck-server` on every
start (not run as shell); a value in the environment wins over the file's. The installer
writes:

| Setting               |                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `NOVADECK_TOKEN`      | 64 random hex characters, made once. The owner's credential: the server's own commands sign in with it. Keep it secret. |
| `NOVADECK_PUBLIC_URL` | Where phones and browsers reach the server; sign-in links name it, and other machines link to it.                       |
| `PORT`                | 8787 unless given.                                                                                                      |

The rest are the runner's own (`backend/runner/src/config.ts`): `HOST` (127.0.0.1; anything
else needs `NOVADECK_ALLOW_REMOTE_HOST=1`), `NOVADECK_RUNNER_NAME`, `NOVADECK_DATABASE`,
`NOVADECK_TRANSCRIPT_KEY_FILE` and `CORS_ORIGINS`. `NOVADECK_TUNNEL_URL` names the tunnel's
relay where the owner sets none (Novadeck's, `https://novadeck.link`, unless set), and
`NOVADECK_LINK_CLIENT` another built copy of the channel library, in place of the one the release
carries (every release has it, bundled in `lib/cli.js`): its package folder, the one that holds `dist/host/`, best as an absolute path (a relative one is read from the working folder, the data folder under `novadeck-server`). `NOVADECK_WEB`, `NOVADECK_RELAY` and
`NOVADECK_TOUR` default to the release's own page, relay and tour files, and `NOVADECK_VERSION`
is the release's. One runner holds the data folder at a time (`runner.lock`), and
`data/runner.json` names it: its pid, port and version. After a change:
`systemctl --user restart novadeck-server`. The runner reads them once and keeps them from the
shells and agents it starts, so a dev server in one of its terminals sees no `PORT=8787`.

## https

The server listens on 127.0.0.1 alone. A phone or a browser on another computer needs https:
the sign-in cookie is `Secure` everywhere but on the server itself, the page reaches other
machines only over `wss:`, and the clipboard and microphone are for secure pages alone. Put the
server behind something that terminates TLS and passes WebSocket upgrades, and give its
address as the public URL:

- **Tailscale**, for a server only your own devices reach:
  `tailscale serve --bg 8787`, then the public URL `https://<machine>.<tailnet>.ts.net`.
- **A reverse proxy**, such as Caddy, for a public name: a Caddyfile of
  `box.example.com { reverse_proxy 127.0.0.1:8787 }`, then the public URL
  `https://box.example.com`.

`http://127.0.0.1:8787` works from the server itself, or through an ssh tunnel
(`ssh -L 8787:127.0.0.1:8787 box`).

Plain **http** at a LAN IP or hostname (not localhost) is an **insecure** browser context:
`crypto.randomUUID` is missing there, though WebSockets may still open. The web page loads
`crypto-randomuuid-polyfill.js` before its own scripts, so the app can start. Clipboard,
microphone, and `Secure` cookies for other origins still want https.

## The command

| Command                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `novadeck-server [start]`                | Runs the server in the foreground, as the service does.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `novadeck-server sign-in`                | Prints a sign-in link and code for a phone or browser, good once for 10 minutes; turns Machines on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `novadeck-server sign-ins`               | Says which phones and browsers signed in lately, newest first, the ones not seen yet marked new, then marks them read. On a server no desktop app follows, this is how the owner reads them: a phone or another machine can't (revision 48). It ends with the `sign-out` for each new one still signed in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `novadeck-server sign-out <device>`      | Signs one device out (a phone, a browser, or another computer's app), as the owner, by the name `sign-ins` prints, or the start of its id where two share a name: any tab it has open ends at once, and it needs a new sign-in to come back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `novadeck-server status`                 | The version, paths, channel, address, the service's state, and whether the runner answers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `novadeck-server update`                 | `--check` only says the newest release on its channel; `--detached` runs the update in a systemd unit of its own (see "Updating from a frontend"). Without either, it installs the newest release on its channel when it is newer: the newest stable release, or on `prerelease` the newest of all. It restarts the service, so terminals come back as after any restart. Run in one of them, it restarts last, and that terminal comes back with the rest. A release that shipped without the server is skipped on `prerelease`; on `stable` it says so and stays.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `novadeck-server uninstall`              | Removes the releases, the service and the command; the data and settings stay, and it says where. The server stops last, so it can run in one of its own terminals.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `novadeck-server invite` / `join <code>` | Run `novadeck-server invite` on the server and paste the code in Preferences → Machines on the other computer. The code works once and expires in ten minutes. From another server, use `novadeck-server join <code>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `novadeck-server tunnel <command>`       | Reach this server from a phone anywhere, through a relay (Experimental): `on` (fails unless the relay admits it within 10 s), `off`, `status` (the default), `invite` (a one-use pairing link for 10 minutes, with a QR code to scan and the code to type; a new one ends the one before it. It ends with what Preferences says under a code: that it's a key to this computer, and what the relay's page could do), `forget` (signs every phone out with new keys, and makes a new address on a relay that gives each computer its own; a relay that serves one computer at a time keeps its address; once the relay's layout is known, it first says what it does in Preferences' words, what a hacked computer calls for there included), `secret` (an owner-mode relay's secret, read from the input: `novadeck-server tunnel secret < file`) and `take-over` (a relay that serves one computer at a time serves this one: the computer it served is cut off and its phones stop reaching it, so it says so first (in Preferences' words where it serves another computer), and acts only on `--yes` or a y at its prompt). |

In Preferences → Machines, choose **Show QR code and link**. Scan the code with a phone
or open the link on a laptop. A relay started this way stops after the last paired device
signs out or an unused pairing dialog closes. The relay menu appears beside the paired
device count. Use **Advanced** for direct access or a direct browser sign-in code.

The relay sees IP addresses, timing, message sizes and the slot address. It sees
which host keys a phone tries, in order, even when those computers are offline.
It can recognize reconnects during the same run. Reused keys, a previous address
named during a takeover and the size of encrypted lists of trusted keys can also
link visits or suggest which computers belong together.

## Updating from a frontend

While Machines is on, the desktop app's list of linked machines and the server's own page show
when a newer release is out on the server's channel, with **Update now**. Any signed-in device
may press it: a device can already run `novadeck-server update` in a terminal there. It runs that
command, so it installs the newest release on the channel, checked against `SHA256SUMS` and the
attestation as above, and nothing else. The runner's side is `server.*` (backend-api.md,
"Server updates").

- The runner knows it's a server install from what `novadeck-server` tells it as it starts:
  `NOVADECK_SERVER_HOME` (this install's folder), `NOVADECK_SERVER_COMMAND` (the command,
  through `current`), `NOVADECK_SERVER_SERVICE` (`1` where systemd runs it as a unit) and
  `NOVADECK_VERSION`. It reads them once and keeps them from its terminals.
- It checks for the newest release with `novadeck-server update --check` as it starts and
  hourly. That runs the same lookup as `update`, installs nothing, and prints `installed=`,
  `channel=` and `newest=`, or `failed=unreachable` or `failed=no-server`, with why on standard
  error.
- **Update now** runs `novadeck-server update --detached`. It starts the update in a systemd user
  unit of its own, `novadeck-server-update`, apart from the service it restarts, so the update
  outlives the runner that asked for it. One runs at a time; `update --running` says whether it
  still runs. A server not run as its service can't restart itself, so it doesn't offer the
  button and says to run `novadeck-server update` there. The unit finds the GitHub CLI in
  `~/.local/bin` and Homebrew's folder too, and takes `GH_TOKEN` from the server's settings, so
  it checks the attestation where a run by hand would.
- The update writes each step to `~/.local/share/novadeck-server/update` (`phase=`, `at=`, `from=`,
  `to=`, `words=`). The runner follows the file while it runs, and the runner after the restart
  reads how it ended from it. `journalctl --user -u novadeck-server-update` has the update's own
  output.
- The app shows it in Preferences > Machines: on the server's own page as "This server", and in
  the desktop app on the server's row among the linked machines. The row says the release it
  runs and the newest on its channel, follows the steps through the restart, and then says how
  it ended, from the server's own record of it. Whether an update is available is the server's
  own word (`available`), so the app never compares versions itself. A server's page loads again
  once its server runs the new version, however long the restart took. A server that stays away
  3 minutes after the app lost it during its update gets a pointer to
  `journalctl --user -u novadeck-server`: on a linked machine's row, and on the server's own page
  in the sign-in screen's Can't reach.

## Left out

Voice input and murmur's engines are built per platform in the desktop package jobs, and the
server ships neither: its Preferences say voice input isn't available in this build.

## Building it

```sh
pnpm package:server            # this computer's architecture, as version 0.0.0
pnpm package:server --version 1.2.3 --out release
node scripts/package/server/smoke.ts release/novadeck-server-1.2.3-linux-x64.tar.gz
```

`pnpm package:server` runs `pnpm build:server` (the runner's packages, the relay and the page,
with `build.manifest` and `build.statement` beside it, which the tarball carries at its top),
then [scripts/package/server](../scripts/package/server/server.ts), which bundles the runner
with esbuild as the desktop app does (one `cli.js` and its two worker threads, node-pty left
external with this architecture's prebuild, and beside them `THIRD_PARTY_NOTICES.txt`, the
licences of the packages the bundle carries, as the page has its own), adds the relay with the
licences of what it links (`THIRD_PARTY_NOTICES.txt` and `RUST_LIBRARY_NOTICES.html`, which its
build writes beside it), the page, the tour's files, the official build of the Node the desktop
app runs the runner on, Electron's (pinned with its checksums in `backend/runner/node.json`,
which the desktop app's tests hold to Electron's own), the launcher (`novadeck-server.sh`) and
the rendered installer, and packs `novadeck-server-<version>-linux-<x64|arm64>.tar.gz` into
`dist/server`. The relay is native, so each architecture is built on a computer of its own.

The [Server workflow](../.github/workflows/server.yml), which Release and Quality call beside
Package, builds it on `ubuntu-24.04` and `ubuntu-24.04-arm`, for pull requests its Scope
packages and for every release, and runs the smoke test: the page is 404 until `sign-in`, then
served with its policy; the link's code signs a browser in for an HttpOnly cookie; the tunnel
finds its channel library; the runner's, the page's and the relay's licence notices name the
packages they carry; and a shell answers through the runner. The release attaches both tarballs
and `install-server.sh`, covered by `SHA256SUMS`, its signature and the attestation. It never
holds a release back: Publish waits for it but doesn't need it to pass, and a release whose
server failed ships without the server and `install-server.sh`, with a warning. `update` then
stays on what it has, and the one-line install fails until a release that has them is the newest
stable one.
