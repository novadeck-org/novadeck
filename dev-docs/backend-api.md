# Backend API

This describes the runner behind the [terminal plan](backend-plan.md) and how the UI
uses it. The Electron host runs the runner and hands its window a port to it; the UI
connects through that port, or in a browser over a WebSocket, with the runner adapter
in `frontend/runner-adapter/src/`.

## Run and test

Use the repository's Node.js 26 and pnpm versions, and Rust (rustup), which builds the
relay. The runner itself ships on the Node Electron bundles (`backend/runner/node.json`, 24
with Electron 45), which CI runs its tests on: see "The runner ships on another Node" in
[development.md](development.md). `node-pty` is a native dependency;
installation can require Python and a C/C++ toolchain for your platform.
`node-pty` is pinned exactly to `1.2.0-beta.14` for its native cleanup fixes and
correct macOS spawn-helper permissions. One local patch
(`libraries/terminal/patches/node-pty@1.2.0-beta.14.patch`) adds an error listener to its Windows input
socket ([#942](https://github.com/microsoft/node-pty/issues/942),
[#976](https://github.com/microsoft/node-pty/issues/976)). A failed write, such as
EAGAIN, used to crash the process. The failed socket cannot take input again, so the
patch logs it and ends that terminal, which its viewers see as an exit. It also makes
ending a terminal twice harmless. Drop the patch once upstream fixes those issues; pnpm
refuses an install whose patch no longer matches the pinned version.
Do not advance the pin without checking the reported
[Windows startup regression in beta.15](https://github.com/microsoft/node-pty/issues/955).
Beta.14 retains the older
[delayed-worker startup deadlock risk](https://github.com/microsoft/node-pty/pull/943),
particularly under a debugger. Keep its pnpm build script enabled and validate
dependency upgrades on Linux, macOS, and Windows.

On Windows the runner uses node-pty's bundled ConPTY (`useConptyDll`), a newer console
host from Windows Terminal, instead of the one built into Windows. The built-in host
occasionally lost terminal input: a traced test command never reached the program
although node-pty reported no error. node-pty marks this option experimental, and
console-host fixes now arrive with node-pty upgrades rather than Windows Update.
Packaged builds use node-pty's N-API prebuilds as they are (`npmRebuild: false`): a
source rebuild would take precedence over them without the bundled ConPTY files. The
release workflow runs `pnpm --filter @novadeck/desktop smoke` against each unpacked
package. It checks that the Windows package ships `conpty.dll` and `OpenConsole.exe`
and has no source-built node-pty, runs a real shell through the packaged runner, and on
Windows confirms that `OpenConsole.exe` hosts it. node-pty ships its macOS prebuilds one
architecture each, and loads the folder named after the one it runs as. The universal
macOS app holds both folders with both architectures in every file: each copy the build
packs puts its own prebuild under both names (`mac.files` in
`apps/desktop/electron-builder.yml`) and the universal merge joins them. A file for Intel
alone would make macOS 26.4 and later tell people on Apple silicon that Novadeck
"includes a component that will not work with a future release of macOS". The Package
workflow checks every binary in the app with `apps/desktop/scripts/mac-architectures.ts`.

From the repository root:

```sh
pnpm install
pnpm exec turbo run build --filter=@novadeck/runner
cp backend/runner/example.env backend/runner/.env
```

Generate a credential with the command in `example.env`, then set `NOVADECK_TOKEN`
in the ignored `.env` file. Leave `HOST=127.0.0.1` for local testing: the runner refuses any HOST that isn't loopback
(`localhost`, `127.x.x.x`, `::1`) unless `NOVADECK_ALLOW_REMOTE_HOST=1` is also set. A project created without a folder uses the home folder, so plan saves are
bounded only by the home folder there. Run:

```sh
pnpm --filter @novadeck/runner start
pnpm exec turbo run test --filter=@novadeck/runner
```

The turbo test command builds the protocol package and the runner CLI before running.
Tests use ephemeral listeners, temporary SQLite files, and real PTYs; the UI is not
involved.

- API tests use a small controllable child program inside a real PTY. Separate
  smoke tests exercise the platform shell and launch the built CLI in a fresh
  process, including configuration, authentication, and metadata across restarts.
- Recovery tests feed terminal events into headless xterm instances and compare
  screen state before and after reconnection, including cursor position, styling,
  alternate buffers, Unicode, and resize events.
- Generated fast-check command sequences exercise ownership and output-budget
  accounting. Failures report a seed and shrink path for reproduction.
- Each test owns its resources. Cleanup attempts every registered release, even
  if another cleanup fails.

Backend CI runs on Linux, macOS, and Windows. POSIX signal and hangup assertions
are explicitly platform-specific; Windows process termination is not a graceful
SIGTERM test. Packaged Electron builds and remote TLS deployment are checked
separately from these tests.

Without a token, the runner exposes only the existing HTTP status behavior.
With a token, the RPC WebSocket endpoint is `/api/rpc`. The CLI persists metadata
at `~/.local/share/novadeck/workspace.sqlite` unless `NOVADECK_DATABASE` is set, and
writes its [shell integration](#shell-integration-and-restoring-terminals) to a `shell`
folder beside it, with its own copy of the relay agents start for Novadeck's MCP server and hooks.
The build compiles the relay, on Linux linked statically, so the binary runs on any
distribution, x64 or ARM64; set `NOVADECK_RELAY` to use another build. Without it, shells and hooks still work, and
agents there start without Novadeck's tools.
Programmatic `startServer` from `@novadeck/runner/server` and `createRunner` use
an in-memory database when no path is supplied. `@novadeck/runner/http` stays free
of native terminal code, so the Electron main process can serve the status endpoint
without it.

### Running a standalone runner

The CLI and the desktop app's runner share one lifecycle (`backend/runner/src/lifecycle.ts`);
only where the transcript key comes from and the desktop's watch on its main process differ.

- **Name.** The CLI's `NOVADECK_RUNNER_NAME` names the runner where its handshake says who it
  is (see [Wire contract](#wire-contract)), as `vps`; the machine's host name when unset. The
  desktop app's runner always takes the host name.
- **Data folder.** Everything the runner keeps lives beside `NOVADECK_DATABASE`
  (`~/.local/share/novadeck/` by default): `workspace.sqlite`, `shell/`, `uploads/`,
  `dialogs/`, `voice/`, `murmur/` and `transcript.key`, with `runner.lock` and `runner.json`
  while a runner holds it. Keep the folder on a volume that outlives the container or host.
- **One runner per data folder.** A runner over a database file, the CLI's or the desktop
  app's, takes an exclusive lock on `runner.lock` in its folder before it opens anything there,
  waiting up to 10 s for one that is still closing; where another still holds it, the runner
  says so and exits with 1 (`backend/runner/src/runner-lock.ts`); a standalone runner reads or
  makes its `transcript.key` only once it holds the folder. The lock is SQLite's own on
  that small database (`fcntl` on Linux and macOS, `LockFileEx` on Windows), so the system lets
  it go when the process ends, however it ends, and the shells it started don't keep it.
  While it holds the folder, the runner says who it is in `runner.json`, readable only by its
  owner: its `pid`, its listener's `port` (null for the desktop app's, and for a standalone one
  until its listener has its port), its build's `version`
  (the app's, or the CLI's `NOVADECK_VERSION`; null in a build without one), the contract
  `revision` it speaks, its `id`, and in `commands` where the `novadeck` command reaches it
  (below), once it listens there. A clean exit removes the file; a crash leaves it, and
  `readRunnerFile` reads it only while its lock is held, so a stale one names no runner. A
  runner in memory, with no database file, holds no folder.
- **The `novadeck` command.** `novadeck invite` prints a code that links another computer to this
  one, and `novadeck join <code>` takes one (`backend/runner/src/command-line/`). The command is
  the relay, as `novadeck-relay command <data folder> <command>...`. It connects to the endpoint
  `runner.json` names: a Unix socket in a folder only its owner opens, or on Windows a named
  pipe with a random name. Whoever can use it is the person's own account, so no token is
  asked for. It sends one line, `{ "command": 1, "args": [...] }`, and gets `{ "out": "<line>" }`
  for each line to print, then `{ "exit": <code> }`. `novadeck` is on `PATH` in Novadeck's
  terminals (`shell/command-shim.ts`); on Linux the `~/.local/bin/novadeck` that install.sh and the
  app's own install write works in any other.
  An invite names this runner's own address where it has one, else its place on the relay
  (`Runner.invite`); `--direct` and `--relay` pick one.
- **Transcript key.** Saved transcripts are sealed with a 32-byte key kept as base64 in
  `transcript.key` beside the database, or in the file `NOVADECK_TRANSCRIPT_KEY_FILE` names
  (standard or URL-safe, padded or not).
  The runner makes it at 0600 where it is missing. A file that holds no key, or can't be
  read, is never replaced: transcripts are then not kept, and the log says why. A key file
  other users can read is still used, with a warning. The key keeps transcripts out of the
  database file alone and away from the machine's other users. It does not protect them from
  root, the runner's own user, or a copy of the whole folder. To keep the key encrypted at
  rest, make one (`openssl rand -base64 32`) and point the setting at a systemd credential
  (`LoadCredentialEncrypted=transcript.key:…` with
  `NOVADECK_TRANSCRIPT_KEY_FILE=%d/transcript.key`) or a Docker secret
  (`/run/secrets/transcript.key`). A lost key loses the saved transcripts, nothing else.
  The desktop app keeps its key behind the system's keychain instead.
- **Its own page.** `pnpm build:server` builds the runner and the web page it serves at `/`
  into the runner's `dist/web`; `NOVADECK_WEB` names another folder.
  Beside that folder go `build.manifest` and `build.statement`, which say what a phone may load
  of the page over the tunnel, and in it `index.tunnel.html`, the index's tunnel form, which
  the page's own address never serves. `NOVADECK_WEB_BUILD` names a build made already (CI's
  Web Build), which is taken as it is in place of building one. The
  page is served only while the person's Machines switch is on there (the
  `machines` person preference, read at each request; the runner's `sign-in` command turns it
  on), and is 404 otherwise, as it is with no build. The page is the web app built with
  `VITE_NOVADECK_SERVED=true`, whose policy reaches only `connect-src 'self' wss:` (build-kit's
  `servedSources`): its own runner, and other machines over TLS. Each HTML file is sent with its
  own meta policy as its `Content-Security-Policy` header, so the two can't drift; one that
  says none isn't served. `index.html` and the files beside it are `no-store`, `assets/` (named
  by their contents) cached for good; hidden files (`.vite/`) and paths that leave the folder
  are 404. Packaged, with its own Node, it installs as a headless server: see
  [server.md](server.md).
- **Stopping.** SIGTERM, SIGINT and SIGHUP (on Windows Ctrl+C, Ctrl+Break and the console
  closing; Windows has no SIGTERM, and a forced end can't be caught) save every terminal's
  restore state at once, then end the shells and exit, as quitting the desktop app does.
  Terminals and agents come back on the next start. Ending takes at most 8 s, inside
  Docker's default 10 s; a second signal a second or more after the first exits at once. Node ends on a hangup
  even under `nohup`; run it under systemd, Docker or tmux to outlive a closed terminal.
  Under systemd use `KillMode=mixed`, so only the runner hears the stop and its shells end
  after it has saved, and keep `TimeoutStopSec` above 8 s. In Docker, run it with `--init` (or tini) and the
  exec form, so `docker stop` reaches it and an init reaps what agents leave behind.

For a VPS, terminate TLS at a trusted reverse proxy and forward WebSocket upgrades.
Agents run beside the runner on the server, and their relays reach it over a private
local socket, so a UI elsewhere needs nothing more than the WebSocket.
Set `CORS_ORIGINS` to the exact trusted frontend origins. A static UI can later
connect directly over WSS; it does not need a terminal backend on Cloudflare.
Follow the [runner trust boundary](../SECURITY.md#terminal-runner) before exposing
the service. There is no TLS, login page, or public multi-user hosting layer here.

## Runner API

The runner owns shells and workspace metadata. The UI talks to it through one
`Runner` interface, whether the runner is bundled with the host or deployed
separately; only the transport differs.

```ts
import { connectRunner, desktop } from "@novadeck/runner-client"
import { messagePort, websocket } from "@novadeck/wire/client"

// Deployed separately: a token-authenticated WebSocket (use wss:// remotely).
const runner = await connectRunner(websocket("ws://127.0.0.1:8787/api/rpc", { token }))

// Bundled in the Novadeck desktop app: a port from the host to its runner process.
const runner = await connectRunner(desktop())

// Any other host that hands the page a MessagePort to a runner.
const runner = await connectRunner(messagePort(port))
```

`connectRunner` resolves after the first handshake and rejects with a
`WireError` from `@novadeck/wire` (for example `UNAUTHORIZED` or `INCOMPATIBLE_PROTOCOL`). After that
it reconnects on its own, through `connect` from `@novadeck/wire/client`. `runner.status` holds the
current state (`connected` in an `epoch`, the runner's id; `reconnecting`; or `closed`), and
`runner.watch()` yields it and every change, so a UI reads connection state with
`for await` instead of registering callbacks.

```ts
const id = () => crypto.randomUUID()
const project = await runner.projects.create({
  id: id(),
  name: "My project",
  cwd: "/work/project",
})
const session = await runner.sessions.create({
  id: id(),
  projectId: project.id,
  name: "Development",
})
const created = await runner.terminals.create({
  id: id(),
  sessionId: session.id,
  cols: 120,
  rows: 30,
})

const terminal = await runner.terminals.attach(created.id)
for await (const event of terminal) render(event) // snapshot, output, resized, exited

// Independent of reading, typically from keyboard and layout handlers:
await terminal.write("pwd\r")
await terminal.resize({ cols: 100, rows: 32 })
await terminal.detach() // or `break` out of the loop; the shell keeps running
await runner.terminals.close(created.id) // ends the shell and removes the terminal
```

An attached terminal is a single async stream of events. The client handles
everything else:

- **Acknowledgement.** Requesting the next event acknowledges the previous one, so
  flow control follows the renderer's actual pace.
- **Reconnection.** After a connection drops, the attachment resumes after the
  last event it produced. Missed output is replayed, or a fresh snapshot replaces
  the screen when the history has expired. A cursor never crosses runner
  lifetimes.
- **Slow viewers.** A viewer that falls too far behind skips its backlog and
  resumes from a fresh snapshot instead of failing.
- **Errors.** Iteration ends normally when the shell exits, the terminal is
  detached, or the client closes. It throws a `WireError` only when the attachment
  cannot continue, such as `CONTROL_IN_USE` after another client took control
  during a disconnection or `TERMINAL_NOT_FOUND` after the runner restarted.

The client names every project, session, and terminal it creates with a fresh UUID,
so it can refer to one before the runner answers. A taken ID rejects with `CONFLICT`;
for terminals that includes exited records the runner still retains. A project
created without `cwd` opens in the home directory of the user running the runner.
`projects.remove({ projectId })` closes every terminal of the project's sessions,
running or kept only as saved, whichever connection controls them, so watchers see
each `removed`; then it deletes the project, its sessions and what the runner kept of
their terminals, their companion items and windows (`companions.watch` reports
each `itemRemoved` and `windowRemoved`, and their `content` streams end), and its agents'
messages. Its folder on disk stays. Terminals being
created in the project as it begins finish first and close with the rest; while it
goes, `projects.list` leaves it out, creating a session or terminal in it rejects
with `NOT_FOUND`, and restarting one of its terminals with `TERMINAL_NOT_FOUND`. A
second call while it goes shares the first, and one after it, like one for a project
the runner never had, rejects with `NOT_FOUND`. A runner that shuts down before the
removal is done rejects it with `CLOSING` and keeps the project, for a client to
remove again from the next runner.
`sessions.list` gives a project's sessions in the order the person arranged them,
sessions never arranged after those that were, in the order they were created; a session
created with `sessions.create` comes first.
`sessions.arrange({ projectId, order })` keeps that arrangement: `order` is session ids,
first to last. Ids the project doesn't have, and repeats, are ignored, sessions `order`
leaves out follow in the order they had, and a session being removed is left out. An
unknown project rejects with `NOT_FOUND`.
`sessions.remove({ sessionId })` closes every terminal of the session, running or kept
only as saved, whichever connection controls them, so watchers see each `removed`; unlike
a project's removal, each stays in the project's History, to restore into any session of
the project (`terminals.create` with `closed`). Then it deletes the session and what the
runner kept of it: its terminals' saved records and handles, and its companion items and
windows (`companions.watch` reports each `itemRemoved` and `windowRemoved`). Terminals
being created in the session as it begins finish first and close with the rest; while it
goes, `sessions.list` leaves it out and creating a terminal in it rejects with
`NOT_FOUND`. A second call while it goes shares the first; one after it, like one for a
session the runner never had, rejects with `NOT_FOUND`; the project's last remaining
session rejects with `CONFLICT`, as a project always has one. A runner that shuts down
before the removal is done rejects it with `CLOSING` and keeps the session.
`projects.list` gives the projects in the order the person arranged them, each with
`pinned`; `projects.arrange({ order, pinned })` keeps that arrangement: `order` is project
ids, first to last, and `pinned` the ones pinned, at most nine, the first in `order` (one
`order` doesn't name isn't pinned).
Unknown ids are ignored, projects `order` leaves out follow in the order they were added
(with no pin), and a project being removed is left out. Other clients hear of it on
`projects.watch()`.
`projects.folder({ projectId, folder })` lists one folder of the project's directory,
`folder` being its path from the project's root with `/` between names (`""` for the
root). Entries come sorted, folders first, then by name ignoring case and a leading dot
(`.github` sits among the g's), never `.git`, each with `ignored` as git reports it
(nothing is ignored outside a repository). At most 2000 are listed, the first in that
order, and `truncated` says there were more. A missing project is `NOT_FOUND`; a folder that is
missing, not a folder, or outside the project's directory is `INVALID_DIRECTORY`.
`projects.checkout({ projectId })` says how the project's own checkout stands against its remote's main:
`{ behind: { branch, remote, count } | null, moved, head }`. `behind` is set where the checkout is on
the branch main is and main is strictly ahead of it, which the runner moves by itself where nothing is in the
way (see agent-workspace.md, "Fetching"): what it reports is what was left, for whatever reason. `moved`
counts the times the runner moved the checkout since it began, and `head` is the commit HEAD is at
(`null` where there is none); a change in either says files on disk may have changed. A project outside a
repository, or with no remote main, is `{ behind: null, moved: 0, head: null }`. `projects.updateCheckout({ projectId })` fast-forwards it on the
person's say, tracked changes allowed, answering `{ ok: true }` (also where there was nothing to move) or
`{ ok: false, said }` with git's reason or the operation in progress; with `path` (revision 23) it updates the repository
nested at that path. `projects.sync({ projectId })` (revision 23) says how each git repository of the project
stands: `{ repos: [{ path, name, branch, behind: { remote, count, why, merges } | null, ahead, landing, moved,
head }] }`, `path` being the repository's folder from the project's root ("" for the one the root is in) and
`landing` what the runner's last move of main brought that nobody has seen (`from`, `to`, `at`, `commits`,
`merges` with `pr`, `own` and `latest`, `files` from the project's root, `filesTotal`, `dependencies: { file, command } | null`, `dependenciesLatest`).
From revision 24, `behind` and `landing` also show where the checkout is on another branch (the runner moves the local
main branch alone there, and Update does the same), and settings' `keepMain` (on by default) turns the runner's own moves off while fetching goes on.
`projects.syncSeen({ projectId, path, to? })` clears the landing of the repository at `path` (a newer one than `to`
stays), for every client.
`sessions.save({ sessionId, state, visitedAt })` replaces a session's `state`, a string the
runner stores with the session without reading it, such as a UI layout, and `visitedAt`,
when the person last visited it (null: never). Sessions list both; the latest visit picks a
project's current session, and the latest of all the project that opens. It holds only
how a client shows the session's terminals, by id: the terminals themselves, their
titles, directories and what they ran, are the runner's own records. Sessions
report `null` until the first save. A state holds at most `maxClientStateLength`
(196,608) characters, and over WebSocket the whole call must also fit in one
`maxWebSocketMessageBytes` (256 KiB) message; both limits are exported from
`@novadeck/protocol`. Once the runner starts shutting down it refuses saves with
`CLOSING`, so shells ending on the way out cannot overwrite the last state; it
saves nothing of its terminals either, after one last save while they still run.

Several clients can show one session, and from revision 4 they share its state without
losing each other's changes. Every write to a session (a save, a change, a rename, an
arrangement) raises its `revision`, which sessions list (absent from a runner from before
it). `sessions.change({ sessionId, writer, base, patch, visitedAt? })` changes the state in
part: `patch` is `{ set: [{ path, value }], unset: [path] }`, a path being object keys into the
state's JSON, which the runner applies to the state as it holds it then (taking each `unset`
out, then putting each `set` value in whole, making objects on the way), without reading
what it means; it answers `{ revision }`, and refuses with `CONFLICT` a state that isn't a
JSON object, or one that would grow past `maxClientStateLength`. `writer` names the client,
and `base` is the revision it made the patch on; the runner passes both on, and
`visitedAt` is kept where given. `sessions.watch()` starts with `{ type: "revisions",
revisions }`, every session's revision by id, and then reports each write as `{ type:
"changed", session, writer, base }` (the session whole; `writer` and `base` are null for
every write but a change, a creation included), latest only where a reader falls behind,
and each removal as `{ type: "removed", sessionId }`, those of a removed project among them. A
client re-lists a project whose session the snapshot says is newer than what it holds, and
every project when the snapshot names a session it doesn't hold or leaves out one it knew,
so nothing written between its listing and its watch is missed. `projects.watch()` gives
the projects as `projects.list` does, `{ type: "projects", projects }`, first and again after
each project is made, renamed, arranged or removed, and each project's sessions in their
order once arranged, `{ type: "arranged", projectId, order }`; the latest of each only where a
reader falls behind. The session order goes there because UIs of revision 4 read
`sessions.watch` as it was then, knowing no other kind. Both changes are open unions from
revision 5: a client drops a kind it doesn't know. The two session procedures are `since: 4`
and `projects.watch` is `since: 5`: a client asks `runner.supports` first, and saves whole
without a feed where the runner has none.

The UI (`frontend/runner-adapter/src/sessions`) changes and merges a state a record at a
time: a terminal's canvas geometry, its hidden mark, its Grid span or its companion bar,
each whole, and anything else whole (the order, or a field a newer build added). It sends
what changed since the state it last knew the runner held, and lays what it hasn't sent,
or sent and hasn't seen back yet, over each change that arrives, so two clients that change
different records both keep their change, two that change one keep the later whole, and a
client's own change coming back changes nothing. What arrives is laid in as a load puts a
saved state back together (`sharedState` in `@novadeck/core`), but only here: what names a
terminal, window or item this client doesn't know yet is left out of what it shows, never
taken out on the runner, and laid in once the client knows it. A client's own changes are
what differs from the state as it last laid it in, loaded it or sent it; one that never had
it takes what arrives whole. Another client's rename shows the same way, and isn't written
back. Where the person looks, the view, the windowed view and the terminal in front, is
each device's own: kept in the page's storage by session, read first on load (the shared
state's, as builds before saved it, where a device has none), and sent only when the person
changes it there, so one client's selection never moves another's.

What another client does to the projects and sessions shows in each client live too, laid in
as the person's own would be and never sent back (`sessions/projects-feed.ts` and
`sharing.ts`): a session it made joins its project's list unopened, with the terminals
already running in it; a project it made is read and joins the switcher; a session or project
it removed goes, the open one handing over as the person's own removal would, with a toast
saying what went and what shows now when it was the one on screen; and its renames and
arrangements, of a project's sessions or of the projects and their pins, are taken as they
come, unless the person's own arrangement is still on its way.

`runner.terminals.watch()` follows every terminal on the runner, across sessions:

```ts
for await (const change of runner.terminals.watch()) {
  if (change.type === "reset") startOver() // a fresh sequence follows
  if (change.type === "changed") show(change.terminal) // includes exit and process
  if (change.type === "removed") forget(change.terminalId)
  if (change.type === "synced") pruneUnreported() // gone unless reported since `reset`
}
```

Each subscription, the first and every one after a reconnection or a retried
refusal, yields `reset`, then `changed` for each terminal, then `synced`, then
changes as they happen: creation, title, size, exit, and the foreground process,
sampled about once a second. Every terminal the runner keeps is reported, including one
it keeps only as saved, as after it restarted, with `started: false` and no shell until
a client restores it; an exited record it lets go is reported again that way. `removed`
reports a closed terminal only. A consumer clears its set of reported terminals on
`reset` and, at `synced`, forgets every terminal outside it.
`reset` comes from the client; the runner's own stream starts at the first `changed`.
The runner keeps at most the latest unread summary per terminal for each watcher, so a
slow consumer skips intermediate states instead of growing a backlog. A refused
subscription, such as `RESOURCE_LIMIT` while the connection has too many calls in
flight, is retried after a delay growing from 200 ms to 3 s. Iteration ends only
when the client closes or on `return()`. A terminal summary's `process`
is its foreground process, such as the shell or a program running in it: its `name`,
and `argv`, the process group leader's command line, on Linux (`null` elsewhere and
before the first sample). It is `null` once the terminal exits and on Windows, where
no foreground process is known. `agent` names the agent (`claude`, `codex` or `agy`) that
reported a session in the shell since its last prompt, so a client can name the
program where `process` cannot; it is `null` otherwise. `nova` is `true` when that agent
(or, for a sleeping terminal, `restingAgent`) is Nova, which the runner tells
from the person's own pi by where its session's transcript lives. The agent is still `pi`; a
client shows Nova's name and mark. It is absent otherwise, and from a runner before revision 22. `cwd` is the directory the
shell last reported at a prompt, or where it started. `title` is, in this order: the
name the person gave the terminal with `create` or `terminals.rename({ terminalId,
title })`; the one the agent that opened it gave through `open_terminal`'s or
`open_agent`'s `title`; the latest title murmur, the opt-in local model, wrote for it; the
one the terminal's own agent gave through `describe`; or the runner's default: the program
it was opened to run (`claude`), else "Terminal", never derived from its handle.
`titleSource` says which: `{ kind: "person" }`, `{ kind: "murmur" }`,
`{ kind: "agent", by: "fox" }` (the opener's handle, or the terminal's own for its agent's
title) or `{ kind: "default" }`. The summary its agent gave through `describe` is not on
the wire: only `agents()` lists it. A terminal the client creates for an
agent's request (`terminals.requests`) passes that request's `requestId` to
`terminals.create`, and takes the title the agent asked for as the agent's.
`terminals.resetTitle({ terminalId })` takes the person's name away, so it is automatic
again (see [Agent messaging](agent-messaging.md#naming)). `terminals.busy()` answers `{ busy, unknown }`: the ids of the terminals, in every session, whose shell holds work a restart would end, and those it could not read, which a client must not take for idle. With no agent that is a program in the foreground, an unfinished line, a background or suspended job. With an agent, whose own process is its session and resumes, it is only work beside or under it: for a bound agent, by the rule that keeps an idle agent from resting (a process under it that it didn't come up with, such as a Codex background terminal or a tool's server, a job of the shell's beside it, the agent suspended); for one not yet bound, the shell's jobs beside it. A process re-parented away from the agent (a double fork) is seen by neither. On Linux and macOS the call reads the system's processes a fixed number of times for all terminals, not once each (Windows reads each shell's tree through the relay), and nothing samples it, so a client asks while someone looks at the answer (every few seconds while a restart's card is open) and when it is about to act on it. Calls that overlap share one read; `terminals.busy({ fresh: true })` waits for a read that starts after the call, so an answer that began before it is never taken for the present. `handle` is its
handle for agents' messages, a word such as `moth` that its project gives it (people read
it as `@moth`); every terminal takes one, even one created with its own title, and keeps
it across renames. No other terminal of the project has it while this one is there (a
terminal made before that rule may share one until they close). A closed terminal's handle
can go to a new terminal of the project an hour after the close, the one freed longest ago
first, once every word has been given; words the project never gave come before those. When
every word is held or resting, they come again with a letter from the end of the alphabet
(`mothz`). Terminals list in creation order: the order their handles were given, which a
reused handle does not change. `handleGivenAt` is when it was given that handle, in epoch
milliseconds; absent (or 0) where that was long ago or is not known. Words written before it
that name the handle meant an earlier terminal, so a client links and colours `@moth` in
chat words and markdown only where the words' own time (a chat entry's or a
message's) is at or after the holder's `handleGivenAt`, and draws it as plain text
otherwise; words with no time are linked as before. For an agent, a call to a handle that
went to a terminal its session may not know (see [Agent messaging](agent-messaging.md#handles))
is refused once, as an error result of the tool (`isError`), naming the new holder and the
closed one; the same call again goes through. `command` is what it was opened to run, and
`lastProgram` the program it last had in its foreground, which a fresh shell resumes
where that is an agent. Windows doesn't tell a terminal's foreground program, so there it
is the agent whose session last bound the terminal, until the shell has shown its prompt
for a second (`processPollMs`), as a sample would tell elsewhere.

`terminals.seen({ terminalIds })` tells the runner which terminals this client has in sight, as a whole list that replaces the client's last: every terminal, running or asleep, the person can really see (in Focus the one displayed; in Grid and Canvas a tile a quarter of which is in view and legible; never one under its chat, minimized or off screen). Each client has its own list, which lapses with its connection (a closed window leaves nothing seen), and a client tells it again after it reconnects. A terminal no client lists is unseen, and only then does the runner do what would move the person's view of it: a harness's dialog held out of view (Claude Code's fullscreen renderer, scrolled up, draws a dialog below the view and says only `Waiting for your answer (ctrl+End) ↓`, on macOS `· fn+↓ to scroll`) that no adapter reads from the request's facts is brought into view by the keys of the adapter's `reveal` (Ctrl+End for Claude Code; `q` for Codex, whose `/diff` pager hides a dialog asked under it and says nothing, and Ctrl-/ where its `/side` conversation has the focus, which holds the root's dialog out of view; Antigravity draws its dialogs over its views and needs none), once for each screen it is held on, once the screen is still (on one that keeps moving, as Codex's turn timer beside its sidebar, once the request has waited unread 6 s, and only once for it; keys an adapter says toggle, as Codex's Ctrl-/, only once for each request), once the terminal has been unseen for 5 s (counted from the runner's start, from the last time a client had it in sight, and from a connection's release, so a window that reloads is not caught between lists) and nothing else holds its input box. It never does this for a terminal in sight. Answering a held dialog from a card does scroll it into view, as the person asked for it. Terminals the runner doesn't have are not an error.

`reported` is the agent's `done` report that still stands, `{ subject, at }`, or null: the
latest `done` of the session bound in the terminal, read or not (from the report log, so
not ended by the Inbox's day), unless the person's
prompt or a message delivered to the agent came after it. It follows the Inbox and those
inputs as they change, so a client's done mark needs no Inbox entry, and looking at the
terminal never ends it. After a runner restart it is the resumed session's until a binding
has ended; Codex and Antigravity bind only at their first prompt, so until then it comes
from that saved session. The agents listing's "reported done" follows the same rule.

`runner.terminals.move({ terminalId, to, handles?, lead? })` moves a terminal to another session
of the same project without restarting it: a running one, or one kept only as saved (a
sleeping agent). `to` is `{ sessionId }`. A lead takes its whole team,
at every depth, in one step; a teammate moved on its
own leaves its lead, and the answer's `left` is that lead's terminal id (null if it had none). The
answer is `{ sessionId, moved, left }`, `moved` listing the terminal asked for and then its team
as `{ terminalId, handle, was }`. Each keeps its handle, which is the project's, unless a
terminal in the target session has it (only terminals made before handles were unique in a
project can): it then draws the project's next, and the handle it left rests an hour. A terminal's `ledBy` and `openedBy` are terminal
ids, so a move leaves its team's links as they are. `handles` (by terminal id) and `lead` (the
id `left` gave) undo an earlier move: a handle is taken back where nothing in the project holds it
and no other terminal freed it within the hour, and the terminal rejoins that lead if it is there, without asking. `terminals.watch` tells each moved terminal as a
`changed` with its new `sessionId`; its Inbox entries and its companion bar's items go with it,
and each running agent hears of it as a notice, with any new handles and the lead it left (a
sleeping agent isn't woken for it). A terminal that is closing, stopping to rest, being woken,
whose agent has a terminal on its way (`open_agent`), whose lead's brief to it hasn't arrived
yet, or that an approval the person hasn't answered names (as the asker or the target) is a
`CONFLICT`, as are the terminal's own session, a session of another project and a session being
removed; an unknown terminal is `TERMINAL_NOT_FOUND` and an unknown session `NOT_FOUND`.
`Moves.apply` (`backend/runner/src/terminals/moves.ts`) lists everything that follows a
terminal, in the order it must, and what deliberately doesn't (messages, which are addressed by
terminal id; briefs, opens and approvals, which refuse the move); a feature that keeps a
terminal's session or handle belongs on that list.

`runner.terminals.upload(terminalId, { name, data })` saves a file pasted into a
terminal on the runner's machine and resolves with its absolute path there, for the UI
to paste into the terminal. The desktop app, whose runner is on its own machine, pastes
a file copied in a file manager by its own path instead, through the host's
`pathForFile`, and uploads only what has none, or a Windows name it can't paste safely. The runner keeps each file in a folder of its own under its
`uploads` option (beside the database for the standalone and desktop runners, a fresh
temporary folder otherwise), readable by its owner only, and removes uploads older than
a week as the next one starts. The client sends the file base64 in parts that each fit
a WebSocket message: on the wire, `terminals.upload({ terminalId, name, data })` starts
it and answers `{ path }`, and `terminals.upload({ terminalId, path, data })` adds the
next part within a minute. A file past `maxUploadBytes` (32 MiB) is
`UPLOAD_TOO_LARGE`, a `path` the runner isn't receiving `NOT_FOUND`, and an unknown
terminal `TERMINAL_NOT_FOUND`.

The MCP `ask`, `tell` and `done` tools add questions and updates to the Inbox. In a Novadeck
terminal the server's `instructions` say when each serves: `ask` is a copy of every
question the agent's turn ends waiting on; everything put in the Inbox is an extra copy,
so the reply still says it in full and never mentions the Inbox; `tell` is for news such
as a milestone; `done` is the agent's own short report when the task it was given is finished,
not when it answers a question or finishes a step. With a lead, the agent uses them all the
same and also sends its lead the same. Claude Code reads the instructions up
front, before it loads a tool's description; the prompt-time notice every harness gets says the
same for Antigravity, which reads none. A client follows
all active entries across projects and sessions, answers an ask, or marks tells and done
reports read:

```ts
for await (const entries of runner.inbox.watch()) showInbox(entries)
const entries = await runner.inbox.list()
await runner.inbox.answer(askId, { type: "reply", option: null, text: "Use green" })
await runner.inbox.answer(actionAskId, { type: "done" })
// An ask of several questions, from revision 9: an answer per question, in its order.
await runner.inbox.answerQuestions(questionsAskId, [
  { options: [0], text: "" },
  { options: [0, 2], text: "but no shooters" },
])
await runner.inbox.read(updateIds)
```

Listed entries are the open ones, and the ten that resolved last (an ask answered, dismissed or
replied to, a tell or done read, either ended with its session or terminal, whether or not the
terminal is still there): those carry `settled`, with
`how`, `at` and, on an answered ask, the person's `answer` as a line. An ask its agent
withdrew isn't listed.

An entry includes its id, terminal, project and workspace session ids, exact agent
session, handle, creation time and `content`: `{ kind: "ask", ask }` or
`{ kind: "tell", subject, body }` or `{ kind: "done", subject, body }` (a tell's fields, and
the report an agent called `done` with). An ask's shape is text, up to three options, or an
action for the person to run. Secret shapes are unavailable. `answer` rejects stale or
already answered asks with `CONFLICT`, invalid answers with `ANSWER_FAILED`, and a
full message queue with `RESOURCE_LIMIT`. Resolving the ask and storing its answer are atomic;
answers arrive later through ordinary message delivery. `read` affects tells and done reports only and takes
at most 1,000 ids per call. A done report, like a tell, outlives its agent and turns into
Messages history once read, and goes with the usual day. The report that still stands
(`TerminalSummary.reported`) is read from the report log, which keeps an agent session's
latest reports for as long as its terminal is open or History keeps it. `watch` resubscribes with a fresh listing on reconnect.

The MCP `feedback` tool drafts feedback about Novadeck for the app's feedback card. Drafts
are no Inbox entries: the runner holds them in memory only, one per terminal (a new call
replaces it), past the agent session and the terminal, until the project is removed or the
runner restarts. `feedback.watch()` follows the waiting drafts, oldest first (id, terminal,
project, session, agent, handle, time, kind, text, `asked`). The client calls
`feedback.settle({ id, outcome })` (`"sent"` or `"discarded"`) once it sent one or the person
discarded it; the runner sends nothing and the agent isn't told; an id it doesn't hold is
`NOT_FOUND`. `feedback.ask({ terminalId, hint })` relays the person's request for a draft to
the agent in a terminal as a message from them; the draft that follows, once it reached the
agent, has `asked: true`. An unknown terminal is `TERMINAL_NOT_FOUND`, one with no agent
session bound `NOT_FOUND`, one whose earlier request still waits `CONFLICT`. See
[Agent messaging](agent-messaging.md), "Feedback drafts".

Agents in a project's terminals message each other (see
[Agent messaging](agent-messaging.md)); the runner API lets a client see and steer it:

```ts
const messages = await runner.messages.list(terminalId)
// { terminalId, handle, delivery, paused, threads: [{ id, peer, hops, idle, held, heldFor, stopped, messages }] }
await runner.messages.pause(true) // or false to resume
await runner.messages.release(threadId) // a thread held as a loop
await runner.messages.stop(threadId) // end a thread: nothing more of it is delivered
for await (const listing of runner.messages.watch(terminalId)) show(listing) // as it changes
```

`messages.list(terminalId)` gives a running or exited terminal's handle, its delivery
state (`unbound`, `fresh`, `working`, `settled`, `ringing`, `drafting` or `unknown`), whether
messaging is paused, and its threads, newest first, each with its `peer`, the other party
(a terminal's agent, `{ kind: "agent", terminalId, handle, agent }`, or the person,
`{ kind: "person" }`; the terminal is the `terminalId`, and the `handle` is how it reads there),
its hops so far, its idle messages in a row (sent while neither end worked, see
[Guards](agent-messaging.md#guards)), whether it is held and why (`heldFor`: `"loop"`, or
null when not held or for a hold carried over from the twelve-hop rule), whether the person stopped it, and its messages, oldest first: id, hop, its `from` and `to`
parties (a recipient agent's `agent` is never null), text, when sent, state (`queued`, `leased`, `delivered`, `held` or
`gone`), why it is held (`paused` or `release`), and when delivered. Inbox history
adds optional `inbox: "ask" | "tell" | "done" | "answer"`; the person in it is `{ kind: "person" }`.
Ask, tell and done traces also have `inboxState`: `open`, `answered`, `read`, `withdrawn`,
`gone` (the asking session ended, or did not come back within two minutes of a runner restart), or `undelivered` (the person's reply went gone before
reaching the agent). A reply already delivered stays delivered when the session ends.
Trace outcomes are separate from delivery state, so a withdrawn question (by its agent, or by Novadeck when the person wrote to that agent in its terminal) remains an
already-received history entry.
Ask and tell entries are delivered history; answers show their real delivery state.
These person threads have no loop hold, release or stop control, and list `idle: 0`,
`held: false` and `heldFor: null`. A terminal the
runner doesn't hold is `TERMINAL_NOT_FOUND`. `messages.pause(paused)` pauses messaging
across the whole runner, every project and session, keeping the switch across
restarts: waiting agent-to-agent messages are held, and wait in order again once resumed.
Person replies to Inbox asks bypass the pause and have their own fifty-reply waiting
capacity, independent of the fifty waiting peer messages. The person's note allows up
to 4096 characters and must also fit the 8192-byte encoded delivery budget; a size error
asks the person to shorten the reply and leaves the ask answerable.
`messages.release(threadId)` ends a thread's hold, and the pair's other threads' (`held`
false, `heldFor` null), lets their held messages wait to be delivered and starts their idle
counts afresh (a release of a thread with no hold, `held_from` null, leaves its count), and a stopped thread no longer stopped; an unknown thread is
`NOT_FOUND`. `messages.stop(threadId)` stops a thread, ending any hold: its messages not yet
delivered or leased are `gone`, their senders told (once, through the MCP tools' answers) that the
person stopped it, and a send that would continue it, in either direction, is refused
until 10 minutes after the later of the stop and the thread's last message (a refused send
does not extend them) or the person releases it, the listing's `stopped` holding only
meanwhile; a leased message is left to finish, the recipient is told nothing,
stopping a stopped thread does nothing, and an unknown thread is `NOT_FOUND`. Each refuses with
`CLOSING` once the runner is stopping. `messages.watch(terminalId)` streams what
`list` says, then again on each change to the terminal's threads, messages or delivery
state, and on each pause or resume, a burst of changes within one tick as one listing;
a reader that falls behind gets only the newest listing, never one equal to the last it
read. A watch's listing may come before or after the `pause` or `release` call that
changed it answers. It ends when the terminal is closed or let
go; an unknown one is `TERMINAL_NOT_FOUND`. The client's `messages.watch(terminalId)`
resubscribes across reconnections and ends once the terminal is gone.

Calls made while reconnecting reject with `DISCONNECTED`; input and creation are
never retried automatically. Each client sends a random client ID in its handshake,
so when it reconnects after a link only it saw fail, the runner releases the stale
connection immediately instead of after missed heartbeats, and the attachment
reclaims control. Opening a connection and completing its handshake time out after
ten seconds (`timeout`). `connectRunner` accepts a `signal` to cancel the first
connection; it does not retry that one, so a UI can report a wrong URL or token.
A MessagePort transport detects a closed runner through the port's `close` event,
which Electron and Node.js provide. `attach(id, { mode: "observe" })` follows a terminal
without controlling it; its `write` and `resize` reject with `CONTROL_REQUIRED`.

### Serving a runner

`@novadeck/runner` separates the runner from how clients reach it: the runner holds its
clients' sessions (`runner.sessions`), and the wire's transports serve them:

```ts
import { maxWebSocketMessageBytes } from "@novadeck/protocol"
import { createRunner } from "@novadeck/runner"
import { servePort, serveWebSocket } from "@novadeck/wire/server"

const runner = createRunner({ database })

// Deployed: token-authenticated WebSockets at /api/rpc on an HTTP server.
const sockets = serveWebSocket(runner.sessions, {
  path: "/api/rpc",
  token,
  origins,
  maxPayloadBytes: maxWebSocketMessageBytes,
  sendBudgetBytes: runner.snapshotBytes + 8 * 1024 * 1024,
})
httpServer.on("upgrade", sockets.upgrade)

// Bundled: one trusted client per MessagePort, such as an Electron renderer's port
// to a utility process. Holding the port is the credential.
const dispose = servePort(runner.sessions, port)
```

The CLI (`pnpm --filter @novadeck/runner start`) and `startServer` from
`@novadeck/runner/server` compose the WebSocket form with the HTTP status
endpoint and the runner's own page (`servePage`, `src/page.ts`). They check the owner's token and the runner's devices' own credentials
(`verify: (token) => tokenCheck(owner)(token) || (runner.device(token) ?? false)`), as
[Devices](#devices) says.

### Devices

A standalone runner tells its clients apart by the credential each proves in its
handshake. `NOVADECK_TOKEN` is the **owner's**: every client that has it, and the desktop
app's own MessagePort, is the owner, as before devices. A **device** has a credential of
its own, which the owner gives it and can revoke without touching the token or any other
device. A device's credential grants what the owner's does (its shells are the runner's
user's); what tells them apart is who may add and revoke devices.

- **Its credential** is `ndd_<id>_<secret>`: 16 random bytes of id and 32 of secret, each
  in base64url (70 characters in all), given as the handshake's `token`, as the owner's is.
  The runner keeps the id, the name and a SHA-256 hash of the id and secret, never the
  secret: the secret is 256 random bits, so a leaked hash can't be guessed back however fast
  each guess is, and neither a slow derivation nor a key kept beside the database would add
  to that. It looks a device up by its id and compares hashes in constant time, hashing as
  much for an id it doesn't have. The owner's token is checked first and always, as before.
  A credential has no expiry and doesn't rotate by itself: revoke it and mint another. The
  table keeps an `expires_at` for credentials that expire, as pairing may give; a device past
  it is refused as `expired`.
- **The handshake** takes the credential in `token` and answers, beside `epoch` and
  `protocolVersion`, the `device` (`{ id, name }`) the connection proved itself as; none for
  the owner. An older client ignores it.
- **`devices.mint({ name })`** answers `{ device, credential }`, the credential once: the
  runner can't show it again. The owner's only (`FORBIDDEN` to a device, which, unlike
  `UNAUTHORIZED`, leaves its connection up); 64 devices at once, then `CONFLICT`. The wire's
  gate refuses it, before the input is read, by the runner's `permits`
  (`backend/runner/src/permits.ts`): what each principal, the owner or a device, may call.
  **`devices.list()`**, to any connection, gives the devices not revoked, oldest first, each with `createdAt`,
  `lastSeenAt` (its last handshake or session end) and whether it is `connected` now, and from
  revision 39 the page it is bound to (`origin`, null for none) and the linked runner that asked
  for it (`from`, null for one signed in here).
  **`devices.revoke({ id })`**: the owner or any device may revoke any device (from revision
  39; before, a device only itself), as a device can already run anything here and a lost
  phone must be removable from another device. **`devices.rename({ id, name })`** (39) answers
  the device renamed, open to the same. The first three are new in revision 6 (`since: 6`).
- **Revoking** ends the device's sessions at once: their calls are refused, and their sockets
  close a moment later (`revokeGraceMs`), so a device that revoked itself is answered first. The client's reconnection is refused `UNAUTHORIZED` with `{ reason: "revoked" }`, as
  is every later handshake that proves the revoked credential, since its row stays; one that
  doesn't prove it is told nothing more than a wrong token is. The UI's splash then says the
  device was signed out of the runner, and that its owner can let it in again, with a new
  credential.
- **What it doesn't contain:** a device has the runner account's shells, so one that turned
  hostile could have read the owner's token from the runner's environment. Revoking ends its
  credential, not what it did; rotate `NOVADECK_TOKEN` too if a device may be compromised
  (SECURITY.md, "Terminal Runner").
- **Logs** name a device by its id (`client.connected`, `client.closed`, `device.minted`,
  `device.revoked`, `device.refused`), never by its credential; a refused credential is
  logged only for an id the runner has.

The first device gets its credential from the owner: a client with `NOVADECK_TOKEN` calls
`devices.mint` (`runner.devices.mint(name)` in `@novadeck/runner-client`), or signs a phone or
browser in by a link (below).

#### Signing in a phone or browser

A web page the runner serves becomes one of its devices by a sign-in link (revision 39;
architecture/multi-runner-frontend.md, "Step 3b"; `devices/sign-in.ts`):

- **The link.** `devices.invite()`, the owner's or a device's, answers `{ url, code, expiresAt }`:
  a one-use code, good for ten minutes and kept in memory only (16 at once, the oldest dropped),
  and the runner's page with it in the fragment, `<page>/#sign-in=<code>`, so it never reaches a
  log. The page is `NOVADECK_PUBLIC_URL`'s origin over `https:` (or `http:`; `wss:` is `https:`);
  a runner without one is a `CONFLICT`. The code is 16 of Crockford's base32 letters (80 random
  bits) in four groups, as `K7QM-2D9X-PR4T-HV8N`, short enough to type: `readSignInCode` in
  `@novadeck/protocol` reads one as the person types or pastes it (any case, spaces and dashes
  anywhere, O as 0, I and L as 1, or the whole link), into the only form a handshake takes. The
  runner's command prints one: `pnpm --filter @novadeck/runner start sign-in`.
- **Where the page says to make one.** `GET /api/status` answers `{ status: "ready", command? }`:
  `command` is what a person runs the runner by in its shell: the file name of
  `NOVADECK_SERVER_COMMAND`, which `novadeck-server` sets to itself. The sign-in page names
  `<command> sign-in` as a way to a code only where it is told one: a desktop app's runner, or one
  run from the repository, says none, and the page then points to Preferences alone rather than
  guess.
- **Trading it.** The page posts it to the runner's listener, `POST /sign-in` with
  `{ code, name }` (`account.ts`), from the runner's own page or a `CORS_ORIGINS` one (the
  request's `Origin`; a trusted one elsewhere, as `pnpm dev:web`'s, gets credentialed CORS). It
  spends the code and answers `{ device }` with the device's credential in a cookie: a device
  named as the page names itself ("Firefox on Android") and bound to the page's origin. The cookie
  is `novadeck-device-<runner id>` (runners on one host share a browser's cookies), `HttpOnly;
  SameSite=Strict; Path=/`, kept 400 days, and `Secure` wherever a browser keeps a Secure cookie:
  an `https:` page or a loopback one (`127.0.0.1`, `localhost`, `[::1]`). A page over plain
  `http:` elsewhere, as a LAN address, would never get a Secure cookie back, so its cookie goes
  without (a deliberate exception: serve a page over the network over `https:`). Refused, it is
  `{ error }`: `origin` (403) from any other page or none, `input` (400) for a body that isn't
  one, `code` (401) for a code spent, expired, never made or mistyped, `off` (403) with Machines
  off, `full` (409) at 64 devices. `off`, `full` and a device the store can't keep leave the code
  good. A body over 4 KB is `input` before it is read further, whether or not it says its
  length. A page whose request still carries a cookie proving a device of that page, not signed
  out (a link opened in a browser signed in already), signs in as that browser again: the new
  device replaces it, keeping the name it goes by, and it is signed out (as `devices.revoke`, so
  on every linked machine too) and no longer listed; at 64 devices it frees its own row, so it is
  not `full`. A request carrying none is another browser, as a second one is.
  `POST /sign-out` signs the cookie's device out (as `devices.revoke`) from its own page
  and clears the cookie: 204, or 401 `{ error: "signed-out" }` for a cookie that proves nothing
  there, cleared too. Every cookie of the runner's name is tried, so one another page on the
  host set beside it shuts no one out. Another site's page can call neither with the cookie: a
  browser sends a SameSite=Strict cookie on no request another site starts, and its `Origin` is
  refused (403) as it is at the WebSocket upgrade.
- **A device bound to a page** (`devices.origin`, schema 30) proves itself at the WebSocket
  upgrade by its cookie (a handshake with no `token`), and is admitted only from that page: from
  another `Origin`, or none, it is refused as a wrong credential is, and logged. A token given
  counts over the cookie. A device bound to no page, as one the owner minted or a desktop app's,
  goes anywhere the listener lets in. The listener lets in, beside `CORS_ORIGINS`, the runner's
  own page and every page a device not revoked is bound to, asked at each upgrade.
  `devices.me()` answers the calling session's own device (null for the owner's), so a page
  signed in by a cookie it can't read knows which listed device is itself.
- **Machines switch.** Making a link, and trading one, are refused unless the person's
  Machines switch is on here: the UI's `machines` person preference, which every
  frontend carries to the runners it follows, read as `"true"`. The runner's command `sign-in`
  turns it on (stamped now, as a change in a window is) and says so: asking for a link on one's
  own server is opting in, so a server no desktop follows works too. Turned off, devices signed in
  keep working: the switch hides the feature, it revokes nothing. Turned off on one device, it
  stays off: a device that was away and held it on takes the forgotten value rather than giving
  its own back (`frontend/core`'s `syncPerson`, for every person preference).
- **Sign-ins told.** Each page signed in is a notice (`devices.signIns`, a live list of the
  newest 16, newest first: `{ id, device: { id, name }, at, read }`, kept in the store,
  `device_sign_ins`), told once for the person, not once per frontend: `devices.readSignIns({
  ids })` marks them read for every frontend, and a device the owner signs out has its notices
  read too (one signed out by itself or another device keeps them unread, from revision 48).
  From revision 48 only the owner marks them read: a device is FORBIDDEN, so one that signed in
  by a link someone else saw can't read its own notice before the person does. A frontend that
  isn't the owner (a page, another machine's app) keeps its reads to itself.
  The UI turns them into Inbox notes ("Firefox on Android signed in through vps"), naming the
  device as `devices.list` calls it now, and as the notice does once it is signed out.
- **Its door.** `devices.door()` says where a phone or browser comes in through this runner:
  `{ url }`, its page, or `{ reason }`: `desktop` (a desktop app's runner, no listener),
  `no-address` (no `NOVADECK_PUBLIC_URL`), `no-page` (no page build to serve), `off` (Machines
  off). A machine's door reaches the runners linked to it over the link (`machines.list`'s
  `door`), `unreachable` while its link is down and `no-page` from a runner before 39.
- **On linked machines** a page holds no credential, only tickets: `machines.credential` from a
  device whose session has an origin names it to the machine (`link.device`'s `origin`), which
  keeps a device row for that page (`origin`, and `from`, the runner that asked) and answers a
  ticket, `ndt_` and 32 random bytes with `expiresAt`: good for one handshake there, as its
  `token`, within two minutes, from that page only, kept in memory as its SHA-256 (256 at once, 4 per page, its oldest dropped).
  A ticket spent or expired is `UNAUTHORIZED` with `{ reason: "ticket" }`, and the page asks for
  another; one from another page is refused, and spent. The row's own secret is discarded. A
  machine before 39 would mint a credential good from anywhere, so it is `refused: "outdated"`.
  A page holding the owner's token (as `pnpm dev:web`'s) goes there by an id of its own, derived
  from the app's and its origin, so it and the desktop app never replace each other's row.
  Agents' relays never use these credentials: they reach the runner over its local socket, each
  with its terminal's own token ([Relay protocol](#relay-protocol)).

### Machines

Runners link to each other as **machines** (architecture/multi-runner.md, step 1): each link is
one WebSocket on `/api/link`, which one runner dials and both serve and call on (wire's
`dial`, `serveLinks` and `inbound`, libraries/wire/README.md, "Links"). Over it, linked runners
tell each other their agents and projects, and carry their agents' messages (step 2, below).

- **Inviting.** `machines.invite()` answers `{ runner, url, invite, expiresAt }`: this runner,
  the link URL others dial it at, and a one-use invite, `ndi_<id>_<secret>`, good for ten
  minutes and kept in memory only (16 at once). The URL comes from `NOVADECK_PUBLIC_URL`, the
  address others reach this runner at, its `/api/link` over `ws:` or `wss:`; a runner without
  one makes no invite by this call, `CONFLICT`, though it can join others.
- **Through a relay.** The `novadeck` command's invite can name a place on a relay instead:
  `wss://<slot's host>/api/link?slot=<slot>&host=<host key>` (`relayLinkUrl`, `readRelayLink`), in
  the same code and the same `url` fields. The joiner opens an end-to-end channel to that host key
  (`tunnel/peer.ts`) and carries the link over it, with the same invites and credentials; a window
  reaches the machine the same way, from the main process. The relay reads neither.
  - A link has its own slot, host key and connection on the relay (`tunnel/link-relays.ts`),
    apart from the one phones pair on: turning that on or off, sharing a slot, "Forget paired
    devices" and choosing another relay leave it alone. The link stays at the relay it was made
    through until it is removed.
  - That connection is on while an invite is good (ten minutes) and while a machine linked
    through it remains, and two minutes past either, for a machine to hear that its link is over.
    It is on whatever `tunnel.get` says is enabled; on the desktop app, with Machines on.
  - A relay with one address for all serves one slot, so there a link uses the phones' slot and
    key, and comes in on the tunnel while that is on. Such a link shares no phones
    (`insecure-link`), as it couldn't carry a change of that very slot. Once the relay moves to
    a new slot ("Forget paired devices", or a change of who shares phones), machines linked at
    the old one have to be removed on both sides and linked again.
  - One linked machine holds at most 8 connections of each kind, its link's and its windows'.
- **From the command line**, for a runner no UI reaches: the runner's command with `invite`
  (`pnpm --filter @novadeck/runner start invite`, or `node dist/cli.js invite`) asks the runner
  running here, as the owner, and prints an invite code, one line holding the URL and the
  invite (`<url>#<invite>`, `inviteCode`); with `join <code>` it links that runner to the one
  that made the code. With `sign-in` it prints a sign-in link for a phone or browser (see
  [Signing in a phone or browser](#signing-in-a-phone-or-browser)). The desktop app's Preferences > Machines takes the same code.
- **Joining.** `machines.join({ url, invite })` on the other runner dials `url` with the
  invite as the handshake's token and calls `link.pair` with its identity. The listener mints
  it a link credential, `ndl_<id>_<secret>` (a device's in shape, hashed under its own
  label), bound to its runner id, and answers its own identity; the joiner checks that it is
  the runner the handshake named, keeps the link, and from then on dials it for good with the
  credential, backing off while it is refused and trying again after any loss. A spent,
  expired or mistyped invite is `FORBIDDEN`; a runner that can't be reached, too old to link,
  or this runner itself, a `CONFLICT` saying so. A runner linked already is a `CONFLICT` too,
  on either side: an invite adds a machine and never takes over one, as anyone a runner greeted
  knows its id, so to link again the person removes the link first (on either side, which tells
  the other: see removing, below). Only the
  same joiner may pair again with the same invite, its answer lost, which drops the credential
  it was given before. An invite is spent once a connection proved the credential it gave.
- **Greeting.** The first call of every connection, both ways, is `link.hello({ runner })`:
  the caller names itself, by the id its credential is bound to (another is `FORBIDDEN`) and
  its name now, which the other keeps. Until it passes on a connection, any other `link.*` is
  `FORBIDDEN`. A machine is `connected` once both directions greeted, `partly-linked` while
  one has; else `connecting` before its first connection, `refused` when the other refused it
  (its credential revoked there, or another runner answered at its URL), `incompatible` when
  one is too old for the other, `unreachable` otherwise. The state is an open enum: a UI reads
  a later one as `unreachable`.
- **Tunnel readiness (revision 50).** The dialler reports `verifiedWss` on
  `link.pair` and `link.hello` for a verified TLS connection. Only a new
  credential paired that way can get `securePair: true`. Existing links
  retain their messaging and device calls. `link.tunnel` answers `insecure-link`
  without both pairing and current connection evidence. Revisions 50 and 51
  read the request and answer `outdated`. From 52 both greetings must also
  pass on this connection before a pool exchange. New adoption follows the
  Machines switch. A runner started with `tunnel.adoption: false`
  accepts no new members. A configured tunnel needs relay protocol `v1` to
  host phones or admit a machine. If the relay lacks it, the linked machine
  reports `update-relay`. Existing pools still exchange decisions, revocations
  and confirmed state.
- **Admission (revision 52).** Pairing links the machines for messaging.
  For phone access, the joining owner requests `machines.joinPlan({ id })`
  and confirms `machines.joinPool({ tx })` after seeing the destination slot,
  roster and phone count. A pending preview returns `CONFLICT` until it arrives.
  On the destination, the owner or a signed-in device reads `machines.admissions`
  and calls `machines.approve({ tx, digest, allow })`. Both decisions bind
  the exact link and roster. A new plan needs new approvals. A configured
  machine cannot give up its slot at revision 52.
- **Link admission (revision 54).** With adoption enabled, the runner that
  redeemed the invite sends `linkIntent` on a verified link, including after
  reconnect or upgrade. Both ends check the original credential, issuer and
  redeemer. Two unconfigured machines wait until one enables access. A
  configured singleton joins a larger group. Between two configured
  singletons the redeemer joins the issuer. Two groups cannot merge.
  A revision 53 endpoint keeps explicit admission. Other members receive
  the existing admission and vote messages.
  If a join would sign phones out, the owner's `machines.watchPool()` lists
  a `confirmations` entry for that peer on each endpoint. Fetch
  `machines.linkPlan({ id })` for the resulting roster and affected phone
  count. Only an owner can confirm the displayed `{ tx, digest }` with
  `machines.confirmLink`, using the same session that fetched the plan.
  This applies at both ends. A signed-in device can link machines without
  signing phones out.
  A changed credential, roster or affected key set needs a fresh review.
  A join with no sign-outs proceeds without a prompt. A removal fences
  surviving links across the cut, including after restart. Linking again
  with a new invite supplies a new credential. Until then the machine row
  reports `pool: "conflict"` with `poolProblem: "link-again"`. A sponsor
  checks the proposal before acknowledging a linked request. Other
  `poolProblem` values distinguish a roster at its `member-limit` and a busy
  admission queue (`admission-full`). Only the relay reports `slot-full`.
  A runner that cannot read its exclusions reports `sharing-settings`
  and keeps automatic sharing off. A fresh credential cannot repair that.
  From revision 55, `blocking` names the runner that failed to read its
  settings. Only an explicit `machines-off` response sets `machinesOff: true`
  beside `pool: "pending"`. A missing reply stays pending. Revision 54 peers
  receive `pending` when Machines is off and keep retrying every 15 seconds.
  When the issuer's roster changes it sends `linkRetry` on a held link.
  Turning Machines back on also sends `linkRetry` to each redeemer that
  received `machines-off` on the same live session and credential.
  The redeemer checks the live credential and repeats its own negotiation.
  It also retries after 90 seconds (15 for a full queue or Machines off), doubling the
  interval up to 15 minutes. Exclusions and unreadable settings stay put.
- **Who may call what.** `link.*` are marked `scope: "link"` in the contract, which
  `contract.json` keeps and the compatibility check reads with runners at both ends. The
  runner's `permits` serves them to a linked runner alone, which may call nothing else, and
  `link.pair` to an invite alone, its only call. `machines.*` are the person's: the owner's and
  a device's, as a device can already run any command on the runner. The link path takes only
  a link credential or an invite, never the owner's token or a device's, and refuses any
  `Origin`: no browser page dials it.
- **Each machine** (`machines.list`, `machines.watch`) is its runner `id` (the key), its own
  `name`, its `word` here (its name folded as a project's is, made distinct as `ubuntu-2`;
  `machines.rename` changes it, folded, `CONFLICT` if another has it), the `url` this runner
  dials it at (null where it dials here), its `state` and `since`.
  From 52, `pool` reports phone readiness separately from the link state.
  Treat an unknown value as `pending`. Optional `blocking` names a runner
  that needs an update, including one reached through another machine.
- **Pool view (revision 53).** Check support for both `machines.pool()` and
  `machines.watchPool()`. Each returns the entire committed roster, including
  this runner and indirect members, with readiness and pending admissions.
  The watch starts with a fresh snapshot and replaces it on each change.
  At revision 54, an indirect member names its first hop by runner id in `through`.
  From revision 55, an indirect member outside the component that Forget can
  reach also has `away: true`. Check the first hop's link state separately from phone access.
  Only the owner sees outgoing requests. A directly signed-in device may
  read the view. A ticket or a credential minted through another runner
  cannot. Reading grants no consent. Use the same session to fetch the
  exact preview before approving it. Match a change by transaction id and
  wait for `finished` with a known outcome. A commit can still be delivering
  to other runners. `lastChange` keeps the last finished outcome across
  reconnects. A missing request or a disconnected watch proves nothing.
- **Pool removal (revision 52).** `machines.removePlan({ id })` returns the
  transaction, the machines beyond the cut and those away. Since revision 54
  a split also gives `keep` and `phones` for the side that pairs again. A split needs
  `machines.removePool({ id, tx })` against the same preview. The initiating
  side takes a fresh slot and the far side keeps its phones. Ordinary removal
  still works where no split is needed. A retired link can finish its exact
  revocations and decision receipts until release. Owner tunnel status and
  watch include `removal` while delivery is pending.
- **Removing an ordinary link.** `machines.remove({ id })` takes the machine off the list at once and ends the
  link's sockets; what waits on that runner goes, as do the devices minted at its asking. From
  revision 38 the other runner is told to forget the link too: the link is kept, marked removed
  (`links.removed_at`, schema 29) and going by the runner's id so its word is free, on a fresh
  connection, only for that: its own hello here is refused meanwhile, as one never linked. Once
  this runner's hello passes there, the revokes that wait for it go first (`links.revokes`, a
  device revoked meanwhile included), and the drop waits until it took them; then `link.drop()`,
  after which the other runner forgets the link as its own
  remove would, ending its sockets once the answer is out, and this one deletes the row. Where
  it can't be reached, that waits for its next connection, after a restart too, for 30 days. A
  removed link refused by the other runner (its credential unknown there: it forgot the link
  already; not another runner answering at its address) is deleted too, and a runner before 38 isn't told: it forgets only its own side, and
  shows the other `refused` if it dialled, `unreachable` if it was dialled. Joining a runner
  removed here waits up to 8 s for it to be told; one still holding the link then is a
  `CONFLICT` saying it hasn't heard yet, where it refuses as linked already. A runner that pairs again with an invite of this one's
  had forgotten the link, and is linked again.
- All are new in revision 35 (`since: 35`), `link.drop` in 38. The links are kept in the
  workspace's `links` table (schema 26); invites and states are not.

#### The person's frontends on linked machines

A frontend follows every machine its own runner is linked to, as a device of each
(architecture/multi-runner-frontend.md, "Credentials"; `links/devices.ts`). All of this is
`since: 37`.

- **Asking.** `machines.credential({ id, asked? })`, the owner's or a device's, answers
  `{ credential }`: a device credential on the machine `id`, which the frontend gives as the
  handshake's `token` when it dials the machine's `url`. The runner asks that machine over the
  link, `link.device({ device, revoke: false, asked? })`, naming the caller as it keeps it: the
  owner's connection is this runner's desktop app, `{ app: <id> }` (an id the runner mints once
  and keeps, `identity.app`), named "<runner name> app" there; a device is `{ id, name }`, named
  as it is here. Where there is none, `credential` is null and `refused` says why:
  `signed-out` (below), `unreachable` (the link isn't up now) or `outdated` (that machine is
  below 37), an open enum whose later values read as `unreachable`. A machine not linked is
  `NOT_FOUND`; that machine's own refusal (as many devices as it keeps) a `CONFLICT` in its words.
- **One per frontend per machine.** The machine keeps the device row beside the asking runner's
  id and the frontend's (`devices.via_runner`, `via_device`, schema 28). A new mint for the same
  frontend deletes the earlier row and ends its sessions: a stale copy of the earlier credential
  is then unproved, which a frontend answers by asking again. Such a device follows machines
  from the runner that asked for it: `machines.credential` refuses it (`FORBIDDEN`), so a
  credential never outlives the person signing the frontend out where it began. A machine keeps
  the newest 256 revoked rows a linked runner asked for, and forgets every row minted at a
  runner's asking, ending their sessions, once that runner is no longer linked.
- **Signed out there.** A row the person revoked on that machine is never minted over unless the
  call says the person asked (`asked`, their "Sign in again"): until then `link.device` answers
  `{ credential: null }`, and `machines.credential` `refused: "signed-out"`. Its handshake there is
  refused `revoked` meanwhile, as any revoked device's.
- **Renamed here.** Renaming one of this runner's own devices renames the rows linked machines
  keep for it (`link.names({ devices: [{ id, name }] })`, revision 40): at once over every link
  up, and, each time a link comes up, every device's name, so a machine away hears it once it is
  back; nothing waits in the store. A machine renames only rows it keeps for the caller's devices,
  and skips other ids; one before 40 keeps the name it was given. `machines.credential` names a
  device as it is called now, not as it was when its session began.
- **Signed out here.** Revoking one of this runner's own devices revokes it on every linked
  machine (`link.device({ device, revoke: true })`; one the machine never minted is nothing to
  do). A machine that can't be reached then is told once its link is up: the revokes wait in
  `links.revokes` (schema 28), at most 256 a machine, oldest dropped first.
- **Linking from a frontend.** `machines.invite`, `join`, `rename` and `remove` stay open to a
  device as to the owner (a device can run the runner's own command line anyway), so a frontend
  can link two servers itself; from revision 39 a device may also revoke and rename any device,
  and make a sign-in link.

#### Messages between linked runners' agents

An agent messages one on a linked runner by its address, `fox@api`, as one of another project
here (architecture/multi-runner.md, step 2; [agent messaging](agent-messaging.md)). Only
different projects: a project on both runners (by its id) is this runner's own, and a bare
handle stays local. The links carry it; each runner's messaging judges and keeps its own end
(`messaging/linked.ts`, `links/messages.ts`). Every `link.*` below is `since: 36`,
`scope: "link"`; each output is open (an `openEnum` or `openUnion`), as two runners skew
further apart than a UI and its runner. No instant crosses a link, only durations in seconds,
each read by its reader's clock.

- **Rosters.** `link.roster()` streams the runner's agents (`linkedAgent`: each terminal that
  runs an agent or was opened to, in any project, as `agents` describes it, with whether a
  message reaches it, `takes`) and projects (`id`, `name`, `word`; `home`, `generation`,
  `held`, `resting` say only this runner's own until hosting), then `synced`, then each change,
  read again each second as `link.follow` is. A handle another terminal held before carries `reused`
  (when it was given, when the earlier one closed, its title), which the reuse guard reads.
  The other runner keeps the last roster (`links.roster`, schema 27), so
  addresses still resolve while it can't be reached. `machine.projects` names a machine's
  projects this runner doesn't have (at most 1000), and `machine.waiting` how many messages wait
  for it to accept them.
- **Addresses.** `send`'s `fox@api` finds the project by its word among this runner's projects
  and the linked runners', one project once by its id; a word two share goes to this runner's
  own, then the caller's own project, else is refused naming them. `agents` lists the linked
  runners' projects among "Other projects", and `in: "api"` lists their agents as the roster
  said.
- **Posts.** A message for a linked runner's agent is checked as a local send's sender half
  (its size, a stopped thread, the 10 s duplicate, the rates) and kept in the local state
  `remote` for its whole life, out of the local sweeps' way. It goes on the link's post queue,
  one link's posts in order, as `link.post({ id, thread, hop, run, quiet, from, to, text, age })`:
  the recipient's runner runs the recipient half (the terminal and its agent, `untrusted` hooks,
  a stopped thread, 50 waiting, the delivered size, the loop rule with both ends' `quiet`, its
  pause) and keeps it as an ordinary message from a remote sender (`from.runner`), or refuses it
  (`ok: false`, a `reason`: an answer, not an error). The same id from the same runner answers
  where it stands. A message id minted for another runner is `m-` and 24 characters; a shared
  thread's id (`messageThread.shared`) is 24, minted by its first sender and kept beside each
  runner's own.
- **The wait.** `send` waits up to 3 s in all for its posts' answers, within the MCP call's
  8 s: accepted, it answers as a local send does (queued, held, being woken); refused, nothing is
  kept on either side and the answer says why; unanswered or unreachable, "kept, it goes once
  vps can be reached". A post refused later makes the message `gone`, told to its sender once.
  The person's pause keeps posts in the queue, held.
- **Following.** `link.follow({ open })` streams where each post the runner accepted stands
  (`queued`, `leased`, `delivered`, `held`, `gone` with why, and why its idle recipient can't be
  rung), and the threads the two share that are held or stopped, then each change. A message's
  `handed` (`{ to, acceptedAt }`) and a party's `runner` say so in the UI's listing.
- **Release and stop.** The person's release or stop of a shared thread is kept in its row's
  `pending` and passed on in order, `link.release({ thread })` and `link.stop({ thread })`,
  which the other runner applies to its own row and never passes back. A stop also makes what
  waits unaccepted `gone`.
- **Removing a link** makes every message that waits on it, to be accepted or delivered,
  `gone`, told to its sender once.

### Preferences

Some of what a person chooses is theirs on every device, and some is the device's own. The
runner keeps the person's (`preferences.*`); each device keeps its own in its local storage, as
before, and that copy is also where the app reads the person's first, so a start paints at once.

- **The person's:** the theme and its light or dark choice (`system` follows each screen as it
  always did), which views are on, Agent Chat, agents' avatars, the
  order of the rail's panels and of the footer's subscriptions, what they've seen once: the
  Help and feedback chips' words, the phone page's zoom hint, the Agent Chat offer; and which
  agents' conversations they read (`messages-seen`), merged rather than the last change.
- **The device's:** text size, font and ligatures, the app's scale, notifications, sounds and
  their volume, the screen reader setting, the sidebar's width and whether it
  is collapsed, the view and terminal in front in each session, folds, and what concerns this
  install (update chips, a portable copy's card).
- **Still the device's for now:** the projects' order, which the runner keeps on its own
  (`projects.arrange`).

Each preference is text (the UI's JSON) under a key (`[a-z][a-z0-9.-]*`, at most 64 characters),
at most 64 keys and 16,384 characters each. The runner keeps it as written, in its `preferences`
table (schema 28; `person:<key>` settings before), without reading it; the UI reads it as it reads
a saved preference, so what an older or newer build wrote reads as its default where it can't be
read. `set` keeps one key, or forgets it for `null`: the newest change wins, key by key, so two
devices changing different things never undo each other. `watch` yields every preference, then
each change, with the revision every change raises and the `writer` (a client's own token) whose
change it was, which that client skips; a reader slower than the changes gets each key once, as it
is when it reads it.

**Across runners (revision 37).** A frontend that follows several runners writes the person's
preferences to each, so "newest" needs a clock all of them share: a hybrid one.

- `set` takes `at`, when the person made the change in epoch ms (the runner's clock where left
  out). The runner keeps it stamped `max(at, held + 1)`, so a person's own change is never
  ignored, however far behind the device's clock is, and answers the stamp with the revision.
- A value `carried` from another runner (a frontend's write-back to a runner that differs) keeps
  its own `at`, and is dropped where it is older than the one held. Of two values at the same
  stamp the one whose text sorts later stands (`winsTie`, a forgotten key's counting as empty),
  on every runner and in every frontend, so two frontends carrying different copies to one
  runner settle rather than take turns.
- A stamp is a whole number no later than a `Date` holds (`maxStamp`), so the next own change
  is still newer.
- A forgotten key is kept as `null` with its stamp, outside the 64-key cap (the newest 256), so
  a runner that still has the old value doesn't bring it back.
- `get` and `watch` answer `at` per key, and list forgotten keys as `null`. What was kept before
  stamps counts as 0.
- **The person's runner settings** (`personSettings`: `welcomed`, `inboxOrder`, `worktrees`,
  `agentMode`, `shippingGate`) take `at` and `carried` the same way in `settings.set`, kept in
  `settings.at`, and `settings.get`/`watch` answer each one's stamp (`at`): 0 for one set before
  stamps, none for one never set, whose value is the runner's default and gives way to a value
  the person chose anywhere. The rest of the
  settings are each machine's own and ignore both.
- A runner before 37 drops `at` and `carried` (unknown input keys), and keeps the last write.

As a device first connects to a runner that keeps them, it takes each preference the runner has,
and gives it each the person chose there that the runner lacks; a default is no choice, and is
never given. So the first device after an update gives the person's preferences, the next takes
them, and a new device that connects first resets nothing. A mark of something seen once is given
only once seen, so seen anywhere is seen. A value a device takes from another, or from another of
its windows, it shows but never sends back: one an older build can't read shows as its default
there, and stays the newer build's on the runner. Another client's change of a key this device is
changing meanwhile waits behind it, and a change the runner couldn't take, as while the link was
down, is sent again once it answers and stands over what it says. Against a runner without
`preferences.*` the app keeps them on the device, as before; an app from before them keeps its own
and never asks.

Which conversations the person read is one key merged, not replaced: each device keeps its own
record (`novadeck.messages-seen`: how far each conversation was read, as the latest message the
person saw there, and when the device first ran), and takes the runner's into it, each
conversation as far as either read it, from the earlier start, so what was read on any device
counts as read, and a device that came later shows as news what nobody read. It sends the merge
back only where it says more than the runner's (an earlier start, a conversation read further),
judged by what each says rather than by their text, so builds that write it differently still
settle; its own reads go a moment after they change, so a burst sends once, and one lost on the
way goes at the next connect. The runner's copy holds the conversations read latest that fit its
16,384 characters, nested by project, session and terminal: from about 90, each in a terminal of
its own, to 300 in one. Where not all fit, its start moves up to the latest of those left out,
so a device that takes it shows news exactly from there and counts only what nobody opened from
before then as read; a device keeps its own older ones. A start before 2025 is a clock that was
wrong, and passed over.

### Desktop app

The Electron host runs the runner in a utility process, so shells live outside the
main process, and stores metadata in `workspace.sqlite` under Electron's user-data
directory. `desktop()` asks the preload bridge for a port with
`window.novadeck.requestRunner(id)`. The main process accepts that request only from
the main frame of its own windows, opens a `MessageChannelMain`, and gives one end to
the runner and the other to the page as a window message carrying the same ID
(`@novadeck/protocol/bridge` defines the contract). Every connection, including a
reconnection, asks for a fresh port. `window.novadeck.pickDirectory()` opens a folder
picker attached to the page's window, with the same sender checks, and resolves the
chosen path or `null` when cancelled. `showNotice(notice)` shows a desktop notification for
a terminal, `closeNotice(id)` takes away the one still showing for it, and
`setBadge({ count, image })` puts the Inbox count on the app's icon (macOS dock text,
Linux launcher count, and on Windows a taskbar overlay drawn from `image`, a small PNG
data URL); all three are checked on both sides and dropped when invalid.
`onWindowFocus(listener)` tells the page whether its window has the system's focus (at once, then on
each change, as a boolean): the page's own `document.hasFocus()` misses focus inside a
`<webview>` and the window losing focus to another app while it is there. The page asks on
`novadeck:window-focus-request` each time it listens, so a page that loaded again learns the
current state, and only the app's own page is answered. If the runner process dies, the host starts a
new one on the next request; shells end with it, and metadata remains. Quitting the
app, or closing a window, first asks the pages involved to finish their saves, through
the callback each registered with `window.novadeck.beforeQuit(save)`. It waits up to
1.5 s for the answers, and not for a page that crashed or went away; only then does
the window close or the app end the runner's shells and exit. A system shutdown quits
the same way on Linux and macOS (Electron's `powerMonitor` `shutdown`, which holds the
shutdown back meanwhile). On Windows a window's `query-session-end` saves its page and
has the runner save every terminal while the shells still run, and `session-end`
quits. The runner writes its shell integration to a `shell` folder beside
`workspace.sqlite`, in the app's user-data directory.

#### A desktop's listener

A desktop app's runner listens for other devices only once the person lets them reach this
computer (revision 42; architecture/runner-service.md, "Step 2"; `listening/listening.ts`):
Preferences > Machines > Advanced > Direct access. The window keeps its port;
the listener is for phones, browsers and other machines.

- **Setting it.** `listener.set({ settings })`, the owner's alone (the app's port; FORBIDDEN to
  a device, so a phone can't point the address, and the links made at it, elsewhere; it can still
  turn Machines off, as anywhere): `{ url, port }` turns it on, `null` off, keeping the address
  for next time. It listens on `127.0.0.1` at `port`, never on another interface. `url` is the
  address others open, and the runner's public address while it listens (the server's
  `NOVADECK_PUBLIC_URL`): `https:` or `wss:` through Tailscale (`tailscale serve --bg <port>`)
  or a proxy in front of the port, or `http:`/`ws:` on this computer at that same port, as an
  ssh tunnel or a second app here reaches it (`127.0.0.1` or `localhost`). It is kept as its
  origin: one with a path, query, fragment or sign-in in it, `https:` at the listener's own port
  on this computer (which speaks plain http), or anything else is a `CONFLICT` saying why, and
  changes nothing. It answers how the listener then stands.
- **How it stands.** `listener.get()` answers `{ settable, settings, state, failure? }`:
  `settable` only to the app's own connection on a desktop's runner; `settings`, the address
  last given, off or on; `state` `on`, `off` (turned off, never set, or Machines off), or
  `failed` with why (a port taken). The setting is kept in the runner's settings (`listener`,
  with whether it's on), so it listens again after a restart, and only while the
  person's Machines switch is on: it stops when that goes off, and starts again when it comes
  on. It stops with the runner, before the shells end.
- **What comes in.** The server's listener's parts, on a runner it doesn't own (`openRunner`
  in `server.ts`): `/api/rpc` for devices (a page's cookie, a ticket, a device's credential), the
  link path for linked runners, `POST /sign-in` and `/sign-out`, and the runner's own page, the
  web build the app ships in `resources/served/web` (`dist-served/web` in development, made or
  taken by the app's `build`), with the files that say what the build holds beside that folder. No owner's token comes in over the network: the runner has none. While it listens,
  `devices.door()` is the page at `url`, `devices.invite` and `machines.invite` make links
  there, and a second desktop links to this one as to a server. Off, or failed, the door is
  `desktop` again, sessions that came in through it end, and devices stay signed in for when
  it's back.
- **A server's** listener is set where it runs (`NOVADECK_PUBLIC_URL`, `HOST`, `PORT`):
  `listener.get` tells it as `{ settable: false, settings: null, state: "off" }`, and
  `listener.set` is FORBIDDEN.

### Host

What the app that started a runner hands it and follows of it are wire calls, `host.*`
(revision 41), scoped to the owner: a device is FORBIDDEN, and a linked runner or an invite may
not call them (`scope: "owner"`, `backend/runner/src/permits.ts`). The desktop app's main
process makes its own connection to each start of its runner, over the first port it hands it
(`apps/desktop/src/main/runner-host.ts`), and uses it rather than the utility process's parent
port, which still carries the window's ports, the main process's beats, a save before the
system session ends, the runner's `ready`, and the close where that connection isn't up:

- `host.computer` (revision 58) advertises desktop control for as long as main follows
  it. A second follower gets CONFLICT. Only the connection following it can answer with
  `host.computerReply`. The runner sends `open` with a fresh lease, waits for `ready`,
  sends one `act` at a time with a request id and an absolute deadline in Unix milliseconds,
  and sends `stop` to end the lease. Its required `keepHelper` flag allows the app to keep
  the process after closing the share at turn end, after a minute idle or on a system stop.
  A person's Stop, a timeout or switching off ends the process. Switching off without a
  holder sends `stop` with a null lease and `keepHelper: false`. Main also ends the process
  when the connection goes away. Main can report a registered `shortcut` while opening.
  A screenshot `act` can set `screenshotLongest` to cap the longer side of the returned
  image at 1024, 1280 or 1536 pixels (the default).
  A screenshot comes back in ordered base64 `part` replies, then `done` with the screen
  dimensions, whether it settled and the MIME type (PNG by default, or JPEG). Other actions
  get just `done`, with an error on failure. Main can end a lease with `stopped` at any time.
  Its `revoked` flag distinguishes a person stopping control from a helper failure. Main
  sets `reusable: true` only when the system has already closed the share and the helper
  can open another.
  From revision 59, `done` can include measurements in fractional milliseconds. `inputMs`
  times the helper's action (including a screenshot) or the desktop's wait. A screenshot's
  `totalMs` runs from entry to base64 ready, including any wait after input. `captureMs`
  times the first capture, `stabilizeMs` the comparison loop and `encodeMs` the resize and
  PNG or JPEG encoding. A move, click, scroll or drag can report `pointer` with the number
  of delivered `frames`, `displacement` along the path in screen units from the known start,
  and `minIntervalMs`, `maxIntervalMs` and `meanIntervalMs` between deliveries (zero for a
  single frame). A drag includes its approach. `endpointReached` means the helper delivered
  the exact requested endpoint to the platform. The runner keeps these measurements in
  execution order in `perform`'s optional `diagnostics` list, including the final screenshot.
- `host.transcriptKey` hands over the key transcripts are sealed with, base64 of 32 bytes, or
  null; the first settles it. A runner that keeps its own key (a standalone runner's key file)
  is a CONFLICT.
- `host.close` ends the runner as a quit does: every terminal saved, the shells ended, the
  process gone. It answers as the end begins. A runner no app started is a CONFLICT.
- `host.working` streams whether any agent is at work (see "Keep awake" in development.md),
  now and on each change; the main process keeps the computer awake from it.
- `host.launch` streams the launch check's facts: `agentsFound`, null until the start's look at
  the login environment has said, and `agentRan`. A client that connects later is told them as
  they stand, so a runner that outlives a window still answers the next app.

A runner an app started (`RunnerOptions.host`) follows agents and the launch facts from its
start; any other from the first to ask, a watcher or a callback (`RunnerOptions.working`,
`agentsFound`, `agentRan`). The desktop app's window reaches its runner as the owner too, so
it may make these calls as main does; the first key settles it, and main hands it over as its
connection comes up, before the window's.

### Computer use

`computer.watch` (revision 58) streams `{ available, holder, stopKey? }` from the start.
`available` means the app can take requests, independently of the Computer use switch.
`holder` is null or `{ terminalId, handle }`, including while the system asks which screen
to share. The shortcut appears only if main registered it for this hold. `computer.stop`
interrupts the holder and takes back that session's permission. With no holder it does
nothing. See [Computer use](agent-messaging.md#computer-use) for the approval and lifetimes.

### Server updates

A headless server updates itself for a frontend (dev-docs/server.md, "Updating from a
frontend"). The calls are `server.*` (revision 49), for the owner and any device: a device can
already run `novadeck-server update` in a terminal there, so the call gives it no new power. A
runner that isn't a server install (a desktop app's, a dev run's) answers null, and refuses
`update` as `not-a-server`.

- `server.state` answers `{ version, channel, blocked, newest, available, update, last? }`:
  - `version`, the release it runs, and `channel`, `stable` or `prerelease`;
  - `blocked`: `no-service` where it doesn't run as its systemd service (started by hand, or
    with no systemd user manager), so it can't restart itself; else null;
  - `newest`: the newest release on the channel as last checked, `{ version, checkedAt,
    failed? }`, or null before the first check. It checks when the runner starts and hourly.
    `failed` is `{ reason, words }`, with `reason` one of `unreachable` (GitHub can't be
    reached), `no-server` (the channel's newest shipped without the server) or `other`, and
    the installer's own words;
  - `available`: `newest.version` is newer than `version`;
  - `update`: `{ phase, since, to?, words? }`. `phase` is `idle`, `starting`, `downloading`,
    `verifying`, `installing`, `restarting` or `failed` (with `words`);
  - `last`: how the last update that ended ended, `{ at, from, to, ok, words? }`, kept across
    the restart. `from` is the release the server ran when it started. One that found nothing
    newer is ok, to its own release.
- `server.watch` answers the state, then again on each change. The update's restart ends the
  connection; the runner after it answers how the update ended in `last`.
- `server.check` checks now, unless it checked in the last minute, and answers the state.
- `server.update` starts `novadeck-server update` and answers `{ ok: true }` once it has
  started, or `{ ok: false, refused, words }`. `refused` is `not-a-server`, `no-service`,
  `updating`, `up-to-date`, `unreachable`, `no-server` or `other`. It looks again first where
  its last look is over five minutes old. It names no release: it installs the newest on the
  server's channel, checked as `novadeck-server update` checks it, and nothing else.

A linked runner tells its state on `link.roster` (a `server` change, from 49), and
`machines.list` shows it as `machine.server`: null for a runner that isn't a server install,
absent for one before 49, and as last told while its link is down.

### Tunnel

A phone reaches this computer from anywhere through a blind relay, end to end encrypted
(`architecture/tunnel-design.md`). The calls are `tunnel.*` (from revision 46), scoped to the owner:
a device is FORBIDDEN, and a linked runner or an invite may not call them. A runner with no
tunnel answers each with CONFLICT ("This runner has no tunnel."), so a UI offers the tunnel only
to a runner at 46 whose `tunnel.get` answers.

- `tunnel.get` answers what the person set: `{ relay, enabled, secret }`. `relay` is null for
  Novadeck's own. `secret` says whether an owner-mode admission secret is kept, never the
  secret itself.
- `tunnel.set` changes it: each field left out stays, and a secret of null forgets it.
  - Turning the tunnel on the first time makes its host keys.
  - A relay address that isn't one is a CONFLICT.
  - A secret is kept with the relay it was set for, and sent to that relay only. A change of
    relay forgets it, unless the same call sets the new relay's; so does a start on another
    relay, such as a server's after its `NOVADECK_TUNNEL_URL` changed. (A secret kept before
    schema 33 stays only where the tunnel named its relay.)
  - `rebind: true` is "Use this relay for this computer": it takes an owner-mode relay that
    serves one computer at a time over from the one it serves.
  - It answers the settings as they then are.
- `tunnel.pairing({active:true})` (revision 60) starts relay access for pairing. Wait for
  admission before requesting an invite. Each owner connection holds one request until
  it disconnects or calls `tunnel.pairing({active:false})` on close, completion or expiry.
  - A relay first enabled this way stops when no pairing requests or paired devices remain,
    including after a runner restart. Direct browser sessions do not keep the relay open.
    An explicit `tunnel on` or `tunnel off` restores manual control.
  - A standalone runner disables the relay when idle. A linked runner closes its own
    connection and invalidates pending invites while leaving the shared enabled flag
    intact for other members. When a shared enable first reaches an unconfigured runner,
    it waits for a pairing request or a replicated device key before connecting.
- `tunnel.invite` makes a pairing link, `{ url, expiresAt }`: one use, ten minutes, this slot
  and relay. Only the newest is good: a new one ends the one before it, spent or not, so a link
  someone else saw stops working once the person makes another. Losing admission invalidates it.
  From caller revision 51 a refusal gives `TUNNEL_UNAVAILABLE` (409) with
  `{reason,issuer}`. Reasons are `not-admitted`, `slot-full`, `update-relay`, `outdated`
  and `unavailable`. From 52 the issuer can name a different member that just
  confirmed it can issue a code. Otherwise it is null. Earlier
  callers get `CONFLICT` with the same guidance. The last successful handshake
  determines the caller revision. A failed handshake keeps the previous one.
- `tunnel.forget` is "Forget paired devices". It makes new host keys, and so a new slot. Every
  phone of the old slot is signed out and its connections end, and unspent links stop working.
  It answers `{ phones }`, how many were signed out. From revision 55 the
  reply adds `shared: true` when the operation covered multiple machines.
  From 52 this call requires the full pool. To exclude a missing or stolen
  machine, the owner previews `tunnel.forgetPlan({ exclude })` and confirms
  `tunnel.forgetPool({ tx })` on that session. An owner-mode relay can require
  a new secret, shown by `recovery: "change-secret"`.
  Workspace schema 35 retires existing local phone keys. Pair those phones
  again on channel 2. Desktop and linked-runner credentials survive migration.
- `tunnel.status` answers how it stands:
  - `slot` and `origin`, null before it was first turned on;
  - `relay`, and its `mode` (`open` or `owner`);
  - `connected` after the control confirms admission. From revision 57,
    optional `relayVersion` gives the admitted control's protocol, `v1`.
    An unknown protocol withholds pairing. The retired `relayProtocol` field
    stays in the schema for older peers. This build neither sends nor uses it.
    For a full address the runner includes `capacity:"slot-full"` beside
    `reason:"full"`. Without capacity, `full` means no new addresses.
  - `relayState`: `ok`, `paused`, `unconfigured` or `unknown`;
  - `binding`: for a relay that serves one computer at a time, `this`, `other` or `none`;
  - `problem`, in words, where something is wrong: only while it's on, except Machines off and
    a build with no channel library, which it says while off too;
  - `phones`, the phones paired on this slot: the number a relay change signs out;
  - from revision 47, `library`: `present` or `missing`, whether this build has the channel
    library at all, known with the tunnel off. Older releases have none; releases whose runner
    depends on `@novadeck/link-client` carry it, so from them `missing` is a build that couldn't
    load it (the runner's log says why, `tunnel.library`);
  - from revision 47, `reason`: `problem`'s kind, for a UI's own words. The kinds are
    `machines-off`, `no-library`, `bad-address`, `unreachable`, `reconnecting`, `clock`,
    `unconfigured`, `secret`, `paused`, `full`, `other-computer`, `replaced`, `update-novadeck`,
    `update-relay`, `limits`, and `refused` (which a UI also reads a kind it doesn't know as).
- `tunnel.watch` (revision 47) answers the status now, then again on each change, gathered for
  100 ms, and never the same twice in a row. It ends with the connection. A UI follows it while
  the setting shows, and reads a runner at 46's `tunnel.status` every few seconds instead.

A phone loads the runner's own page through the relay, over a bootstrap connection of the
channel library (the workspace's `architecture/signed-builds-rfc.md`, §3). The runner answers
it two ways:

- `page.signed` (the library from 0.2.0): the page's build as its release made it. The answer
  is the exact bytes of the `build.statement` and `build.manifest` beside the web folder, and
  of `build.sig` where a release signed it; nothing is parsed and written again on the way. The
  connection's `page.file` calls are then answered by that build's id (the SHA-256 of the
  statement): each path with the file the manifest names for it, `index.html` with
  `index.tunnel.html`, from the bytes that were hashed. A phone that began with one build ends
  with its files, though the folder holds the next by then.
- `page.manifest`: the older form, made by the runner for its slot's origin, and its files. It
  is still answered, for a loader or a relay from before signed builds.

The runner ships a library that asks for the signed build (0.2.0, which names `page.signed`
among its `bootstrapOps`; a test holds it to that). A library from before it (0.1.0, which names
no bootstrap operations) is given no handler, and for that runner nothing below is done or
said: its phones load the older form, made from the folder as it is.

Before the runner answers `page.signed` it holds the folder to the manifest: every file there,
at its size and hash (the folder check, `tunnel/signed.ts`).

- **When the tunnel is turned on**, the folder is read afresh.
- **When a phone asks**, a folder found right before is read again only once it has changed:
  the statement, the signature, the manifest, or any file the manifest lists (which file, how
  long, when last written). A folder found wrong is read again each time, so one put right is
  seen at once.
- **When the runner starts with the tunnel on**, it only looks: the files beside the folder, and
  each listed file there at its size, with none of the page read. That sees what an update that
  broke off leaves behind; a file changed at the same length waits for the next of the two above.

A folder that isn't its build is an install whose files have changed. `tunnel.status` says so
in `problem` while connected (`reason: refused`: to install Novadeck again or build its page
again, and which file), and the log has `tunnel.damaged`. The phone's `page.signed` fails, and it
is offered no older form in its place: a folder with no `build.statement` is said the same way.
Files are always answered from the bytes that were hashed, so a phone is never handed one its
manifest doesn't name. A check that read the folder while it changed still answers its phone,
and neither says nor takes back anything about the folder: the next one reads it again.

Before each control attempt and pairing code, the runner reads an uncached
`/version` from the slot origin. HTTP 200 must identify `novadeck-link`, list
distinct protocols and distinct channels (integers 1–65,535). A relay without
`v1` in `protocols` needs an update. With `v1`, `maxHosts` is required and must be
an integer from 1 to 65. The runner signs format byte `01` and dials
`/v1/host`. The first control message must be `admitted`. The phone opens
`/v1/guest` and the runner opens `/v1/data` for the resulting pair.

The runner takes nothing from a relay on trust, as one can be broken or hostile; whatever it
answers ends at the tunnel, never the runner, which runs the person's terminals too:

- `/version` and `/v1/state` are read up to 16 KiB and checked against their schema; anything
  else is a relay that didn't answer (`unreachable`), tried again on the backoff;
- the relay's clock is taken only within 5 minutes of the computer's. Past that the admission
  goes on the computer's own clock, and a refusal says `clock`, so a relay that once answered far
  ahead can't have the computer sign admissions to replay later;
- a relay's message is at most 4 KiB on the control socket and 64 KiB on a data socket;
- `open` takes only a pair token (43 characters of base64url), at the host's own rate of 8 a
  second with a burst of 16, twice the relay's. Past it, and where the library can't dial, it
  answers `busy`;
- the reads follow no redirect, and a control socket closed soon after its admission (under a
  minute) waits on the backoff before the next, whatever the close; a 4006's `retry=` is taken
  between 1 s and 5 minutes;
- a step that throws is logged (`tunnel.failed`) and tried again on the backoff.

A slot the relay's operator turned away (`DENY_SLOTS`, contract 1, §1.12) answers `403 denied` on
`/version`, `/v1/state` and admission, and closes its sockets `4003 denied`. The runner then says so
(`refused`: the operator turned this computer away; another relay, or Forget's new address, works
now) and parks, as for a pause, reading `/v1/state` once an hour, not every 10 minutes, and
admitting again once it reads the relay lets it in. `tunnel.invite` gives the same explanation.

### Wire contract

`@novadeck/protocol` contains runtime-validated Zod schemas, the oRPC contract, and
inferred TypeScript types. The runner implements that contract; it does not expose
arbitrary event-name handlers. oRPC is pinned to 1.16.1, once, in the pnpm catalog in
`pnpm-workspace.yaml`: its installed API uses `eventIterator` and the server's `ws`
and `message-port` adapters. The connection itself is the `@novadeck/wire` library
(`libraries/wire`): it keeps oRPC's standard wire protocol over a small channel
adapter that settles pending calls when a socket or port closes, and its
`createWireClient` gives the raw `WireClient` for protocol tests. The contract spreads
wire's own error codes (`wireErrors`) beside the runner's. Applications use
`connectRunner`.

Every connection starts with the wire's handshake, `wire.handshake({ protocolVersion,
token, clientId })`, which returns the runner's `epoch` (its lifetime: terminal cursors
are valid only within one), its own revision of the contract as `protocolVersion`
(see [Versions](#versions)), the `device` a device's credential proved
([Devices](#devices)), and, from revision 30, the runner itself as `server`: `{ id, name }`,
where `id` is a UUID the runner mints once and keeps in its workspace (the `settings` table's
`identity.id`), so it stays across restarts and updates and moves with the database, and `name`
is the CLI's `NOVADECK_RUNNER_NAME` or else the machine's host name, made one line of at most 64
UTF-16 units, its white space, control and format characters folded into single spaces. An epoch tells a runner's lifetimes apart; the id tells runners apart, as two
machines or a port another runner took over. `runner.identity` holds what the runner last
reached said, undefined from one before revision 30. WebSocket connections
require the token in the handshake, never in a URL, and time out after ten seconds
without it. A refused token is `UNAUTHORIZED`, whose data, when the runner says, is why
(`{ reason: "revoked" }`). MessagePort connections omit it. Each `terminals.attach` stream begins
with an unsequenced `attached` marker confirming the granted mode, followed by
sequenced terminal events.

`terminals.list({ sessionId })` lists every terminal of the session, oldest first:
live, retained exited, and kept only as saved; `terminals.watch()` streams them all as
they change. Each watch belongs to its
connection and ends with it. Creation uses the project's directory unless `cwd` is
supplied. Directories must exist and be absolute. The server chooses the shell;
clients send terminal input, not executable configuration. `write` accepts control
characters, including Ctrl-C (`\u0003`). A successful write means accepted input,
not command completion.

### Versions

A UI and a runner from different releases work together while each is inside the other's
window, and are refused at the handshake once one isn't: never later, with a call that fails
to decode or validate. Each build carries three numbers (`compatibility` in
`contract/protocol/src/compatibility.ts`):

- `revision`, the contract it speaks, which a change to the contract raises past both the newest
  release's and its pull request's base's (a release may be cut after any merge);
- `oldestClient`, the oldest UI a runner of this build serves;
- `oldestRunner`, the oldest runner a UI of this build works with.

The client sends its revision as the handshake's `protocolVersion`. The runner refuses a client
below `oldestClient` with `INCOMPATIBLE_PROTOCOL`, whose data is the runner's window
(`{ revision, oldestClient }`), and serves any newer one, which judges for itself: the client
refuses a runner below its `oldestRunner`. A runner from before windows (revision 1) refuses
every revision but its own, without data. So the client always knows which side is behind:
`incompatibility(error)` from `@novadeck/wire` says `client` or `server`, and the app's boot
screen says to update this app (or, in a browser, to reload the page, which loads the runner's
newer one) or to update Novadeck where the runner runs. A runner replaced while connected is
met at the next reconnection's handshake, which is fatal there when it's outside the window;
inside it, the runner's new epoch says it was replaced, and a UI asks `runner.supports(path)`
again. A UI from before windows, refused by a newer runner, can only say the runner is from a
different Novadeck version: its words shipped with it.

What each side tolerates:

- **The runner drops input keys it doesn't know**, at the wire boundary only
  (`dropUnknownKeys`, `@novadeck/wire/server`): it parses each input with the contract's
  strict schema, and when the only issues are keys that no part of the schema names there (no
  option of a union either), it removes them where zod found them and parses once more.
  Undeclared data never reaches a handler, every declared field is checked as strictly as
  before, and a key one of a union's options names is never dropped, which could switch the
  option that reads the input. The contract's schemas stay strict, as the runner also parses
  agents' tool arguments with them. Each dropped key is logged once per procedure
  (`rpc.dropped`), once its input passed.
- **The UI never validates what it reads**, so a newer runner's extra fields pass it by
  unread. What can trip it is what its types say: a field gone or now optional, another type,
  or a value of an enum or a union's variant it doesn't know. Where it parses an answer or an
  error's data at all, it does so with `readTolerantly` (`@novadeck/wire`), which drops the
  keys a newer runner added; never with a schema's own `safeParse`. A value or variant it
  doesn't know, in a schema marked open, it reads as that schema says (see "Open schemas").
- **Strict stays** for the runner's own outputs (checked against the contract, so
  `contract.json` is what it sends), every declared field's values, unions told apart only by
  their keys, and agents' tool arguments.

How each kind of change ships:

| Change                                                    | Older UI, newer runner | Newer UI, older runner | Ship it as                                                                                                                                                                 |
| --------------------------------------------------------- | ---------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New optional input field                                  | fine                   | the runner drops it    | add it; it must be harmless to ignore, or it's a new procedure                                                                                                             |
| New output field                                          | ignored                | missing                | `.optional()`, or raise `oldestRunner`                                                                                                                                     |
| New procedure                                             | never called           | missing                | `.meta({ since: <revision> })`, and the UI asks `runner.supports(path)` first (a call to it rejects with `UNSUPPORTED` without asking the runner); or raise `oldestRunner` |
| New value or variant in an output                         | unknown to it          | fine                   | add it to an open schema, once every UI in the window reads it so; or mark the schema open (as of the next revision) and raise `oldestClient`                              |
| New value, or a looser bound, in an input                 | fine                   | refused                | for a new enum value or union variant, mark it since the revision (below); else gate it with a new procedure, or raise `oldestRunner`                                      |
| Removed or renamed procedure or field, new required input | broken                 | —                      | raise `oldestClient`; better, stage it: add the new one, move the UI to it, and remove the old one once the window has passed it                                           |

Raising an edge past the newest release's revision is how a change that can't be additive
is declared: the handshake then refuses that release's peers, with the message above.

A new value of an input enum, or a new variant of an input union, can name the revision it came
in (`inputEnum(values, { since: { opencode: 7 } })`, `inputUnion(tag, options, { since: { <tag
value>: 7 } })` in `contract/protocol/src/open.ts`; `x-since` in `contract.json`). The types stay
the plain enum and union. The check then takes the value as additive and lists it as new, for UIs
to ask for, without moving `oldestRunner`: a line such as `agents.open harness "opencode" since 7`,
where `harness` is the `at` to pass. It fails an unmarked new value, a mark on a value the newest
release already had, a released mark changed or dropped, a mark past the revision, and a mark
naming a value the schema doesn't take. A UI asks `runner.supports(path, { at, value })` before it
offers the value: `at` names the input's keys with `.` between them, `*` for a list's or tuple's
items and a record's values and keys (`list.*.harness`), and `value` is the enum value or the
variant's tag value. It answers no when any place `at` reaches marks the value newer than the
runner, and for an `at` the input doesn't have. A call whose input holds such a value in any
place of the input (keys, items, records, tuples, intersections, catchalls, nested unions)
rejects with `UNSUPPORTED` without asking the runner. Don't mark values inside a plain union,
only a discriminated one. An enum an output shares still needs `openEnum` for that side, and
moves `oldestClient` as before.

#### Open schemas

An output's enum or discriminated union that grows often is marked open
(`openEnum`, `openUnion` in `contract/protocol/src/open.ts`): `x-open: { since, unknown }`, in
zod's meta and in `contract.json`. From revision `since`, UIs read a value or variant of it they
don't know as `unknown` says, chosen by what losing it would cost:

- `drop`, for what nobody waits on and nothing visible is lost: the list element or stream item
  that holds it is left out (a part of a doorbell row); never a transcript's item, whose
  numbering the chat keeps as the runner's.
- `{ fallback }`, the catch-all the enum already has: a state reads `unknown`, a tool run's
  kind `other`, a folder entry's kind `other`.
- `placeholder`, for what someone waits on or sees: the value reads `newer`, or the variant
  `{ <tag>: "newer" }`, which only the reader writes. The element keeps its place and says it
  needs a newer Novadeck, and is never answered from here: an approval offers only "Not now",
  a request and an Inbox ask offer no answer, an Inbox entry of an unknown kind is never marked
  read, a companion item keeps its tab, a transcript item of a role, kind or note it doesn't
  know stays as a quiet row with its text, an approval put aside with "Not now" comes back at
  the terminal that asked, and an agent of a harness this build doesn't know is a plain agent
  that is never woken here.

`newer` widens the output's TS type, so every switch over it handles it. Inputs, and whatever
the runner parses (agents' tool arguments, its adapters' reads, its own stored entries), keep
the closed schema: `agentName` beside `agentNameRead`, `requestDialog` beside
`requestDialogRead`, `inboxContent` beside the open entry; a test checks no input holds
`newer`. The runner types its own records as `Sent<T>`, without the placeholders.

The client reads through the open parts at the edge (`answerReaders`, given to the wire's client
as `outputs`): each procedure's reader is made once from its output schema, and a procedure
with none, as `terminals.attach`, is read as it comes, at no cost. The watch streams' own change
types stay closed: a new change type carries new meaning, and a client that drops it would hold
a wrong state until the next reset.

The check lets a new value or variant into an open schema when the mark's `since` is at most
`oldestClient`, so every UI in the window reads it tolerantly; a released mark only stays as it
was, and a new one names a revision after the release's.

`contract/protocol/contract.json` holds the contract as this build has it: the window, and
each procedure's input and output (or stream items) as JSON Schema, with each error's data. The
protocol's `snapshot.test.ts` keeps it current (`pnpm --filter @novadeck/protocol test -u`
writes it again), and a pull request shows a contract change as a change to it.
`node scripts/compatibility/main.ts` compares it with the newest release's, and with each older
release's still in the window, one per revision (Quality's Contract job, and the release
workflow before it publishes): what passes against one release needn't against an older one,
as an optional field gone and back with another type passes each step. Quality's job also
judges it against the pull request's base (`--peer`) as against the newest release: a merged
contract change no release holds yet still ships with the next, so a change that fits the
releases but leaves the base's peers behind fails there, not at the release. It fails when the
contract changed and `revision` didn't rise past the newest release's, when a change leaves
the UIs or runners of a release in the window behind and that side's edge didn't move past
its revision, or when an edge falls back. It
compares as each side reads: an input as the runner validates it, with its bounds; an answer
as the UI reads it, by its fields, types and values only. It knows the keywords zod writes and
reports anything else as a break; refinements (`.refine`) are beyond JSON Schema, so it can't
see them change.

A procedure another runner calls, over a link, says so in its meta (`scope: "link"`), which
`contract.json` keeps beside `since`. Runners are at both ends of it, so the check reads it as a
runner calls it and as a runner reads its answer: everything it leaves behind is runners, judged
against `oldestRunner`. A new value in an open answer passes once its `since` is at most the
oldest runner that calls the procedure: `oldestRunner`, or the procedure's own `since` where
that is later, as a runner calls it only of one that serves it. While any procedure is a
link's, the errors' data is judged for those runners too, as errors belong to no one procedure.
A procedure whose `scope` changes leaves both sides behind, as it changes who may call it.

## Stream and lifetime rules

- Creation grants the creating connection control. Only that connection can
  write or resize. Another connection can attach with `mode: "observe"`.
  There is one attachment per terminal per connection. Cancelling a controlling
  attachment or disconnecting releases control, but leaves the shell running.
  A client attached to a terminal can `take` it: its attachment controls from then
  on, and the one that controlled stays attached as an observer, its `write` and `resize`
  refused with `CONTROL_REQUIRED`. With `ifIdleMs` the take succeeds only where the
  controller hasn't written for that long (`write` by the controller counts, and so does its
  own `take` without `ifIdleMs`, so Take over isn't undone at once; the
  runner's own typing, such as a prompt or keys an agent is sent, does not), else
  `CONTROL_BUSY`. A client follows `terminals.controls` to learn who controls each
  terminal it is attached to (`you`, `other` or `none`), once as each attachment starts and
  again at every change: a take, a hand-over, a release, a restart. A controller that
  doesn't follow it couldn't learn it lost control, so `take` refuses it with
  `CONTROL_IN_USE`, as an older client that never follows gets today. When a
  controller lets go of a running terminal, by ending its attachment or closing its
  connection, the runner hands control to one of the terminal's observers that follow
  `controls`: the one whose client the person used last (a `showing` report after the
  first, or `active`), else the one that attached last. A client that fails
  `SLOW_CONSUMER` hands nothing over, as it attaches again at once. The client handed
  control resizes the terminal itself.
- Events carry `terminalId` and an increasing `sequence`. Initial attachment emits
  a serialized screen snapshot with dimensions and `exit`, null while the shell
  runs. Output, resize, and exit events follow in order. A snapshot replaces the old
  screen; it is not appended. ACK snapshots too, including sequence zero.
- An `exited` event, like an exited terminal's summary and snapshot, carries `exit`:
  the shell's exit `code`, the `signal` name that ended it (such as `SIGKILL`; null
  for a normal exit and on Windows), and `ranMs`, how long it ran, so a client can
  tell a shell that failed at startup from one that ended later. It is null while
  the terminal runs.
- Reconnect with a new socket/client and handshake. Attach using `afterSequence`
  from the last fully applied event. Available history is replayed; an expired
  cursor falls back to a fresh snapshot. A future cursor is rejected. Scope saved
  cursors to both runner identity and terminal ID. `connectRunner` does this for
  its attachments; raw wire clients must do it themselves.
- Default limits are 32 connections, 32 calls in flight per WebSocket connection
  (1,024 for the trusted MessagePort connection: the desktop app keeps ACKs, input,
  resizes and state saves in flight across many terminals at once),
  `maxWebSocketMessageBytes` (256 KiB) per incoming WebSocket message, 16,384
  characters per input call, 1 MiB replay per terminal, 4 MiB queued or
  unacknowledged events per attachment, and a 256 KiB ACK window. The desktop
  runner starts any number of terminals; a standalone runner (`startServer` and the
  CLI) allows 32 at once. Either keeps at most 32 exited, unattached records and
  evicts the oldest beyond that, or sooner when a capped runner needs room. Headless
  screens keep 1,000 scrollback lines. Replay is bounded recent history; the saved
  transcript is separate and capped at 256 KiB per terminal.
- Initial snapshots have a separate 32 MiB allowance. Older scrollback is omitted
  if needed to fit that budget; the visible screen is never silently truncated.
  A pathological visible screen that still exceeds it fails with
  `SNAPSHOT_TOO_LARGE`, not a retryable slow-viewer error. Recovery then requires
  reducing the screen contents outside that failed attachment or restarting the
  terminal. Snapshot chunking is not implemented in this version.
- A viewer exceeding its budget receives `SLOW_CONSUMER` and must attach again.
  The process keeps running. Dead connections are detected by 30-second ping/pong
  heartbeats, normally within two intervals. Slow viewers do not block the runner
  from draining output or accepting another connection's input.
- Runner shutdown ends owned PTYs. Backend restarts preserve project and session
  metadata, including saved session state, and what restores each terminal (see
  [Shell integration and restoring terminals](#shell-integration-and-restoring-terminals)),
  but not processes, live terminal records, or replay cursors. There is no persistent
  process supervisor.
- `terminals.close({ terminalId })`, or `runner.terminals.close(id)` without an
  attachment, closes the terminal from any connection, whoever controls it. The
  runner forgets it as the close begins: `list` omits it, watchers receive `removed`,
  what restores it is deleted from the session, and nothing saves it again, so a runner that
  stops before the shell has exited does not bring it back. It then ends the shell; attached
  viewers still receive `exited`, and later calls report `TERMINAL_NOT_FOUND`. A close reaches
  a runner that is shutting down too; only a stopped one refuses it, with `CLOSING`.
  A close is no longer final: unless nothing ever ran in the terminal (no line entered, no
  agent session) or its project is being removed, the runner first keeps a row of it in
  History for 7 days, built from the terminal in memory (an agent's sessions without their
  turns; a plain terminal's last screen, masked and sealed like any transcript, which the
  runner's shutdown waits for). Every route does: the person's, an agent's (the row names its
  handle in `closedBy`), and a terminal kept only as saved. A shell that exits on its own
  keeps its record until eviction, and the terminal itself until it is closed. The runner
  refuses to create a terminal closed in its lifetime again under the same id, restoring or
  not, even one a `create` was restoring as it closed, with `TERMINAL_NOT_FOUND`: a client
  takes that as the terminal closed elsewhere. Bringing it back is a `create` with
  `closed` and a new id (see `history.*`).
- `terminals.restart({ terminalId, cols, rows, resume? })`, or
  `runner.terminals.restart(id, { cols, rows, resume })`, starts a fresh shell in a
  retained exited terminal: the same ID and session, in the shell's last reported
  directory (or where it started, once that is gone), with a new screen that shows the
  earlier one above a separator while transcripts are on. With `resume`, the fresh
  shell resumes that agent's session instead, as for `create`, and then the earlier
  screen is not shown. The
  caller needs control unless no connection holds it, and then holds control. The
  summary's `run` counts shells, 1 at creation and one more per restart, so a client
  can discard a late report about an earlier run. Watchers receive `changed`;
  viewers attach again and get the new screen as a snapshot, even with a cursor from
  the previous run. A running terminal rejects with `CONFLICT`, and a shell that
  cannot start rejects with `SPAWN_FAILED`, leaving the terminal exited.
- Closing sends a hangup to the owned shell, escalating if the shell ignores it.
  Where the terminal's bound agent holds the foreground, what the agent started is
  read first and waited for, 3 s for a close and 2 s for a shutdown, then gets
  SIGTERM, and SIGKILL half a second on. What the agent's harness runs apart from the
  terminal (`Harness.apart`) is left running with all under it, though the agent started it:
  Claude Code's background service, which ← at its prompt starts and the person's other
  sessions share, keeps the conversation going in the background, which Claude Code ends
  itself (`harnesses/claude/src/daemon.ts`).
- On Linux with the user's systemd, a close or a shutdown also ends what an agent left in
  the terminal's scope (`libraries/terminal/src/pty/leftovers.ts`): a program started
  detached (`(cmd &)`, `nohup`, `setsid`, `disown`, a daemon that forked twice) leaves the
  shell's tree, so the walk above can't reach it, but it stays in the scope of the terminal
  it was started in. The runner tells the pty when an agent binds and when its session ends
  (`agentStarted`, `agentEnded`), and every tree of the scope whose root started in such a
  run is the agent's, with all under it: what has left the shell's tree gets SIGTERM as the
  hangup goes out, and what is left once the shell has exited, as a `nohup` the shell held,
  gets it then; SIGKILL follows half a second on, or by the shutdown's own bound, to what had
  SIGTERM, each by pid only right after a listing shows that pid to be the process found. A
  run's start is the agent's own process's, which is its shell's where it took the shell's
  place (`exec claude`), and its end when its session ends, in the clock /proc counts starts
  by, which runs on through suspend. Spared, with all
  under each: what the person started there before the agent or after its session ended,
  what `Harness.apart` names (Claude Code's background service sits in the scope of the
  terminal that started it, and is read from the terminal's latest sessions even with no
  agent bound), and anything that has left the scope, as a program started with
  `systemd-run --user` or by D-Bus activation. A terminal whose shell exited by itself ends them as
  it closes or as the runner shuts down, and a restarted one ends its earlier runs' too. A
  plain terminal, where no agent ran, keeps today's behaviour. A shared build daemon an
  agent started (Gradle's, Bazel's server, sccache, a turbo or nx daemon) is one of them: a
  build in another terminal using it at that moment fails once, and the next starts a new
  one; an ssh `ControlMaster` an agent's `git fetch` started with `ControlPersist` ends too,
  and with it the person's ssh sessions in other terminals that share it. An app the agent opens for the person is not: `xdg-open` and `gio open` start it in
  the caller's cgroup (measured with GLib 2.90 on GNOME), so a browser whose first window an
  agent opened would close with that terminal, tabs and all, and Novadeck's shims for them
  (`open/xdg-open`, `open/gio`, and `BROWSER`, below) start it in a scope of its own instead.
  An app an agent starts any other way stays in the terminal's scope and ends with it: by its
  own binary (`code`, `firefox`), through a launcher without a shim, as npm's `open` package
  with its own bundled `xdg-open` (`vite --open`), or through the person's own `BROWSER`.
  Hibernation keeps an agent with such a program awake (`detached`),
  and the update's restart check counts it as work a restart would end.
- On macOS a close or a shutdown ends what an agent left the same way, with the terminal's
  scope read another way (`TaggedScopes`, `libraries/terminal/src/pty/tagged.ts`): macOS has
  no cgroup, but every shell starts with `NOVADECK_TERMINAL_ID` naming its terminal, and a
  process keeps the environment it started with through `setsid`, `nohup` and a double fork
  and passes it on, so the terminal's members are the user's processes that started with its
  id, in the app's own resource coalition, which a process keeps however it detached, as the
  relay lists them (`novadeck-relay tagged`, under "Relay protocol"). Runs and
  starts are in the wall clock, to the microsecond, as the relay reads a process's start;
  `ps` gives only its second. An Apple shell (macOS's bash and zsh) is never a member,
  so the shell's tree while it runs is told by the listing's parents, and so is the root of a
  tree whose members run under another Apple program, as a `bash` loop or `make` the person
  started before the agent, whose own start decides. Spared as on Linux, and what launchd
  started, in a coalition of its own: an app the agent opens, with `open`, `osascript` or any
  LaunchServices call, which passes the app the caller's environment, the terminal's id in it
  (measured 2026-11-23), so no shim is needed as on Linux; and a launchd job (`launchctl`,
  `brew services`); and what started without the id, as with `env -i`. Not seen, so it outlives the terminal as before: what macOS keeps the
  environment of from other processes, every Apple program (a detached `caffeinate`, `tail
  -f`, `ssh -fN`, or a `bash` loop, though a non-Apple program it runs is seen) and apps with
  restricted entitlements (Chrome started by its binary); and a daemon that wrote over its
  own environment, as redis's and postgres's `setproctitle` do. Where the person's Codex sets
  its commands' environment (`shell_environment_policy`), whose `inherit = "core"` would drop
  the id, Novadeck's codex shim sets it again (`shell_environment_policy.set`); an
  `include_only` of theirs that leaves it out still drops it. An Apple `ssh` is never seen, so
  an ssh `ControlMaster` an agent started stays, unlike on Linux.
- On Windows the same is done with a job object per terminal in place of the scope
  (`libraries/terminal/src/pty/jobs.ts`, `backend/relay/src/jobs.rs`). Windows keeps a
  process's recorded parent once that parent has ended, and the tree read above walks only
  from the shell, so a program started through a launcher that exits (`start /b`,
  `Start-Process`, a detached child of a short-lived process) leaves it; but a process
  stays in the job it was started in. The runner's own relay holds each terminal's job
  (`novadeck-relay jobs`, below) for as long as the runner runs, and the shell goes into it
  as soon as node-pty names its pid, which it does as it creates the shell, a moment after
  `spawn` returns: what the shell starts before then stays out, so its startup command
  waits for the file the runner makes once that has settled (`scopeFile`; cmd through
  `novadeck-relay held`). The agent's runs, what counts as one of its trees and what is
  spared are as on Linux, with starts in Windows' creation times (milliseconds since the
  Unix epoch, read against the wall clock) and a parent counted only where it started no
  later than its child, as a later process may hold an ended parent's pid. What is found is
  ended at once, by pid and start, as Windows has no signal to ask first. A job only holds:
  it is made without `KILL_ON_JOB_CLOSE`, so the relay's exit ends nothing, and a terminal's
  job is let go once it closes, leaving what was spared running. It allows no breakaway: Git
  Bash's runtime starts every program with `CREATE_BREAKAWAY_FROM_JOB` where its job allows
  it, so everything Claude Code's Bash tool runs would leave the job; a program that asks to
  break away without looking first is refused, and doesn't start in a Novadeck terminal. One
  started by a service, as through WMI or the Task Scheduler, is never in it: Claude Code
  starts its background service through WMI, so it is never one of a Windows terminal's
  leftovers. An app an agent opens is started by its caller, inside the job, however it opens
  it (`start`, `Start-Process`, npm's `open`, `BROWSER`; measured on Windows 10 21H2), and
  Windows has no shim for that as Linux's `xdg-open`: where a browser is running, it only
  hands the URL to it and exits, and the tab is the running browser's, but a browser an agent
  starts from nothing ends with its terminal, tabs and all. `explorer.exe <file>` hands it to
  the running explorer, outside. Under Antigravity, what a command started ends about a
  second after the command does, detached or not, so nothing of it is left for a close;
  under Codex it mostly ends with the agent itself when it dies, its sandbox off too, though
  not always (measured); under Claude Code and opencode it runs on until the terminal closes.
- Otherwise, on Linux without the user's systemd, it is not a
  process-tree kill guarantee: daemonized jobs and descendants that ignore hangup may
  continue, as with an ordinary terminal emulator, and so may a daemon an agent left in a
  group of its own.

## Shell integration and restoring terminals

A runner given a shell folder (`RunnerOptions.shell`; the CLI and the desktop app use
one beside `workspace.sqlite`) writes these files into it on start, each only when it
changed. Only connecting an agent (below) installs anything elsewhere:

- `bash/`, `zsh/`, `fish/` and `powershell/` scripts, and for cmd a `PROMPT`, that load
  the user's own startup files first and then report the directory at each prompt with
  OSC 7 (`file://host/path`, percent-encoded) or OSC 9;9 (the path). The runner parses
  both in its headless screen. A report naming another machine, as from a shell over
  SSH, is not the shell's prompt. A startup command waiting in its file is taken at the
  first prompt, and the script says so first with `ESC ] 6973 ; taken ESC \` (`takenMark`),
  reporting no prompt before: a report before the mark is another's (fish 4's own at each
  prompt, vte.sh's from bash's and zsh's, a terminal snippet's), which the runner holds rather
  than let it cancel the command. One whose shell never takes the command (its integration
  never loaded) goes through once the startup delay passes, as a plain shell's.
- `plugins/claude` and `plugins/codex`, a local marketplace holding the `novadeck`
  plugin for each, and `plugins/agy/novadeck`, the plugin for Antigravity. Each holds
  one hook: Claude Code's and Codex's `SessionStart`, Antigravity's `PreInvocation`. Its
  command does nothing where `NOVADECK_HOOK` is unset, that is outside Novadeck's
  shells, and otherwise runs `"$NOVADECK_HOOK" <agent>` (see `hookCommand` for the
  exact, frozen strings: Codex and Antigravity trust a hook by its definition). On
  Windows, Claude Code's hook runs in PowerShell and the others in cmd.
- `bin/codex` (`codex.cmd`), which shells get first on `PATH`, with `NOVADECK_BIN`,
  while Codex is connected: it runs the next `codex` on `PATH` with `--no-daemon`, since
  interactive Codex otherwise runs sessions and their hooks in a shared background
  server without the terminal's environment. It leaves `codex agents`, `--remote` and
  runs outside Novadeck's shells unchanged. The integration puts `NOVADECK_BIN` back in
  front after the user's startup files.
- `bin/agy` (`agy.cmd`), which shells get first on `PATH` while Antigravity is connected: it passes
  the person's allow rules with Novadeck's own tools added, which the relay (`novadeck-relay allow`)
  writes to `allow/<terminal id>.json`, a folder the runner empties as it starts, and the folder of
  agents' worktrees only where it sorts after the folder agy starts in (on Windows as
  `novadeck-relay after <folder> <cwd>` answers, by its exit code; see harness-adapters.md, "Shims
  and the worktrees folder").
- `bin/novadeck` and `command/novadeck` (`novadeck.cmd`), the same shim for Novadeck's own
  command: it hands `invite`, `join` and `help` to this runner, and runs the next `novadeck` on
  `PATH` for anything else. `command` holds it alone, and goes first on `PATH`, as
  `NOVADECK_BIN`, where `bin` doesn't.
- On Linux, `open/xdg-open` and `open/gio`, each written only where its program is on the
  runner's `PATH`, in a folder that shells get first on `PATH` whenever the terminal has a
  scope of its own (`NOVADECK_OPEN` names it), with `BROWSER` naming the `xdg-open` one where
  the person names no browser of their own and an `xdg-open` is there. Each runs the next
  program of its name on `PATH`, `gio` only for `open` and `launch`, through `systemd-run
  --user --scope --collect`, so what it opens gets a scope of its own and outlives the
  terminal, which ends what an agent left in its own (see "Closing" above). Its words, output
  and exit status are the program's. Where the user's systemd doesn't answer, as inside
  Codex's sandbox, the program runs as it would without the shim. Startup files that set
  `PATH` whole, dropping the folder, leave the shims out.
- On Windows, where cmd's AutoRun prints: `agy-cmd/cmd.exe`, Novadeck's `cmd.exe` pass-through
  (`novadeck-cmd.exe`, built with the relay and checked byte for byte against the shipped one),
  which `agy.cmd` puts first on `PATH` for Antigravity alone, so its `cmd /c` hooks run the real cmd
  with `/d` and the AutoRun's output stays out of their answers; and with it
  `agy-hooks/.agents/hooks.json`, Antigravity's PreToolUse hook, which its global plugin leaves out
  there and `agy.cmd` adds to sessions in Novadeck's terminals as a workspace (`--add-dir`). See
  [agent messaging](agent-messaging.md).
- `hook` (`hook.cmd`), a launcher that starts Novadeck's relay (`novadeck-relay`, a
  small native program copied in beside it; see `backend/relay`), so the hook needs
  no bash, python3 or JavaScript runtime and starts in about a millisecond. The relay
  sends the agent's payload, unread, with when it started and the processes it runs
  under, and prints what the runner answers. The runner reads the payload (`session_id`, or Antigravity's
  `conversationId`), drops Claude Code subagents (`agent_id`), Claude Code inside Cursor
  (`cursor_version`, `CURSOR_VERSION`) and a Codex started by another Codex
  (`CODEX_THREAD_ID` other than the session), prints nothing but the `{}` Antigravity
  expects, and reports within two seconds or gives up.

Each shell the runner starts gets `NOVADECK_TERMINAL_ID`, and with the integration
`NOVADECK_HOOK` (and on Linux and macOS `NOVADECK_MCP`, the runner's own MCP launcher),
and `NOVADECK_REPORT` and `NOVADECK_REPORT_TOKEN`:
a Unix socket in a private temporary directory, or a named pipe on Windows, and a random
token for that shell. Agents' hooks and Novadeck's MCP server reach it through the
relay, as the [relay protocol](#relay-protocol) below describes. From each hook's report
the runner records the agent's session for the terminal whose token matches, keeping the
report with the largest `seq` (the hook's start time) per agent, so `/clear`, a fork, or another agent
run in between never replaces a later session with an earlier one. Processes that only
inherited a shell's environment report too, so the runner ignores a report while the
shell itself holds the foreground (Linux and macOS tell; as from a tmux server or an
editor started there and running elsewhere), on Windows one made before a line was
entered since the last prompt, and a new `startup` session while another agent session
holds the foreground (an agent run by that agent). A session switch such as `/clear`
reports its own source and is kept, as is a new conversation of the same agent reported
without a source (Antigravity).

### Relay protocol

The relay (`backend/relay`) and the runner's endpoint (`shell/reports.ts`) speak
JSON, one message per line, over `NOVADECK_REPORT`. The endpoint speaks only this
protocol. A relay's first line starts `{"relay":<version>,`, currently 2, and names what
the connection carries; the endpoint ends a connection whose first line is anything else,
or a version it doesn't speak, without an answer, and logs that once.

**Versions.** An agent's plugin starts the relay of whichever install connected it last,
on Windows or outside Novadeck's terminals (on Linux and macOS a terminal's agents start
its own runner's relay, through `NOVADECK_MCP`), as the desktop app and a standalone
runner can share a machine, so a runner can meet an older or newer relay than its own. When the protocol changes incompatibly, the version
goes up, and the runner keeps taking the one before for a release (`relayVersions`).
That holds from version 2, the relay's first: the scripts agents ran before it, on
Novadeck's own runtime, aren't served, so an agent connected by an install from before
the relay gets Novadeck's tools once it is connected again.
`novadeck-relay --version` names a copy's crate version and protocol.

**MCP session**, started by the `mcp` launcher (on Windows, by the plugin itself) as
`novadeck-relay mcp <plugin version> <MCP versions, newest first>`:

1. The relay sends `{"relay":2,"kind":"mcp","terminalId":…,"token":…}`.
2. The runner takes the session with `{"relay":2,"ok":true}`, in the relay's version.
   Until then the relay reads nothing of the agent's, so when the runner refuses it, or
   doesn't take it within 8 s, as a busy runner may not, within the 10 s an agent gives a
   server to start, or can't be reached, the relay answers the whole session itself, with
   no tools, and says why on stderr, which agents keep in their logs.
3. Then it carries the agent's JSON-RPC lines to the runner unchanged, and the runner's
   answers back, each as soon as it is ready. The runner serves the MCP server itself
   (`shell/mcp.ts`), and checks the token on every tool call. A token that can't be a
   runner's gets the handshake with no tools.
4. When the agent closes its input, the relay sends `{"relay":"eof"}` on a line of its
   own, rather than half-closing, which Windows' pipes can't. The runner answers what is
   under way, then closes, and the relay exits.

**Background sessions.** With `CLAUDE_JOB_DIR` in its environment, a relay of either kind adds
`"background":{"job":"<that folder>"}` to its first line. Claude Code's background service keeps
the environment of the terminal that started it, which may be gone, or another runner's. So the
relay then takes the endpoint and token from `background.json` beside itself, `{endpoint, token}`,
which the runner writes for the person alone each time it listens, and falls back to its
environment. The runner takes either token, and only to know that the relay is one of its own:
which terminal the session is in, `terminals/binding/moved.ts` decides
([Agent messaging](agent-messaging.md#moved-sessions)). Where that environment has none of
Novadeck's variables, `terminalId` is empty and `background` has `"outside":true`. Such a session
may have nothing to do with Novadeck, so its MCP relay waits for no runner: it answers the agent at
once itself, with no tools, and joins the runner meanwhile, which answers the first line only once a
terminal is bound to the session, if ever. The relay then sends
`notifications/tools/list_changed`, on which Claude Code lists the tools (probed 2.1.358).

A background session's relay outlives the runner. Once the runner closes, it tries the endpoint
`background.json` names then, after 250 ms and up to 5 s apart, with a new first line and nothing
the agent sent before. It answers the requests under way itself (`lasting.rs`), declares
`tools.listChanged`, and tells the agent `notifications/tools/list_changed` once taken. Three
runners in a row that don't take a session taken before end the tries, and each tool call then
says so. One never taken is tried on, up to 60 s apart, as a runner that closes ends it the same way.

A line over 1 MiB is answered with error `-32600`, carrying the id that closes the line
or else the first its start names, and skipped; the session goes on. Outside Novadeck's
terminals the relay answers by itself: `initialize`, `ping`, an empty `tools/list`, and
`-32602` for any tool.

**Hook**, run by the `hook` launcher as `novadeck-relay hook --config <relay.json> <agent>
[event]`. `relay.json`, which the runner writes beside the relay, holds what the relay
knows of the agents: the events that ask, by agent; the variables it forwards; and what
each agent prints without Novadeck, by event and for any other (`*`), from each harness's
`messaging.silent`. Options come before the agent, as `--name value`, and every option
takes a value: a relay passes over the options it doesn't know, so a later launcher's
work with it, and an option without a value would be read as the agent.

1. The relay reads the agent's payload, up to 1,000,000 bytes, and sends
   `{"relay":2,"kind":"hook","terminalId","token","agent","event","seq","deadline","ancestors","env","payload"}`,
   with `background` where it runs in one (below).
   - `seq` is when the hook started, and `deadline` when it gives up, in epoch
     milliseconds with a fraction.
   - `ancestors` is up to eight `{ pid, name, startedAt }`, nearest first, `startedAt`
     in epoch milliseconds and left out where unknown. They come from `/proc` on Linux
     and the kernel on macOS, named by the path each was started by, and on Windows from
     a process snapshot, named by their program without `.exe`, where the walk stops at
     a recorded parent that started after its child, another process given an ended
     parent's pid. The runner names the agent's process from them, and on Windows, where
     a hook's shell starts slowly, when the agent fired the hook (`firedAt`): when the
     ancestor just below the agent started, the shell the hook runs in, seconds before
     `seq`. Elsewhere `seq` tells, and the ancestor below the agent may be a long-lived
     process of its own, as under a wrapper script that doesn't `exec` it.
   - `env` holds the variables `relay.json` names, by name, as the hook found them:
     `CLAUDE_PID`, `NOVADECK_PI_PID`, `CURSOR_VERSION` and `CODEX_THREAD_ID`.
   - `payload` is the agent's JSON as text, unread. The runner prunes it.
2. The runner answers one line, `{"stdout": string | null, "leaseId": string | null}`: a
   report at once, an ask by the relay's deadline (at most four seconds after `seq`),
   leaving half a second to print and acknowledge.
3. The relay prints `stdout`, or else what `relay.json` says the agent needs without
   Novadeck (Antigravity's `{"decision":"ask"}` before a tool, `{}` otherwise). When a
   lease came and printing succeeded, it sends `{"ack":"<leaseId>"}` on the same
   connection.
   A lease may name only a notice and no messages; it is acknowledged the same way.

A hook gives up two seconds after it starts when it reports, four when it asks, and five
for Claude Code's status line. For the status line, the relay also runs the person's own
command, as their Claude Code settings name it, beside the report, and prints it: in
`/bin/sh`, or on Windows in Git Bash, as Claude Code runs it, in a job object that ends
everything it started at the deadline. Without
the relay, the hook launcher prints what `relay.json` would, as it is written from the
same tables.

**Fetch**, run by the launcher of Nova (`shell/nova/nova`, from
harnesses/nova's `launcher.ts`) as `novadeck-relay fetch nova` before each start: the runner answers
at once where the program is in place, and otherwise downloads the pinned build for its system
(`harnesses/nova.ts`), the relay showing its progress in the terminal. While Nova is off
(Preferences > Experimental, settings' `nova`, the one switch of Nova and the tour), the runner
refuses with `Turn on Nova in Preferences > Experimental.`, so nothing is fetched or started, the
tour's agents included. Once it is in place the runner says so with the variables its Nova is
given, `{"ready": true, "env": {...}}`: Nova's model service's (`NOVADECK_NOVA_BASE_URL`,
`NOVADECK_NOVA_KEY`), with a ticket the runner's Novas share, the tour's too, until it nears its end
(asked for as `{"kind":"nova"}`, or the tour's `{"kind":"tour"}`, which replaces the one kept;
harnesses/nova's `NovaTickets`, from
`${NOVADECK_NOVA_ENDPOINT ?? "https://novadeck.dev/nova/v1"}/tickets`). Where the service refuses,
a progress line says why and Nova starts without it. The relay prints them on stdout, one
`NAME=value` a line, a value of plain characters alone, and the launcher takes those two names
alone. The fetch also starts a new session in Nova's agent folder on Nova's default model, Luna,
where its `settings.json` names no model of its own (`seededSettings`).

`nova` (`nova.cmd` on Windows), in the shims' folder, starts that launcher while Nova is switched
on, which the runner keeps the shell folder's `nova/on` for (`Nova.switched`); the folder
then goes first on PATH in Novadeck's terminals, connected harnesses or not, so a person starts
Nova by its name, over any other `nova` (Panic's Nova, OpenStack's client), never outside
Novadeck's terminals. While Nova is off, `nova` runs another `nova` on PATH as it would run, or,
with none, says what turns Nova on; the folder goes first only for connected harnesses' shims.

Commands start it by the word `novadeck-nova` (harnesses/nova's `novaProgram`), which the runner turns
into the launcher's path as the shell starts the command (`novaStartup`). A pi session whose
transcript lies in Nova's own agent folder (`novaSession`) is Nova's: its
resume, a sleeper's wake and a History restore start `novadeck-nova --session <file>`
(`Claims.isNova`), needing no connection of the person's pi; a sleeper of it is never stuck on
their pi, and History finds its conversation by that file. Disconnecting the person's own pi in
Preferences still forgets every pi session the runner kept, Nova's among them. On Windows
the launcher gives pi `--tools -bash,+powershell` for that launch where it finds no bash of
Windows' own: no Git Bash in either Program Files, and no `bash.exe` on PATH but WSL's launchers
(System32's, WindowsApps'), which pi would otherwise take and which run commands in Linux.

1. The relay sends `{"relay":2,"kind":"fetch","terminalId","token","name"}`.
2. The runner answers a line `{"progress":"<line>"}` for each step (a download's whole
   percent, then unpacking), then `{"ready":true}` or `{"error":"<reason>"}`, and ends the
   connection. A download takes as long as it takes; the runner gives up on one that sends
   nothing for 30 s. Launches fetching at once share one download.
3. The relay writes each progress line to stderr, over the last on a terminal, one under
   the other elsewhere; it exits 0 once ready, and otherwise 1 with
   `Novadeck couldn't get Nova: <reason>`. Outside Novadeck's terminals it fails at once.

The runner doesn't check the terminal's token for a fetch: its endpoint is the person's
alone, and all a fetch can ask is the pinned, checksummed download.

On Windows the runner also runs the relay for what it would otherwise start PowerShell
or taskkill for:

- `novadeck-relay environment` prints the registry's environment variables,
  unexpanded: a line for each text value of the machine's and then the user's
  `Environment` key, `machine` or `user`, its name and its value, each in base64 of
  its UTF-8. A new terminal's PATH is built from them, as Windows builds a new
  console's. Where the relay can't run, Windows PowerShell prints the same lines.
- `novadeck-relay tree <pid>...` prints, a JSON line per pid,
  `{"root":<pid>,"processes":[{"pid","startedAt"},...]}`: the process and every one
  under it, counting a process as a child only if it started no earlier than its
  recorded parent.
- `novadeck-relay end <pid>:<startedAt>...` ends each of those processes still running
  that started then, and no other given its pid since.
- `novadeck-relay jobs` runs as long as the runner keeps its input open and holds the
  terminals' job objects, answering a JSON line, `{"n":<n>,...}`, for each line asked,
  `<n> <ask>`: `hold <terminal> <pid>[:<startedAt>]` puts that process in a new job for the
  terminal (`held`), `members <terminal>` lists the job's processes as `tree` does
  (`processes`, null for none; only processes the job holds, each checked on the handle its
  start is read from, so a pid reused since is never one), `release <terminal>` lets the job
  go, and `end <pid>:<startedAt>...` ends processes as `end` does. Its exit ends nothing. The
  runner starts it with itself and ends its input as it closes, after the terminals; a
  terminal whose hold it doesn't answer in time gets no job, and the rest go on.
- `novadeck-relay held <file>` waits up to about a quarter of a second for `file`, then
  removes it: a cmd terminal's startup command runs after it, so it starts inside its job.

On macOS the runner runs it to list each terminal's processes (see "Closing"):

- `novadeck-relay tagged <variable>` prints, a JSON line per process of the user's that
  started with `<variable>` in its environment, `{"pid","startedUs","value"}`: its start in
  microseconds since the epoch, and the variable's value there. It reads each process's
  `KERN_PROCARGS2` (never its arguments for the variable) and leaves out one whose start
  changed while it read, and one outside the relay's own resource coalition, the app's, as
  what launchd started. macOS keeps the environment of a restricted program (every Apple one,
  and apps with restricted entitlements) from other processes, so those are never listed.
  It fails where its own coalition can't be read, and the runner then ends nothing.

`works.watch` reports a work per tracked worktree, keyed by its root (`{ root, terminalId | null,
projectId, working, branch, base, firstSeenAt, merged, added, removed, files, conflicts, … }`; `removed`
carries the root, and a conflict with another work names its root and owner). `works.look({ root })`
marks it read, `works.show({ root, terminalId? })` shows it as a changes item on its owner's bar
(`terminalId` names the bar for a work with no owner), and `works.close({ root, force? })` closes the
worktree as the person asks, through the worktrees service: it answers `{ closed: true, kept?, keptHead?, branchDeleted }`, or, without `force`
and with the worktree holding uncommitted files or commits main lacks (squash- and rebase-merged
work does not count, also once main has changed its files again), `{ closed: false, holds }` for the person to confirm before `force`. It
refuses with `CONFLICT` and the reason while its owner's agent is working in it (checked afresh in
the service's queue), when git status can't be read, the worktree has submodules, or it holds an
untracked git repository of its own with work no remote has (even with `force`), and answers `NOT_FOUND` for a root that is no work. A work that is `safe` (below) closes unforced
without that question, as it was read afresh just before the removal (an uncommitted file made since
still asks); the agent-facing `close_worktree` is unchanged. These work with agent worktrees off.

A work also carries `uncommitted` (paths changed and not committed: staged, unstaged or untracked, not
ignored, plus untracked files the snapshot leaves out for their size or as secrets), `unpushed` (HEAD's
commits no remote-tracking branch holds, `git rev-list --count HEAD --not --remotes`) and `safe`: closing
it leaves nothing that lives only there, which is `(merged && uncommitted === 0)` or `(pull request closed &&
uncommitted === 0 && unpushed === 0)`, or nothing uncommitted on the very commit the forge merged, never
while its pull request is open or a draft. A merged work
ignores `unpushed`, as a squash merge often deletes its remote branch. Each is absent where it couldn't be
read. Its `pullRequest` (from the forges) carries `ci` for an open one: `failing`,
`running`, `passed` or `none` (none ran), absent where the forge couldn't say or the pull request is
merged or closed. Since revision 18 it also carries `base`, the branch it targets, whatever its state;
for an open one `checks`, each check on its latest commit (`name`, and `state` of `passed`, `failed`,
`running` or `waiting`, for a runner, an approval or an earlier job), in the forge's order, at most 100,
absent where `ci` is or the forge listed none; and `review`: `approved`, `changes_requested`,
`required` or `none`, absent where the forge couldn't say. libraries/forges' README says how each forge's
terms map to these. The runner keeps more of each check than the work carries (its runner kind, since
when), for the agents' listing (`wirePullRequest` in `backend/runner/src/forges/wire.ts` picks the
work's fields).
`works.fetch({ projectId })` fetches origin now in every repository the project's works are in, through the
worktrees service's fetcher (a fetch already under way is waited for, not repeated), reads those works
again and answers once every fetch has ended, failed or not (a failure keeps `fetchedAt`); a project with
no works answers at once.
`works.origins({ projectId })` (revision 19; a UI asks `supports("works.origins")` first, and an older
runner reads as none) names the repositories of the project's works whose fetches fail now, oldest
failure first: each by its folder's name, git's reason for the last failure and when the failures began
(`MainFetcher`'s `failingSince`, the first failure since the last success). It reads only what the
fetches left, with no git run, so the footer asks it every 20 s. A repository with no `origin` remote
has nothing to fetch and is never named.
`terminals.wakes()` (revision 64; a UI asks `supports("terminals.wakes")` first) streams the agents
the last stop cut short that the person is asked about, the whole list each time: `terminalId`,
`agent` and `why` (`running`, `waking` for its own background task or wake-up, or `messages`). It is
empty where Novadeck was gone over 45 minutes. `terminals.answerWakes({ terminalIds, wake })` wakes
those named or leaves them asleep; the first answer stands, and an id no longer asked about is
ignored. A UI from before revision 64 asks nothing, so there they sleep until opened.

`works.leaving({ terminalIds })` (revision 63; a UI asks `supports("works.leaving")` first) names the
worktrees of these terminals that would stay for what they hold if they closed now, read afresh, their
pull requests too (waiting 1.5 s at most for the forge): `{ root, terminalId, branch,
title?, holds }`, `holds` in words ("2 uncommitted or untracked paths and an open pull request (#12)").
The others go by themselves once their terminal closes, but one with submodules, or one someone is still
in ten minutes later. `works.answerLeaving({ answers })`, each `{ root, terminalId, trash }`,
tells what the person said of the ones named, before their terminals close: cleanup closes one to `trash`
as `works.close` with `force` once its terminal has closed, and leaves any other, though it could go by
then. An answer counts for that terminal's close alone, takes the place of an earlier one, is forgotten
after a minute, and counts for nothing where another terminal has the worktree by then. With an older runner the UI closes without asking of
worktrees, and what isn't safe to remove stays.

The runner keeps who owns each git worktree its agents work in in a `worktrees` table (schema 14):
the worktree's real path (the key), its repository's git common dir, branch, the commit it started
from, its project (which cascades), its owner terminal (plain text: a live terminal or one in History,
null once orphaned), whether it was adopted and whether Novadeck made its branch. The agents' `open_worktree`,
`take_worktree`, `close_worktree` and `give_worktree` tools are the only way ownership changes; they
reach the runner as the relay's `openWorktree`, `takeWorktree`, `closeWorktree` and `giveWorktree`
calls, and a listing of the tools asks it `worktrees` (whether Preferences has them on). At start the
runner checks every row against the disk and the terminals (see agent-workspace.md, "Worktrees"). A
`take` approval on `terminals.approvals` asks the person to let one agent take a worktree another
terminal owns.

The runner saves, per terminal, in a `terminals` table next to the sessions: its
session, last directory, latest session per agent, when it last showed a prompt, and
its transcript (the serialized screen and scrollback, without the alternate screen,
capped at 256 KiB), its title, the command it was opened with and the program it last
had in its foreground, until it is closed. The directory, agent sessions and title are
saved as they change, the rest every five seconds when changed, when a shell exits, and
on `persist()` and `close()`, which save before any shell ends. The transcript is saved
separately, after the runner masks what looks like a secret in it (known token prefixes,
values named like secrets, keys, long key-like runs; anything else may still be saved).
Only a terminal whose screen changed is queued, at most every 30 seconds; one whose shell
exits or restarts goes first in the queue. One transcript is masked at a time, for the
whole runner. `persist()` and `close()` also give the changed screens one pass of about a
second, written until that second is over (as the runner closes, its records close only after it); a transcript
unfinished then keeps its last saved copy. A transcript that cannot be masked is not
saved, and the copy saved before stays. A result that arrives after its terminal was
closed, or transcripts were turned off, is dropped. The masked text is sealed just before
it is written: AES-256-GCM with a random nonce and the terminal's id as associated data,
saved as `v1.` and the base64 of nonce, tag and ciphertext, which holds the time the
transcript was saved (8 bytes) and then its text; a restored transcript's "saved" line
shows that time. The key is the 32 bytes the host gives the runner (`host.transcriptKey`; the
desktop app unwraps it from the system keychain: Keychain, DPAPI, or the Secret Service,
which KWallet may offer too). No screen is taken before the key has come; where there is
none (no keyring, a refused unlock, the standalone runner) transcripts are neither saved nor shown for that run, the `transcripts` setting is kept
and the sealed copies saved before stay. At every start, before and without the key, the
store forgets every transcript not shaped as a sealed one (`v1.`, then at least the nonce,
tag and time in base64, and nothing else); a database set aside as
`workspace.sqlite.earlier-<time>` is not touched. A restored terminal's transcript is
opened before its shell starts, waiting for the key at most `transcriptKeyMs` (a few
seconds) from the run's first restore, and is shown only if it opens for that terminal. A
terminal whose copy went unopened because the key came later keeps that copy as it is for
the run: its transcript is not saved again until the next start. See
[transcript-redaction.md](transcript-redaction.md). Closing a terminal forgets it, including
one from an earlier runner.

- `terminals.create({ …, restore: true, resume? })` continues the saved terminal of
  that ID in the same session: in its last directory when that still exists (one that
  resumes its agent, where that session bound: below), with its
  agent sessions, showing its transcript above a separator before the shell's output. On
  Windows both go up into the scrollback, as ConPTY places its cursor at rows counted
  from the top of a screen it takes as its own and would draw over them.
  `resume` names the agent (`claude`, `codex` or `agy`) that ran there. While it is
  connected, the runner builds the command that resumes the session it last reported
  in this terminal (`claude --resume <id>`, `codex resume <id>`,
  `agy --conversation <id>`) and the fresh shell runs it once as it starts, and then no
  transcript is shown. A shell started to resume its agent starts in the folder where
  that session bound, while it exists (else the terminal's last directory), resumed or
  refused, not the last directory, which follows each report's `cwd`: Claude Code's Bash
  tool keeps a `cd`, and a compact's `SessionStart` names it, so the terminal's folder
  moves there, and a session resumed in it would take that folder's project, memory and
  instructions (probed 2026-11-17, `e2e/probes/session-cwd.e2e.ts`; a `/clear` names the
  folder Claude Code started in again, and Codex's and Antigravity's commands keep no
  `cd`). A saved session folder that is the bare folder of agents' worktrees counts as
  none (`sessionFolder`), as in History; a session saved with no folder of its own, as
  older ones were, resumes in the last directory, as before. `terminals.restart({ …,
  resume })` and a resting agent's wake start there too. The runner writes the command to a file of its own, readable
  by the user only, and gives its path to the shell in `NOVADECK_RESUME`. The
  integration unsets the variable, reads and removes the file, and runs the command:
  bash, zsh and fish at the first prompt, after the user's startup files and prompt
  hooks, reporting that prompt once the agent exits; PowerShell after its profile.
  cmd gets the command with `/k`. Nothing is typed, so it never lands in the history
  or in a running program. Input the client writes before the shell took the command,
  other than the terminal's own replies such as focus reports, removes the file and so
  cancels the resume; the shell gets that input instead. The runner resumes nothing, and shows the transcript, for an agent not
  connected (disconnecting also forgets every session it reported), a terminal where
  the agent reported no session, a session another terminal is running or resumed and
  has not closed, and a shell without the integration.
- `agents.list()` answers, for `claude`, `codex` and `agy`, whether the agent is
  installed where the runner runs (its home exists: `CLAUDE_CONFIG_DIR` or `~/.claude`,
  `CODEX_HOME` or `~/.codex`, `~/.gemini/antigravity-cli`; or its program is found, on
  PATH or where its installer puts it, so one installed and never run counts) and whether
  Novadeck's plugin is installed into it, read from the agent's own configuration. For an
  agent that is not installed it also gives `installer`, the one-line command that installs
  it on the runner's platform, which a client opens a terminal with (`terminals.create`'s
  `command`) when the person asks. A list uses the login shell's environment already read and
  starts no shell; `agents.list({ fresh: true })` reads it again first (the look after an
  install, so a program just installed shows), and fresh looks asked for together share one read. A new shell's PATH gets last the folder of each agent found only where its installer puts it (as macOS' PATH lacks `~/.local/bin`), so typing the agent's name starts it, through Novadeck's shim once connected.
  `agents.set({ agent, connected })` installs or removes the plugin with the agent's
  own commands (`claude plugin marketplace add` + `plugin install`, `codex plugin
  marketplace add` + `plugin add`, `agy plugin install`, and their removals). They run
  directly, with `PATH`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` as the user's login shell
  has them (read with `$SHELL -ilc 'echo …; env'`, in the background so listing never
  waits), falling back to `~/.claude/local/claude` for Claude Code's local install; on
  Windows they run through cmd. It answers where the agent stands after, or rejects with
  `AGENT_SETUP_FAILED` saying why.
  An agent that was connected and whose plugin went from it outside Novadeck, or that isn't
  connected while agents of it sleep (which only a connected agent wakes), is listed `lost`
  until it is connected again or the person sets it (revision 14). `agents.watch()` (revision 14) streams the list as `agents.list()` gives it, then again each time an agent's connection
  changes: the person's switch in any client, or a change outside Novadeck, which the runner
  looks for every 15 seconds while anyone follows.
- `agents.limits()` (revision 65) streams each agent's account limits, as its own program
  answered the runner's ask with no terminal of it needed (`accountLimits`: the `agent`, its
  `limits`, the windows a terminal's telemetry holds, and `at`, when they were read): the
  list as it stands, then the whole list again each time an account is read. The runner asks
  only while a client follows this, each account at once if its last ask is older than ten
  minutes and then every ten minutes, so the footer shows an account whichever terminals are
  open, and usage from outside Novadeck counts. An agent with nothing to tell has no entry:
  one not installed or not signed in, an account without windows, or a harness with nothing
  to ask (dev-docs/harness-coverage.md, "An account with no terminal open"). An ask that
  fails leaves the entry as it was, so `at` says how old it is.
- `agents.detail({ terminalId })` streams what the agent in a terminal does, beyond its
  summary: a snapshot on subscribing, then another on each change (a reader that falls
  behind gets only the newest, and never one equal to the last it read). A snapshot names
  the agent and its session, its activity and telemetry as in the summary, its actors
  (the root first, then each subagent with its kind; a subagent's parent is null, as no
  harness says which agent started a nested one; a subagent seen only through its requests is listed without a kind), each request waiting on the person
  (its kind, tool, the actor asking, what it asks about: a command, a path, a question
  and its answers, or a plan's file, when its hook started it as `askedAt`, in epoch
  milliseconds on the runner's clock, its `dialog`, below, and `detached: true` where it asks
  without holding the agent, as Codex's async questions do, its prompt free: those are listed
  after the requests that hold it), and how much of each
  feature the agent's harness
  tells (`unsupported`, `partial`, `complete`). Actors and requests have runner-issued
  refs, never a harness's own ids; the summary's subagents use the same refs. Its `prompts`
  are the receipts of the prompts given through `agents.prompt` in the bound session (see
  "Prompt receipts" below), and its `box` what the agent's input box holds (see "A box that
  isn't empty" below). Without an agent bound, only `terminalId` is set, with the receipts of
  prompts given an agent at its own prompt before its session binds, and its `box`. The stream follows the terminal from agent to
  agent and ends when the terminal is closed; an unknown one is `TERMINAL_NOT_FOUND`.
  The client's `agents.detail(terminalId)` resubscribes across reconnections and ends
  once the terminal is gone.
- `agents.slice({ terminalId })` streams the rows of the terminal's screen that stand for
  something of its harness's own at its input, so the chat can show them live in place of a
  dialog: a snapshot `{ slice }`, then another on each change, `slice` null while nothing
  shows. A slice (`liveSlice`) is self-contained: `columns`, `rows` of style runs (`text`,
  `width` in columns, `fg` and `bg` as a palette index or `#rrggbb`, null for the default, and
  `bold`, `dim`, `italic`, `underline`, `inverse`), the `cursor` in its rows and columns or
  null, `reason` and `secret`. `reason` says only what the readers tell: `menu`, the box holds
  the harness's own key (`/`, `@`, Codex's `$`) and something was drawn for it; `view`, the box is gone, covered
  (`BoxProfile.overlay`);
  `dialog`, a request that holds the agent whose `dialog` is `raw`. Nothing reads what the rows mean, so it holds
  for whatever a harness draws. A request whose dialog is read, or not yet, shows none: that
  dialog is the chat's to draw. The harness's box rows are left out of a menu: the chat's
  input holds that text.
  Where a thing starts is found against the last screen seen at rest (`readSlice` in
  `harnesses/core/src/slices.ts`): above the box, the rows are walked from the top while they
  match the resting rows in order, as what is above stays or moves up whole, and the first
  that doesn't is its top, and a menu there ends one row short of the box, so a row that
  changed further up is no menu; under it, from the closing rule to the last row drawn, and
  no more rows than the footer at rest is no menu. The side comes from the harness
  (`SliceProfile.side`). Fail-safe: a menu above the box with no screen at rest of this size
  shows nothing; past `sliceLimits` there is no slice, as rows cut short would be the wrong
  rows; a view with no such screen is the whole screen, which holds the view. A view shows
  only once it has stayed 120 ms, as a redraw between two frames has no box either. Mid-turn a
  row that changed above a menu (Codex's `Working (2s)`, streamed text) can land at the
  slice's top: it can't be told from a menu that grew without reading it. A request that
  holds the agent keeps its dialog in the chat; a detached one leaves its prompt free, and
  menus go on showing.
  `secret` marks rows a harness's reader knows as a secret prompt (Claude Code's `Paste code
  here`): they are shown, as the terminal's own stream shows them to the same person, but
  nothing keeps a copy. A slice's rows go to its readers and nowhere else: never to a log, a
  trace, telemetry or a saved state. The screen is looked at only while someone reads,
  at most every 50 ms; a terminal nobody watches costs nothing. It is a stream of its own, not
  part of `agents.detail`, because it changes on every key. It follows the terminal from
  agent to agent, covers an agent shown at its prompt before a session binds (Antigravity
  and Codex bind at a first prompt), and ends when the terminal is closed; an unknown one is
  `TERMINAL_NOT_FOUND`.
  Each change also says `rest`: whether the harness sits at its own idle (`readSlice`'s
  `idle`): at rest, its input box empty, no request holding it, nothing else of its own
  drawn (Claude Code's "Not logged in" footer is drawn: `SliceProfile.notice`). A dialog drawn where the box reader takes it for the box has text in it (as Codex's
  question panel does), so it is no idle. The first snapshot comes with the first look, so
  it always says; a look that read no screen says `rest: false`. With `screen: true` in the
  call, each change carries the whole screen as a `view`-shaped slice too, which the chat
  asks for only while it has nothing to show.
- `agents.keys({ terminalId, keys })` writes keys to the terminal's agent as the person's, for
  what shows in `agents.slice`: a chat holds no control of the terminal, so `terminals.write`
  isn't its way in. They wait out what holds the terminal's input, as a prompt's paste, as the
  person's do. A terminal with no agent is a `CONFLICT`, and so is one with a request that holds
  the agent and whose dialog the chat can answer; a dialog no adapter read takes keys.
  The chat's rule for them: when the draft calls up a menu (`opensMenu` in
  `contract/protocol/src/harnesses.ts`: a leading `/`, a last word starting `@`, on Codex `$` too)
  over an empty box, the draft goes as keys and what is typed goes after it, as a diff of the
  draft (what was added, Backspaces for what went, Ctrl-U and the line again for an edit in
  between), so a paste or an IME goes too. That lasts while the text calls up a menu and fits
  one row of the box, as one Ctrl-U clears one row: once it doesn't, as a message goes on past a
  mention, the box is cleared and the words are the chat's again, a long `/` command's refused. Enter goes as a key. Tab, Up, Down and Esc go only while a slice shows, one per
  press: on an empty box Codex's Esc arms "edit previous" and then opens its transcript,
  mid-turn a further Esc stops the turn, Up recalls an earlier prompt and Tab queues. After Tab
  or Enter the text is the harness's, which may complete, run or keep it (Antigravity's Enter
  completes and a second runs): the draft mirrors `agents.detail`'s `box`, and goes once that
  reads empty. Enter goes on its own, at least 150 ms behind the keys before it, as Codex reads
  an Enter right behind text as part of a paste. A view or an unread dialog takes the keys
  itself while it shows, a paste included, but for what the app keeps (Ctrl+Shift, a modified
  key, Ctrl+C over a selection). Stop clears the box first, as a menu takes the Esc it would
  press. A draft the keys can't answer (a mention of a key its harness has no menu for, a line
  break, a control character, a box that holds text, a request's dialog the chat answers) stays
  under `PROMPT_REFUSED`'s rule. While keys pass or a menu shows, `One input`'s take leaves the
  box alone. Leaving the chat with a menu up
  leaves its text in the terminal's box and the draft goes; coming back to a menu goes on from
  the box. A command the person runs so has no receipt and hardly a record ("What a harness
  draws at its input" in dev-docs/harness-coverage.md): the chat echoes what they typed as their
  words, unless an Enter left the text in the box, with the last of the view it opened under it,
  never a `secret` one, for as long as it lives.
- `agents.transcript({ terminalId, actor })` streams an actor's conversation, by the ref
  `agents.detail` names it by, as its harness recorded it: batches of up to 256 items
  from the start of the record in the order the harness wrote them (Antigravity may
  write a tool's result before its call; `call` pairs them), then each one appended,
  and `reset` when the record was
  rewritten (the items follow again from the start). An item is the person's or the
  agent's text, a tool call with its input as text, or a tool's result, numbered from
  the record's start, with when it was written; `call` pairs a result with its call by a
  runner-issued ref. Text past 16 KiB is cut short and marked `truncated`. Reasoning
  appears only where the harness's own terminal shows it to the person as the agent's words:
  Claude Code's updates (a thinking block of its `narration` kind), which come as `assistant`
  text items with `thinking: true`, the chat drawing them tagged "summary" as its terminal
  does. Codex's and Antigravity's terminals show none of their reasoning as such (see
  [Harness coverage](harness-coverage.md)), so none of it appears, nor does any other thinking. `outcome` says what came of a tool call, as its harness's decoder read it
  from the record, before any cut, and null where the harness says nothing: `failed`
  (true, false, or null where unknown), `exit`, `running` (it goes on past this result, a
  command in the background, whose `failed` stays null), `size` (a count and its unit) and
  `change` (lines `added` and `removed`, and the first 40 diff lines, with a number where
  the harness records one). A call's item holds what its input says, `change` alone, its
  result's the rest; the chat's core joins them by `call`, keeps an input's `change` only once
  the result says `failed: false`, and holds what is marked `opening` (read from the words a
  result opens with) only for a call of kind `run`, `read` or `write`.
  `scripted` marks a call Codex made inside a script of the agent's (code mode), recorded as
  an event of its own after the script's call, in order, with nothing naming the script. It reads Claude Code's session transcript and its per-subagent ones,
  and Codex's rollouts (a subagent's found on its parent's day or up to a week later),
  without the context either harness writes in the person's place, their developer or
  meta records, and Antigravity's (the step log its hooks name: the person's request
  without the context wrapped around it, the agent's words, each tool call and its
  result, never its reasoning or its other system steps). A Codex agent's transcript also holds
  the messages other agents sent it, as role `agent` with `author` naming the sender's
  path (`/root`, `/root/<name>`), which the chat shows as its subagents' reports. A call that
  starts a subagent (Claude Code's Task/Agent, Antigravity's `invoke_subagent`; not Codex's
  `spawn_agent`, whose reports come as those messages) has `run.subagent: true`, and the chat
  draws it apart from the commands, with its result as the report. One started in the
  background answers at once with a launch note, whose `outcome.running` is true; its report
  comes later as a second result of the same `call`: Claude Code's task notice (a user record
  or, while a turn runs, a queued attachment), Antigravity's system message that the subagent
  went idle (or failed: `failed` true, as for one killed by `manage_subagents`). The chat
  takes the last result that doesn't say `running` as the report. Nothing is recorded for a
  background subagent when its session exits. A user item marked `interrupted` is where the person
  interrupted the turn: Claude Code's and Codex's records hold their own, and for
  Antigravity, whose record holds none, the runner adds one where an Escape that stood
  came: after the turn's last steps, before the person's next prompt written after the key.
  An item of role `note` is what its harness recorded between turns (`note`): the mode it says
  it's in, each time it says so, a plan approved, or a compaction, whose summary is its `text`.
  What each harness says is in [Harness coverage](harness-coverage.md#what-each-says-between-turns).
  A user item with `ring` is the line Novadeck's doorbell typed, as all three harnesses record
  it: its nonce, and `replies` where it carries the person's Inbox replies. Only a text that is
  exactly such a line has one, so a person's words with a line stuck in them stay theirs, and
  `text` stays as recorded. It comes from the record, so it holds for a session read later.
  The messages themselves come by hook and are no items: a client tells what a ring brought from
  `messages.watch`, by `deliveredAt`, from up to 2 s before the ring's `at` to the same before the
  next prompt's, which is every message of that turn, a tool call's too. Where none match, it
  says nothing of how many there were, as `messages.watch` lists only what the runner keeps.
  It keeps them with the terminal, by the transcript's latest step at the key, so they
  keep their place after a runner restart. Each line's shapes go through its harness's
  lists (`transcripts.shapes`, `harnesses/core/src/shapes.ts`): an
  unknown one inside the conversation (a block of a Claude Code user or assistant message or a
  prompt the person queued mid-turn, a Codex response item, an Antigravity MODEL or USER_EXPLICIT step) leaves a `note` item of type `gap` where it stands, its text the line as written, or none where that line holds the agent's reasoning too, which stays private, and the chat marks the spot;
  other unknown shapes, metadata a harness release adds often, send nothing. The runner
  logs `transcript.unknown` once per unknown shape and harness version per runner
  (metadata up to 16 a version, a conversational shape always), with the harness, its version, the shape's key (a tag's name left out) and
  whether it is inside the conversation, never the line. The runner reads no further ahead than it has sent, but a remote client's own
  pace is not tracked: a large record on a slow link fills the socket's buffer like any
  other output.
  Whenever the record has been read to its end for now and has given no item, the stream says
  what it holds as `{ type: "read", found, lines, unread }`: whether its file is there, how
  many lines it has, and how many of those gave no item and hold no shape the decoder knows
  to read or skip (`unread`). It is what lets a client call a conversation empty: a record
  that is read, with `unread` 0, or not there yet, is one; a `NOT_FOUND` or an `unread` over
  0 is not known to be. The record alone doesn't make a chat empty: the client also needs `rest` from
  `agents.slice` and no turn seen in `agents.detail`'s activity.
  An actor the terminal's session does not have, or without a transcript Novadeck reads,
  is `NOT_FOUND`; the stream ends when the terminal's agent leaves that session. The
  client's `agents.transcript(terminalId, actor)` resubscribes across reconnections,
  yielding `reset` before the items follow again, and ends without one when the actor
  is gone.
  A user item whose prompt carried images lists them as `images`, in the order of the
  `[Image #N]` places in its text: for each, `offset` (where the line that holds it ends in
  the record, in bytes), `index` (which of that line's images it is) and `mime` where the
  record says one. They carry no bytes and no path. All three harnesses list them, each from
  its own record: Claude Code's `image` blocks of a user message or of a prompt queued into a
  running turn (inline base64; the `isMeta` record that follows with the file's path is not
  read), Codex's `input_image` parts (inline `data:` URLs, between the tags that name the
  file), and Antigravity's `media` (from 1.4.9, listing the copy saved under the
  conversation's `.user_uploaded`). An Antigravity of 1.4.3 and before keeps the path in the
  words and lists no image, and an image the record holds some other way (a URL) is none.
- `agents.transcriptImage({ terminalId, offset, index })` answers a listed image as `{ state:
  "ready", mime, src }`, `src` a data URL of a PNG, JPEG, GIF or WebP of at most 8 MiB, or
  `{ state: "unavailable", reason }`: `gone` (the file is no longer there or isn't in the
  session's uploads), `too-large`, or `unreadable` (not one of those formats by its first
  bytes, not a plain file, or a file that may hold secrets, as `companions.content` reads
  them). The runner finds the picture again itself: it reads the one line of the bound
  session's own transcript that ends at `offset` (never anything the caller names), takes the
  `index`th image its harness reads in it, and for Antigravity's file serves it only if it
  lies, links resolved, under `brain/<session>/.user_uploaded`. The type is the bytes', not the
  record's. A terminal with no bound session, a record gone or rewritten, or a line with no such
  image is `NOT_FOUND`; an unknown terminal is `TERMINAL_NOT_FOUND`. The client's
  `agents.transcriptImage(terminalId, { offset, index })` makes the call.
- `agents.prompt({ terminalId, text, images?, at?, automatic?, along?, ref?, setAside? })` gives the terminal's agent a prompt as the person
  would paste and submit it (`automatic: true` marks a fixed line an Inbox button sends, such as "continue", not words the person wrote: the turn it starts withdraws no ask from the Inbox, see [Agent messaging](agent-messaging.md); a strict-schema field added with the protocol version unchanged, as the repo does while client and runner ship together; `text` is 1 to 16,384 characters; its line breaks, CRLF and a lone CR included, are taken as one line break each and stay
  line breaks in the box). It needs an agent bound, or one showing its own empty prompt
  before its first session binds (Codex before its first prompt), and no request waiting
  on the person, whose dialog would take the text: otherwise `CONFLICT`, as when the
  screen takes no bracketed paste. Text a TUI would read as more than a message is
  refused with `PROMPT_REFUSED` before anything is written, in every harness alike, by one
  rule in the protocol package (`promptRefusal`, judging the text trimmed, as a client sends
  it): a control character in the text as pasted, its ends included (C0 but line feed and
  tab, DEL, C1: an escape would end the paste early and type what follows as keys, a Ctrl-U
  clears the box; line breaks, CRLF and CR alike, and the tab pass); text of nothing but
  white space (an empty message); a leading `/` (a slash command: Codex's "Unrecognized
  command" leaves the draft, a known one runs); a leading `!` with nothing after it (a text
  that starts with `!` is a shell command, below); an `@name` at the very end (Codex's file
  picker stays open and its Enter picks a file; a trailing space or line break closes it,
  but the trimmed text is judged); a lone `$` or a `$name` starting with an ASCII letter or
  `_` at the very end, whatever follows in the name (Codex's skill picker, whose Enter turned
  `look at $skill` into `look at $skill-creator`, and also took `$pdf2`, `$s3-upload`,
  `$a.b` and `$ns:skill`; `$5`, `$1.50`, `$-` and `$é` are no skill), in a shell command too:
  Codex's pickers open in its shell mode (`echo @` took a file, `echo $` a skill). An `@`
  inside the text (`a@b.co`, `@README.md what is this`), and a leading `#`, `&` or `?`, go
  through as text in all three (probed). `promptRefusal` is the rule a client may use to
  warn first. CRLF and CR are line feeds, and the white space around the text is not sent.
  The words that follow an answer as a prompt are judged by the same rule before any key of
  the answer is pressed, with `!` still refused there: words after an answer are a message,
  never a shell command.

  The runner holds the person's keys and reads the agent's input box off its screen,
  through the harness's adapter (`harnesses/*/src/box.ts`, which knows how that harness draws it,
  which of its text is a faint suggestion, not the person's, and whether it is in its shell
  mode): where the box is not on the screen, or a view, menu or dialog covers it, the call is a
  `CONFLICT` that wrote nothing. It waits up to 3 s for the box to read empty and in its
  prompt mode (the TUI may be clearing the text of the prompt just sent before, or leaving
  its shell mode after a command's Enter). Whatever the box still holds then is seen to as
  "A box that isn't empty" says below. Otherwise it writes the text as one bracketed paste
  and presses Enter once the box holds exactly the text (whitespace aside: the TUI wraps and
  indents it) or, for text a TUI may collapse (several lines, or over 200 characters), only
  the placeholder it shows for it, on two reads running; the words already on the screen
  elsewhere, or a spinner redrawing it, are no matter. Where a paste is keys
  (`pastesAsKeys`), the box must have held it for the adapter's `pasteWindowMs` too: Codex
  takes an Enter within 120 ms of a paste's last key as a line break in it, and from 0.174.0
  that holds after the paste shows, so a sooner Enter left the prompt in the box, unsent
  (250 ms; the doorbell's ring waits the same). A message whose box went into its
  shell mode as it landed gets no Enter (`PROMPT_FAILED`). It checks again that no request
  waits on the person right after the box read empty, and once more once the paste landed:
  with a request waiting then, no Enter is pressed (`PROMPT_FAILED`, the paste a draft), as
  its dialog would take it. It resolves after that Enter. When none of that happens within
  5 s, the call fails with `PROMPT_FAILED`: no Enter is ever pressed after a failed check, so
  what landed stays in the box as a draft. The reader fails closed: the box is read through
  the adapter of the agent admitted, and a screen it is not found on (the agent exited, a
  dialog, a footer saying shell mode over a prompt marker) writes nothing. A text that shows
  whole in a box taller than the screen has no first row to read and would stay as a draft,
  so it is refused first with a `CONFLICT` (nothing written, the message saying to enlarge
  the terminal or shorten the text): its lines, wrapped at word boundaries at the screen's
  columns less the marker's two (tabs spread to multiples of eight columns), plus a row of
  margin, take more rows than the harness leaves for its box; a text the harness certainly
  collapses to a placeholder is not refused. The rows left and the thresholds are each
  harness's own, probed, in `dev-docs/harness-coverage.md` and `harnesses/*/src/box.ts`. A box's own
  lines may be indented, tab and trailing spaces included, and hold blank lines; text is
  compared without its white space, and without the emoji a harness drew blank, unless the
  text is only emoji. The runner's headless terminal counts wide characters (emoji
  sequences, CJK) as a TUI's own do (`@novadeck/emulator/width`), so a redraw erases
  the rows the TUI means. The person's keys are held from before the box is looked at until
  the Enter is out, at most the wait for an empty box, a shell command's switch (up to 5 s), the paste's 5 s and a margin of 2 s.

  `setAside`, which only the person's own Send in a chat gives (an automatic prompt or a
  doorbell ring never does), is the refs of the questions the person saw waiting (1 to 8 of
  `agents.detail`'s `requests[].ref`, `setAsideRefs`). It sends over those questions (Claude
  Code's AskUserQuestion, Codex's request_user_input, Antigravity's ask_question) instead of
  refusing them `pending`: in the prompt's own turn of the terminal's input queue, so nothing
  comes between, they are set aside and the words go. A ref no longer waiting is no matter;
  any request waiting that it doesn't name is still `pending`, so a question that came after
  the person looked is never set aside unseen. Where the words will go as a prompt (`interrupts`), a text the
  box has no room for is refused (`too-tall`) before the question is touched; where they go
  as the question's answer (`skips`) the box isn't used, and the rare fallback below checks
  it only as it gives the prompt, the words coming back. How depends on what the
  harness's Escape does in its question dialog (`MessagingProfile.questionEscape`), never on
  its name, and goes through the answer driver's bookkeeping (the person's keys held, the
  dialog read off a settled screen first, a turn that just put it up given its settle time).
  Where Escape ends the turn there (`interrupts`: Claude Code, Codex), Escape is pressed once,
  the runner waits for the request to leave `pending` (its hook a moment behind the dialog, up
  to 10 s, then a `CONFLICT` `pending`), and the words follow as any prompt, images and all,
  with their receipt: the model's one call holds the dismissed tool and the words. Where it
  only skips the question on screen (`skips`: Antigravity), the words go as the answer to the
  question on screen through its Write-in, as `agents.answer`'s `chat`, the later questions
  skipped: one call, the words in the tool's result, so no prompt is typed and `tracked` is
  false; images there are a `CONFLICT` with reason `question-words-only`, pressing nothing.
  The words must be a message either way (`promptRefusal` without the shell form: a leading
  `!` is `PROMPT_REFUSED`). A request that is no question (an approval, a form, a plan),
  even named, or a question whose dialog isn't read (raw, or one that doesn't read now, as
  Codex's with its notes field open, which is left as it is), is still a `CONFLICT`
  `pending`, pressing nothing. What holds the agent is looked at again right before each key,
  as an approval may come while the runner waits for the screen to settle: one came, and
  nothing more is pressed (`pending`), as Escape would deny it. A question the person
  answered in the terminal as the Send began is gone, and the words go as a plain prompt.
  Escape pressed without the question going is `ANSWER_FAILED`, the dialog turning `raw`; the
  dialog gone but its hook not clearing within 10 s is the `CONFLICT` `pending` above, though
  the Escape went. Where Antigravity's Write-in fails after a key but before the words went in,
  and the request is gone (a key landed on an option, answering it), the words follow as a
  prompt, never lost and never twice. Measured with the fake model, a Send right after the question showed took about
  1.1 to 1.3 s in all three, most of it the wait for the turn that put the question up to
  settle (1 s from its start); later it is a few hundred milliseconds.

  `images` (1 to 8 paths, `maxPromptImages`) hands the agent pictures the chat holds, which
  `terminals.upload` saved on this runner: an image file (PNG, JPEG, GIF or WebP) in an upload's
  folder, or the call is `PROMPT_REFUSED` before any key, so a client can't have the runner
  paste any other path. `text` may then be empty, though not for Antigravity, whose Enter
  sends nothing for images alone (`PROMPT_REFUSED`). A shell command takes no images, and
  the box must be empty, whatever `along` says (a draft is the usual `CONFLICT`). The runner pastes
  each path as a bracketed paste of its own, all three harnesses reading a path pasted alone as an
  image file (Claude Code and Codex as `[Image #N]` at the start of the box, Antigravity as a
  `📎 N media attached` row above it), and waits, within 5 s each, for the box to show the
  image before the next goes in; then the text follows on the same line, led by a space, and
  Enter. The path is written as a shell reads it as one word (a backslash before each space and
  special character, a Windows path with a space in double quotes: probed on Linux with all three,
  where Codex and Antigravity leave a bare path with a space as text), as the uploads
  folder may hold spaces (`Application Support` on macOS, a Windows profile name). An image
  that never shows is `PROMPT_FAILED` with data `{ reason: "image-not-shown" }`, writing no Enter and taking back what landed by
  the harness's own keys (Ctrl-U in a box of placeholders; Antigravity's Escape, only at its idle
  prompt, as it stops a running turn otherwise). A prompt of images alone has a receipt like any other, settled by a record item of nothing but
  its images' placeholders (Claude Code and Codex; Antigravity takes none alone).
  Images attached in Antigravity already (pasted in its terminal and not sent) count as a draft:
  the usual `CONFLICT`, nothing typed.

  `at` (one offset into `text` per image, in UTF-16 units, none before the one ahead of it, none
  past the end: else the call is invalid, `placesFit`) puts each image where the person put it
  among the words, not all ahead of them. Absent, or with every offset 0, everything above stands
  unchanged. Otherwise the runner pastes in order the words before the first image, the image
  (waited for as above), the words up to the next, and so on, each run of words a paste of its
  own (an empty run is none; the text's edges are trimmed as for any prompt, an image that stood
  in the trimmed white space going to the edge; an image left of any words keeps the one space
  after it that images ahead of the words always had), then Enter. Claude Code and Codex put
  `[Image #N]` at the cursor, so the box, the model's turn and the record read `See this:
  [Image #1] and fix it` (Codex keeps a space of its own after a placeholder). Antigravity
  attaches the image but shows no placeholder at its place (probed 2026-11-09, 1.5.2), so the
  runner types `[Image #k]` itself after each image (`k` counting from 1 in this message),
  from the harness's own profile (`ProfileImages.typed`, `harnesses/agy`); the model and the
  record then read the same, and a prompt with its images all ahead of the words (`at` absent
  or all 0) types nothing. The refusals judge the whole text as before, and also each run of
  words before an image: one ending in an `@name` or `$name` that a space doesn't close (the
  image's path would be pasted into an open picker) is `PROMPT_REFUSED`. A run of words that a
  harness would show as a placeholder (Claude Code over three lines or about 900 characters,
  Codex over 1,024, Antigravity over 15 lines) can't be checked in the box, so the prompt goes as
  if `at` were absent: every image first, then the words, nothing typed for Antigravity, the
  receipt and a later Stop treating it as a leading one; only the placement is lost. The same goes for Codex on Windows, which reads a paste as keys, so a path pasted after words stays text there (CI, 2026-11-09, `BoxProfile.pastesAsKeys`): any prompt with `at` goes images first. A failure takes back what landed, the words ahead of an image too. The
  receipt settles on a record item that holds the prompt's words whatever the placeholders and
  their spacing are.

  When a Stop (`agents.interrupt`) or `agents.takeBox` takes a message with images out of the
  box, where Claude Code and Codex show `[Image #N]` placeholders ahead of the words, the
  placeholders are left out of `returned` (null for a message of images alone) and the files they
  came from are answered as `images`, the paths of the prompts' `images` the box held exactly,
  as the client named them (not their real paths), absent for none. The box is the chat's own
  only when its placeholders are as many as the images of the latest prompts waiting in it (a
  Stop's queued ones, which it moved there, or those back in it) and the words after them are
  exactly those prompts' words. A box that holds more, an image the person pasted in the terminal
  view or words they typed, is `BOX_NOT_CLEARED` for a Stop and untouched by `takeBox`, and no
  prompt of the chat is withdrawn for it. Antigravity loses a queued message's media as a Stop
  takes the words back, so there `images` names the files of the prompts whose words came back
  exactly.

  With images among the words (`at` on the prompt), the placeholders stand in the box where the
  images were put, and the box is the chat's own only when they stand in those places (counted in
  characters of the words before them, white space aside, so Codex's extra space is no
  difference), as many as the prompts carried, over exactly the prompts' words; a placeholder
  elsewhere, one more or fewer, or other words is not. Then `returned` is the prompts' own text
  (as sent: queued prompts joined by a line break), not the box's, and `at` says where each of
  `images` stood in it (absent when they all led, and for a box that is not the chat's own, whose
  `returned` is the box's words with the placeholders left out and no `images`). For Antigravity,
  the `[Image #k]` the runner typed is the same text in the same places; if it is not there,
  its words alone decide, and `at` is the one sent.

  A text whose trimmed form starts with `!` is a shell command (`shellCommand`, the rest
  after the `!`, trimmed), which Claude Code, Codex and Antigravity run in their shell mode
  (Claude Code then makes a model call with its output in context; Codex and Antigravity
  none): the transcript holds Claude Code's `<bash-input>` items, Codex's
  `<user_shell_command>` items, and nothing for Antigravity. The runner types the `!` as a
  key (Antigravity sends a pasted `!cmd` whole to the model as a prompt; only the key enters
  its shell mode), waits for the box to read in its shell mode and empty, on two reads
  running (the box's marker turns to `!`, and the harness's footer agrees: "! for shell
  mode", "Shell mode", "activated bash mode"), then checks again that no request waits, and
  pastes the command as above, its line breaks as returns (multi-line commands run in all
  three while shown in full), and presses Enter once the box, in its shell mode, holds
  exactly the command. A command the TUI collapses to a placeholder is taken as any
  collapsed text is only where its shell mode runs what the placeholder stands for
  (`BoxProfile.shell.expands`: Claude Code and Codex ran 1,500-character and 16-line
  commands so); Antigravity runs the placeholder's own text (`[Pasted text #1 +16 lines]:
  command not found`, from somewhere between 900 and 1,500 characters, or 8 and 16 lines),
  so there no Enter is pressed (`PROMPT_FAILED`, the command left unsent in its box). Given
  while the agent works: Claude Code and Antigravity queue the command and run it after the
  turn; Codex runs it at once, no model call. Where the `!` never switched the box in time
  (`PROMPT_FAILED`), or a request came before the command's paste (`CONFLICT`), a Backspace
  takes the `!` back out where the box reads in its shell mode and empty, which leaves the
  mode in all three, idle or mid-turn.

  Everything that puts keys in one terminal's agent box takes its turn in that terminal's
  input queue (`InputQueue` in `@novadeck/tui-input`), one entry at a time, in the order it came:
  prompts, answers (an answer and the words that follow it are one entry), interrupts and
  the messaging doorbell's rings. So a prompt given while an answer to a request goes
  there waits for it and the words that follow it, and a ring never comes between them;
  terminals' queues don't wait for each other. The agent and the pending request are
  looked at in the prompt's turn, not when it is called: only the text's shape
  (`PROMPT_REFUSED`) is refused at once, so a prompt given during an answer is not refused
  for the request that answer is for. The typing itself is `Prompts` and `Interrupts` of
  `@novadeck/tui-input`; the runner's `terminals/prompting.ts` gives them `promptRefusal` as the
  rule for the text and turns what they refuse into the errors named here. A prompt that meets a doorbell ring
  whose prompt is yet to confirm it waits for it, up to 10 s (`CONFLICT` after). Both keys go through the bookkeeping the
  person's own do (`Terminals.keyed`): what messaging and the doorbell see of the box and
  its Enter, the person's prompt attributed from the harness's transcript. A prompt given while the agent works behaves as typing it
  would: Claude Code and Antigravity queue it (their box shows "Press up to edit queued
  messages") and run it as its own turn once the turn ends; Codex shows it as "Messages to
  be submitted after next tool call", submitting it into the running turn then, or at its
  end when no tool follows, or, for one right behind the prompt starting the turn, under
  "Queued follow-up inputs", waiting for the turn to end. Each shows up as a separate user item in the transcript. The
  window's resizes are held until a second after the Enter; the next entry of the queue takes
  them over and keeps that deadline, so one that is refused at once lets none go earlier. The
  client's `agents.prompt(terminalId, text, { automatic?, ref? })` is that call.

  It resolves with `{ ref, tracked, returned }`: the ref of the prompt's receipt (the `ref`
  given, 16 letters, digits, `_` or `-`, which a client picks so its own copy of the prompt
  has the same key from the start; one the terminal's receipts already hold is a `CONFLICT`
  writing nothing; the runner's own without one), whether a receipt follows it, and the words
  it took out of the agent's box to go, for the client's draft, null for none.

  **A box that isn't empty** (`libraries/tui-input/src/box/leftover.ts`,
  `Prompts.room`) never sends the person to the terminal where the screen shows it needn't,
  for a call with `along`: the chat's own send while it shows, whose person can see the box.
  Without `along`
  a box that isn't empty is a `CONFLICT` writing nothing (`draft`, or `shell`): an Inbox line,
  fixed or typed, and the words that follow an answer, are sent where the box can't be seen.
  What the box holds is read through the adapter, and each step goes once and is read back;
  a step that doesn't confirm ends in the next one down, or a refusal with a reason, never
  the same keys again. Each fallback and refusal logs `chat.box` as a warning, with the
  harness and its version and no words, so a harness that changed shows up there. What the
  box holds is also in `agents.detail`'s `box`, so a client can show it before anything goes
  with it (`agentBox`): its `text`, `mode`, `tail` where the box may hold more than it shows, as tall as it gets or saying so, so that
  may be only the end of it, and `known`. It is null for an empty box, no box, an empty shell
  mode, or a line a ring left (below), read as the screen changes while a client reads the
  detail, throttled, and never for one nobody reads.
  - **Text goes along.** The cursor goes after the text first, as a paste lands at the
    cursor: Down to the box's last row, exactly so far, as Down past it recalls history, then
    End. Where it can't be seen there, or the box may be showing a tail it scrolled in, the call
    is a `CONFLICT` (`draft`) with nothing pasted. A cursor far past the text's end is none in
    the box at all (a menu that reads as one parks it there). In a box that may show a tail, a
    cursor on the end of the last row shown can't be told from the text's end, so a person who
    scrolled up inside so tall a draft gets the message at the cursor, both still sent. The paste leads with a blank line, which
    keeps the prompt's lines its own, so its receipt settles against the record's merged item,
    and closes a picker the text holds open, whose Enter would pick from it (Codex and
    Antigravity did). Where a paste is keys (`pastesAsKeys`, Codex on Windows, which reads the
    console's), a line break is an Enter unless it comes in what the program takes for a burst of
    typing: one leading the paste submitted the box and left the prompt behind. So a space sets
    the prompt apart there, the record told it shares a line, and a prompt of several lines
    with a first line under 16 characters is a `CONFLICT` (`draft`), written nowhere. Enter goes once the box holds the text and then the prompt, or the
    prompt's placeholder, or in a box as tall as it gets the prompt's tail, or in a box that
    says it is cut (Antigravity's `cut`) the end of what it held and then the prompt.
  - **What is Novadeck's goes back.** Where all the box holds is prompts whose receipts are
    `in-box` (`known`), unless it is a `tail`, it is erased first and handed back as `returned`, its receipts
    `withdrawn`. The keys are the adapter's `erase`: Ctrl-U from the last row up, Backspace
    between rows, which unlike Escape or Ctrl-C stops no running turn, on every harness.
    Where the box doesn't read empty after them it goes along as text; where what's left
    is no longer what the box held, it is a `CONFLICT` (`draft`) that carries what they took in
    its data as `returned`, as any failure after words came out does, `PROMPT_FAILED` too, for the
    client's draft. A Stop that couldn't take queued words out (`BOX_NOT_CLEARED`) marks their
    receipts `in-box` at once.
  - **Shell mode is left.** A box in its shell mode would run any text as a command. Empty, a
    Backspace leaves it; holding a command, the same keys as erasing and a Backspace, and the
    command goes back as `returned`, with its `!`. One that shows only as a placeholder or a
    tail can't go back, so it stays, and the call is a `CONFLICT` (`shell`).
  - **What stays refused**, writing nothing, until the person clears it (`agents.clearBox`, under
    "One input"): a box leading with `/` or `!`, which its program
    would run with the prompt as arguments (`command`); no box, or something over it (`no-box`);
    a shell command over text that isn't Novadeck's, which can't go along (`draft`); and a
    line a ring left, which is the doorbell's to finish (`ringing`, to try again, as the chat does
    by itself: its queue holds a message while a ring is under way and after this refusal, for up
    to a minute, and only then says so). A first line
    that a tail or a cut box doesn't show can't be read, so such a box goes along as text.

  **One input.** While a terminal shows as chat, its terminal inert beneath it, the person
  writes in one place: `agents.takeBox` hands what the agent's box holds to the client's draft,
  and `agents.putBox` hands a draft back as the terminal shows again (`Handovers`, in
  `libraries/tui-input`). Each takes its turn in the terminal's input queue, so neither races
  a ring or a prompt, and neither presses Enter.
  - `agents.takeBox({ terminalId })` resolves with `{ returned, images?, at? }`, the words as typed: rows
    the box wrapped joined again (a row the next one's first word wouldn't have fit on, and
    one filled by a single word mid-word), and a shell mode's command with its `!`. It takes only
    what reads whole: not a box that may show a tail, nor one holding a paste's placeholder or
    an image (`BoxProfile.stands`), and only once the box read the same twice, 300 ms apart,
    and any text of a prompt just sent had the time to clear. With the cursor after the
    text, the adapter's `erase` (or `shell.leave`) goes once, and must read empty; otherwise
    `returned` is null and the box stays as it is, or as the keys left it, showing in `box`,
    which send-along then takes care of. A box holding a command of the program's (a leading
    `/`) stays too: the chat could neither send that nor put it back. The client doesn't take
    a shell command beside a message in its draft, or a message beside a command. Any of it
    shows in `box`, and the client shows it, as what the next message goes out with. Keys that took some of it, or took late, still give what
    they took, which is in the box no longer, what's left there being taken after it. A ring's line is never taken, with words beside it or
    not, and an empty shell mode is left as it is. A prompt Novadeck knows comes back as given.
  - `agents.putBox({ terminalId, text })` resolves with `{ placed }`. It pastes the draft with
    no Enter, a leading `!` typed as a key first, so it lands in the box's shell mode on every
    harness (pasted, Antigravity takes it as text). `placed` is false, with nothing typed, where
    the box isn't empty, or the text has a shape `promptRefusal` refuses: a leading `/`, or a
    trailing `@name` or `$name`, whose picker would open there and take the next Enter, or a
    command long enough for a placeholder where the harness's shell mode would run that as
    text (Antigravity), or text whose first line break would be an Enter (above). It is false too where the words never showed, a `!` that was typed taken
    back out. The client keeps its draft unless it is true.

  - `agents.clearBox({ terminalId, seen })` resolves with `{ cleared }`. It is the person's own
    call, from a button on the box's note, for what the two above leave: a command, a placeholder,
    a tail, a shell mode's command. It empties the box of any of it, leaves the shell mode, and
    the words are gone for good. `seen` is the `text` of `box` they were shown: a box that reads
    otherwise is left, with nothing written. The adapter's `erase` (or `shell.leave`) goes once,
    with the cursor after the text, and the box is read once. On a tail the keys go for 256 rows
    in that one write, as what it hides can't be counted, and a longer text shows a tail again,
    for another click. `cleared` is false where it didn't read empty, or there was no box, and
    the box stays as it was or as the keys left it, as it does for a tail with the cursor moved
    up, whose end can't be told, or a box longer than `box.text` can show. Of a tail only what
    shows can be compared, with any row saying how much it hides, so one stays while a prompt
    waits on the record or is back in the box, as a Stop can put prompts back over it. Prompts
    whose words went, all of them or as far as the keys got, are withdrawn. A
    doorbell line beside the person's text goes with it, seen in the note, and the doorbell rings
    again once the box is empty.

  All of them hold the person's keys for as long as they take: 0.3 s, as long as what a prompt just sent
  may still show (3 s), and up to 2 s for each of two keys that don't confirm, within a safety
  cap of 16 s. A take waits up to 10 s for a ring under way first, outside the queue. There is
  no per-client guard: a second client on one runner, as two `dev:web` tabs, could take what the
  person types in the other's terminal view. The desktop app has one window, and a terminal
  shows in one place.

  Every refusal and every step logs `chat.box`, a warning for what it left undone, with the reason, the harness
  and its version, never the words.

  **Prompt receipts.** The runner follows each prompt until the agent's own record holds it,
  so the chat can show it until then and say when it never came, the same in every window
  and after a reload (`terminals/receipts.ts`). It reads the root's transcript from its
  start with the harness's own decoder, the one `agents.transcript` serves, so a prompt a
  decoder drops is missing here as it is in the chat. `tracked` is false for a shell command,
  on every harness (Codex records one only once it has run, however long that takes, with
  no turn to say it runs; Antigravity keeps no record of one), and where no agent shows in
  the terminal. A prompt given an agent at its own prompt before its first session binds,
  as Codex's and Antigravity's first prompt is (their session binds at that prompt's hook),
  is followed too: once the session binds, its record is read for it, an item recorded in
  the second the prompt was given or later being new to it (harnesses record whole seconds
  at the coarsest); a session that never binds makes it missing at the Enter plus the wait
  below. A receipt (`promptReceipt`, up to 8 per session in `agents.detail`, the oldest
  settled or withdrawn going first) is:
  - `pending` from the Enter (`sentAt`) until a user item the transcript gained after the
    prompt was given holds its words: both sides with line breaks as line feeds, doorbell
    and Inbox reply lines taken out; its lines
    a run of the item's lines, white space at each line's ends aside. One item settles
    several prompts, in the order they were given, as Antigravity joins prompts queued
    behind a turn into one input; a prompt not found doesn't hold back one after it;
  - `settled`, with `item`, that item's index in `agents.transcript` (counting the
    interruptions the runner joins to Antigravity's), and its `text` null;
  - `unrecorded` once the agent has been idle for the doorbell's confirmation wait
    (`confirmMs`: 5 s, plus the hook shell's slack on Windows) since the later of the Enter
    and its latest turn's end, and the transcript was read to its end after that, with
    the words not there. A turn that runs puts it off, so a prompt the harness takes into
    the running turn (Codex steers it, Claude Code takes it beside a tool's result) or runs
    as the next turn (Claude Code's and Antigravity's queue) has that turn to show. The
    runner logs `chat.unrecorded` once for it, with the harness and its version, never the
    words;
  - `in-box` instead, where the agent's box holds the words when that is decided, as an
    Escape in the terminal puts queued words back: not logged, as no decoder missed it;
  - `withdrawn` once an `agents.interrupt` handed the words back (`returned`), a pending
    receipt's or one back in the box.
    A transcript that holds the words within 10 minutes of a receipt turning `unrecorded` or
    `in-box` still settles it; past that it is read for it no more. A new session starts the
    receipts over; they are kept in memory only. `prompts` is optional in the schema, as a
    runner from before receipts sends none; a client reads its absence as none.

- A request's `dialog` in `agents.detail` is what its harness's adapter (`harnesses/<harness>/src/dialogs.ts`,
  the only code that knows how a harness draws its dialogs) read from the terminal's
  screen, so it can be answered (`agents.answer`): `choices` (a permission's or a plan's
  options, each with an id, its label and whether it takes the person's words: typed
  into the dialog's field, `field`, or sent as the agent's next prompt once chosen,
  `prompt`), `questions` (each with its options, whether several may be picked and
  whether it takes the person's words), or `raw`, the screen's text for the person to read
  and answer in the terminal, with a `reason`: `unrecognized` (the screen has settled and
  the adapter reads none of the requests waiting as its dialog, as after an update changed
  the TUI), `unsupported` (the request's harness has no adapter) or `failed` (an answer
  was pressed and the dialog didn't go as expected). It is null until the dialog shows.
  Each request also has `answered`: true once `agents.answer` succeeded for it, until the request
  leaves pending (its hooks or records settled it); false otherwise, also where the runner leaves it
  open for the same dialog showing again at once. An answer to an answered request is a `CONFLICT`.
  The runner looks at the screen again as it changes while a request waits, at most every
  100 ms, and sends a snapshot only when a dialog changed. A request whose dialog is
  not the one on screen (another's, as with parallel calls) stays null until it is. The
  raw text is the screen's rows without trailing blanks, from the bottom up while they fit
  in 4 KiB, a run of blank rows made one. A request the screen alone tells (Codex's
  "Implement this plan?" and an MCP server's form, and Antigravity's plan for review, which
  fire no hook) is a request like any other: the adapter's `screenRequest` raises it while
  its screen shows, and it goes once the screen has been still for 500 ms without it, or it
  was answered; the root's turns ending or starting under it leave it be. While a view of
  the harness's own holds a dialog out of sight (the adapter's `reveal` says so, as for
  Codex's `/diff` pager), one the screen no longer shows is hidden, not gone: it keeps its
  ref, and the same request shows again as the view closes.
- A `choices` or `questions` dialog carries an `id`, a fingerprint (a hash) of what the adapter
  read, and a `choices` dialog a `detail`: what the dialog shows of what it asks about (the
  command, the tool's arguments, the permission, the file), as the terminal draws it. An
  answer names the dialog it answers by that `id` (`dialog`), so the keys it takes are the
  ones the person saw.
- `agents.answer({ terminalId, request, answer })` answers a request through its dialog
  as the person would with its keys. `request` is its ref from `agents.detail`; `answer`
  names the dialog it answers by its `id` (`dialog`) and is one of:
  - `{ type: "choice", dialog, option, text? }`: an option of `choices` by its id, with
    words for an option that takes them;
  - `{ type: "questions", dialog, answers: [{ question, options, text? }] }`: per question,
    by ids, the options picked and/or the person's own words;
  - `{ type: "chat", dialog, text? }`: a `questions` dialog whose `chat` is not null set
    aside to talk it over, its words sent as the agent's next prompt (`prompt`) or typed
    into the dialog's field (`field`, where they are needed);
  - `{ type: "form", dialog, action: "accept", values }` (a value per field id, at most 16)
    or `{ type: "form", dialog, action: "decline" }` for an MCP server's form.

  It guarantees that nothing is pressed unless the dialog on screen, read once more right
  before the first key, is the one the answer names; that what the person typed meanwhile
  is dropped, never replayed after; that the runner never presses again for a request
  whose answer failed (its dialog turns `raw`, `failed`); and that the answer, with any
  words that follow it as the agent's next prompt (a `prompt` option's or a `chat`'s), takes
  one turn in the terminal's input queue, so nothing else is typed between them (see
  `agents.prompt`). Where the option chosen sends words as the agent's next prompt, they are
  given once the dialog took its key. Its keys go through the bookkeeping the person's own
  do, but messaging takes them as Novadeck's: they leave no draft in the agent's box, so
  the next message rings once the turn ends (dev-docs/agent-messaging.md, "What counts").
  Errors:
  - `NOT_FOUND`: the agent has no such request.
  - `DIALOG_CHANGED`: the screen no longer reads with the answer's `dialog`; nothing is
    pressed or locked, and the next `agents.detail` has the new read.
  - `CONFLICT`: nothing pressed. The dialog isn't on screen, isn't recognised as the
    request's, or reads for another request too; the dialog can't take that answer; words
    hold control characters (other than tab and line breaks, CRLF and CR among them); the
    request was answered or turned raw already; the harness has no adapter; the waits
    outlast what the keys can be held for; or a doorbell ring awaiting confirmation
    outlasts 10 s (`ringing`, its only `reason`: see the errors below). A dialog that isn't
    on screen, or isn't recognised as the request's, turns the request's dialog `raw`,
    `unrecognized`, if one had shown; one dialog reading for more than one request makes
    each of them show `raw`, answerable through none. A failure before any key was pressed
    (the screen never showed what the first move needs, the request no longer waiting) is
    a `CONFLICT` too, and locks the request `raw`, `unrecognized` as well. After any lock
    the runner never presses for the request again. An answer to a request that shows
    `raw` without a lock (the screen reads as nothing now) is a `CONFLICT` that locks
    nothing.
  - `PROMPT_REFUSED`: words that follow as a prompt are ones `agents.prompt` refuses,
    judged before any key.
  - `ANSWER_FAILED`: keys were pressed and the dialog didn't go as expected, or the screen
    never showed what the next move needs; the request's dialog turns `raw`, `failed`.
  - `WORDS_NOT_SENT`: the dialog was answered, but the words that follow it did not reach
    the agent (they may sit in its input box as a draft).

  How the runner reads the dialog, presses its keys and confirms it went is in
  [Harness adapters, Answer driver](harness-adapters.md#answer-driver). The client's
  `agents.answer(terminalId, request, answer)` is that call.

- `agents.saveDialog({ terminalId, request })` is the person's "Save for debugging" on a card
  whose dialog shows `raw` (one the adapter could not read): it writes that request's dialog to
  one JSON file, owner-only, and resolves with `{ path }`, the file's absolute path on the
  runner's machine. The file holds the harness and its version, the screen as it is now
  (`columns`, `rows` and a `screenRecord`, the format of the probe fixtures), the request's
  `kind`, `tool`, `input` and `cwd`, the `reason` it is raw (`unrecognized`, `unsupported` or
  `failed`), the adapter's `refusals` for that screen (see [Harness adapters](harness-adapters.md#why-a-read-refuses))
  and when it was saved, under `format: "novadeck.dialog.v1"`. Its `scenario` has the shape of one
  scenario of a probe fixture (`events` with the PermissionRequest or Elicitation payload,
  `screens` by `<columns>x<rows>`), so a developer can paste it under a name into
  `harnesses/<harness>/src/fixtures/*.probe.json`, or replay `request` and the screen through
  the harness's `dialogs.read` (`readRecord` in `@novadeck/harness-core/testing/dialog-record`).
  It writes only on this call: it holds the screen's text and the tool's input, which the logs
  never do (SECURITY.md). Where: a `dialogs` folder beside the logs in the desktop app (its
  `--novadeck-log` folder), beside the database in a standalone runner (`dev:web`, the
  `NOVADECK_DATABASE` folder), a fresh temporary folder where the runner has neither; the
  newest 50 files stay. Errors: `NOT_FOUND`, the terminal has no such request; `CONFLICT`, its
  dialog is not raw, or the terminal is gone. The client's
  `agents.saveDialog(terminalId, request)` is that call.

- `agents.takeBack({ terminalId, permit })` (since revision 10) is the person's Take back on a
  permit of the shipping gate that stands for the terminal's agent: `permit` is an id from
  `agents.detail`'s `permits`, whose entries say what it covers (`title`), the person's own
  matched words (`quote`, null where they allowed it on the gate's card), when it was given and
  until when it stands (`givenAt`, `until`) and when it was first used (`usedAt`). It ends at
  once with every target it covered, the agent is told in a Novadeck notice, and the call
  resolves with `{ ended }`, false where none stood by that id. `permits` is absent while the
  gate is off and where none stand. Errors: `NOT_FOUND`, the terminal isn't open. A UI asks
  `runner.supports("agents.takeBack")` first.

- `agents.interrupt({ terminalId, setAside? })` presses Escape in the terminal's agent, which stops
  its turn in every harness, after up to 5 s where Claude Code's queued messages are still
  in their prompt hooks (the turn ends without a normal Stop: its activity is
  `unknown` until the next prompt, see `agent-messaging.md`, and the agent's `lastTurn`
  reads `interrupted`; `lastTurn` also tells a failed turn's `error` as its harness said it,
  the usage-limit window the turn ran into as `limit` (`minutes`, `resetsAt`; kept for that
  end only when its harness said the turn failed on a limit; its records within a minute of
  the end only tell when it resets, the window used up that resets last, else the most used), and the absolute paths its write and edit tools wrote as
  `files`, at most 16, first written first, each once, root and subagents, those told after
  the turn's Stop included). The harness has the last word: one that had the model's reply
  before it took the key finishes the turn all the same, and the turn's `lastTurn` then
  reads `completed` with that reply, as for any finished turn, once the harness has said
  so (at once for Antigravity's Stop or a record of the finish, else about 1.5 s after the
  key at most; see `agent-messaging.md`). `CONFLICT` (`no-agent`)
  without an agent bound or showing its own prompt, or (`pending`) with one that waits on
  the person's answer to a request. It presses the key only while the agent's activity
  is `working`; otherwise it resolves having sent nothing, as the turn is already over (a
  Stop clicked as the turn ends, or a second one), since Escape at an idle prompt does
  nothing the chat wants and two of them open Claude Code's rewind picker. It takes its
  turn in the terminal's input queue, so its Escape never cuts into a prompt's paste, an
  answer's keys or a ring's test paste; those of one terminal are each given a second
  after the one before to show its turn ended before the next looks at the activity, so a
  double Stop sends one Escape. It goes through the person's key bookkeeping too:
  the turn ends as an Escape of theirs ends it. The harness takes the key a moment later.
  Claude Code puts a prompt interrupted before any reply back in its box as a draft (Codex
  and Antigravity leave it echoed above their box, which stays empty; probed); the runner
  leaves the box as it was before the turn's prompt. Where the box read empty before the
  Escape, it looks up to 2 s at the box through the harness's adapter, and when the box
  holds exactly the turn's prompt as its hooks told it (Claude Code puts a long one back
  as its text, never as a placeholder; probed), or, in Claude Code's, a box as tall as its
  screen lets it be (the harness's `viewport`; none is taken for full on a screen too small
  to know it) whose text ends with the turn's prompt, as only the tail of a prompt taller
  than that shows, steady on two reads, it writes the adapter's clear keys, a double Escape for
  Claude Code (never pressed over an empty box, where it opens Claude Code's rewind
  picker, nor over text the person had typed or merged in, which is left). A harness
  without clear keys has nothing pressed.

  Messages the person queued behind the turn (a prompt given mid-turn) are not lost. It
  looks at the screen before the Escape for the harness's own sign of queued messages
  (`BoxProfile.queued`), and what comes of the Escape then is each harness's, probed
  (`harness-coverage.md`): Antigravity stops the turn and puts the queued messages back in
  its box, one to a line; Claude Code stops the turn and sends the queued messages as the
  next turn, which the runner stops with a second Escape, and Claude Code then puts them
  back in its box; Codex sends them as a steer, which a second Escape stops, and its box
  stays empty (what an Escape does to its "Queued follow-up inputs" is unprobed). Whatever the box then holds, steady, which was empty before the Escape, is
  the queued words: the runner writes the adapter's clear keys (Ctrl-U and Backspace per
  line for Antigravity, a double Escape for Claude Code), looks that the box reads empty,
  and gives the words as `returned`. The call resolves with `{ returned: string | null }`
  (`InterruptResult`): the words with line breaks as line feeds, for the chat to put back
  in the person's draft; `null` when there were none, and always for Codex. It fails
  closed: where the box holds text that can't be cleared and seen empty, that is only a
  placeholder standing for the words (clearing it would lose them), may hold more than it
  shows (messages queued in a box as tall as its viewport, or one that says it is cut), or
  can't be read, after the Escape stopped the turn, it rejects with `BOX_NOT_CLEARED` and
  leaves the box as it is, for the next prompt to see to where it can ("A box that isn't empty"), and otherwise for the terminal.
  `returned` leaves out Novadeck's own doorbell and reply lines. The call takes up to about half a
  second longer where nothing comes back, and a few seconds more with queued messages. The
  client's `agents.interrupt(terminalId)` is that call, and resolves with the result.

  `setAside`, only the person's own Stop in a chat, names the questions the person saw, as
  `agents.prompt`'s does, and stops over them instead of refusing them `pending`, in the
  Stop's own turn of the input queue:
  Escape is pressed in the question's dialog, once where it ends the turn (Claude Code,
  Codex), else once per question until the request is gone (Antigravity, whose Escape skips
  one question a press, the tool returning "User Skipped" and the turn going on). Where that
  Escape ended the turn, the Stop waits up to 1.5 s for the activity to say so (its hooks did
  within 0.1 s) and then presses nothing more, so no second Escape opens Claude Code's rewind
  picker; where the turn goes on, the Stop ends it as above. It resolves with nothing
  `returned`. The refusals are `agents.prompt`'s with `setAside`.

- `history.*` lists the terminals closed in the last 7 days, per project, which
  `terminals.create({ closed })` restores. A row has the id its terminal had, its project,
  title, summary, handle (null if none), `agent` (the program's icon; null for a plain
  terminal, whose last `program` stands in), `nova` (`true` when that agent is Nova; absent otherwise), `cwd`, `closedAt`, `closedBy` (the handle of
  the agent that closed it; null when the person did, or an agent closed its own terminal) and its `availability`: `ready`,
  `restoring`, `gone` (`conversation` or `folder`), `disconnected` (the agent) or `open` (the
  handle of the terminal the conversation is bound in). The runner keeps rows in
  `closed_terminals`; a plain terminal's saved output is the one heavy column, which neither
  call carries. A row is kept 7 days from `closedAt`: the runner deletes older ones as it
  starts and every hour after, through the store's `forget` (so `secure_delete` and the scrub
  apply), and watchers receive `removed`. A plain terminal's row reads `restoring` until its
  saved output is written. One conversation has one row: closing a terminal replaces an
  older row of the same agent session.
  - `history.list({ projectId })` answers the project's rows, newest first; a project with
    none, or one the runner doesn't have, answers none.
  - `history.watch()` streams every row across projects, `synced`, then `changed` (a close, or a
    change of availability) and `removed` (a restored or pruned row). The client's
    `history.watch()` yields `reset` before each fresh sequence, as `terminals.watch()` does.
  - `terminals.create({ id, sessionId, cols, rows, closed })` restores row `closed` as the
    new terminal `id`, with nothing else to say. An unknown row is `NOT_FOUND`; one that can't
    be restored now is `CONFLICT`.
  - `TerminalSummary` carries `restorable` (closing it can be undone) and `busy` (a program runs
    in its shell besides the prompt); an absent one reads as false.
  - `TerminalSummary.shellCommand` is `{ command, since }` while a command the person ran in
    their agent's own shell mode (`!sleep 15`) runs, and null otherwise: `command` is the box's
    text at the Enter, `since` that Enter in epoch milliseconds. No hook tells of it, so the
    runner finds its process under the terminal's shell; it is no turn, and `activity` is
    unchanged by it. It clears when the process ends, when the system can't tell for about
    five seconds, and when the agent leaves or the terminal exits, restarts or rests. The agents
    listing counts it as working. The field may be absent, which reads as null.

- `companions.*` keeps what agents show and the person attaches beside terminals: items,
  each a pointer to a file, a page or a plan, never a copy of it, held by exactly one
  terminal's bar, one undocked window, or the session's project window. Items and windows
  live in the runner's database, so they survive restarts; an item goes when it is closed,
  with the terminal whose bar holds it, or with its session, and a window goes with its
  item. Nothing caps how many there are. An item has a runner-issued id, its `kind`
  (`image`, `file`, `page`, `changes`, `plan`, `shells`), a name and a one-line `detail`, its `path`
  or `url`, the `lines` it points at, `secret` for a file that may hold secrets, `by`
  (`agent` or `person`), `from` (the terminal and handle it was shown in; null in a
  project window), `version` (counts its shows), `openAsked` (the latest show asked to open
  it), `shownAt`, and for a plan its agent, its actor's role and whether it is a file or
  text. A `shells` item is the runner's own: the background shells of the agent bound in a
  terminal (`activity.shells`), one item per terminal on its bar, `by` `agent`, `path` and
  `url` null, named "Shells", its `detail` counting them ("2 running · 1 failed", "ended").
  It is made as the first shell starts, never asked to open, and its `version` rises when a
  shell starts after that (not when one ends, which only changes its `detail`), so a client
  that hid it shows it again then. It goes when the terminal's agent lists no shells (it
  ended, or another session bound, or the runner restarted) and with the terminal.
  - `companions.list({ sessionId })` answers a session's `items` and `windows`; an unknown
    session is `NOT_FOUND`.
  - `companions.watch()` streams every item and window across sessions, `synced`, then
    each change: `item`, `itemRemoved`, `window`, `windowRemoved`. What comes before
    `synced` is a set, applied whole at `synced`, as `terminals.watch` does. After it,
    each change is the latest state of its item or window, coalesced in place for a slow
    reader, in the order they first changed since the reader caught up. So a reference (an
    item's holder window, a window's item, an item's terminal) may name one not yet
    reported, or one whose removal follows; they agree once the stream is idle. A client
    keeps both sides and resolves them as the rest arrives, never dropping one for it.
    The client's `companions.watch()` yields `reset` before each fresh sequence, as
    `terminals.watch()` does.
  - `companions.content({ itemId, reveal? })`, `reveal` being a path, streams what an item points at, read from
    disk now and again each time it changes, until the item is deleted; an unknown item
    is `NOT_FOUND`. It is `ready`, with a `stamp` that changes with it, or `unavailable`
    with a reason and the file's size where known: `missing`, `unreadable`, `not-a-file`,
    `too-large` (PNG over 128 MiB, JPEG XR over 32 MiB, other images over 8 MiB, a video over 512 MiB, a PDF over 128 MiB, a 3D model over 256 MiB), `binary` (a NUL byte in its first 8 KiB), `secret`
    (a file that may hold secrets, unless `reveal` is the path the item points at: the
    person's yes is to a file, so an item re-pointed to another reads `secret` again and, pointed
    back, revealed again), or `gone` (a plan no longer there).
    JPEG XR and PNGs over 8 MiB use `image-parts` with `mime` and `size`, read through
    `companions.part` against the content stamp. Other images use an inline data URL.
    A page gives its address, which the desktop app loads live, with
    `shown`, its item's version, which each show raises and which loads it afresh, and the
    `scroll` that show gave, a CSS selector to bring into view once it has loaded. A video is
    its `mime` and `size`, with `shown` and the `at` its latest show gave; a PDF its `size`.
    A 3D model (`model`: a `.glb`, `.gltf`, `.stl`, `.obj`, `.ply` or `.3mf` file; an `.obj` with
    a NUL byte in its first 8 KiB is a compiled object file, and a file as before) is its
    `format`, its `size` and the files beside it that it names: `files`, each `name` as the model
    writes it, with its `size` and `stamp`, and `refused`, each `name` with why it isn't read:
    `external` (a scheme, a drive or a leading `/` or `\`), `outside` (a path out of the
    model's folder, by `..` or a symlink), `missing`, `not-a-file`, `secret`, `too-large` or
    `unreadable`. A glTF names its `buffers` and `images` (their `uri`s, percent-decoded to
    read), a GLB the same from its JSON chunk only, an OBJ its `mtllib` files and, from each,
    the textures three.js's MTLLoader would ask for (named from the library's folder as
    `folder/name`); an STL, PLY or 3MF names none. A `data:` name is embedded and not listed.
    Names are paths from the model's real folder, subfolders included, listed once each, at
    most 64 (`modelLimits.files`), and together with the model at most 256 MiB
    (`modelLimits.bytes`), the first to pass it `too-large`. A file beside a model is never
    revealed: one that may hold secrets is `secret` whatever `reveal` says.
    None of them carries its bytes, which `companions.part({ itemId, stamp, offset, reveal?, file? })`
    reads, 2 MiB (`partBytes`) as base64 from `offset`, while the file is as the content's
    `stamp` names it (else `changed`, or `unavailable` with `missing`, `unreadable`,
    `not-a-file`, `too-large` or `secret` as above); an item of another kind is `NOT_FOUND`.
    With `file`, a model's, it reads that file beside the model, by its name in the content's
    `files`, as its own `stamp` names it; an item that is no model, or a `file` its content
    doesn't list for the model as it is now, is `NOT_FOUND`.
    A folder
    is the listing of the folder `within` names (`companions.content({ itemId, within? })`: a
    path from the item's top, "" for the top; one that leaves the top, through a link too, is
    `unavailable` as `missing`, and one that may hold secrets as `secret`; a top that is gone is
    `gone`): `path`, `within`, `entries`, `total` and `truncated`, the first 2000 entries by name,
    each with its `name`, `kind` (`folder`, `image`, `video`, `audio`, `pdf`, `model`, `text`, `other`;
    an `.obj` that is a compiled object file, as show tells it, is `other`),
    `size`, `modifiedAt`, `children` (what a folder holds), `secret`, `link` (a link out of the
    top: never entered or read) and `stamp`. It is read again, a few changes together, as the
    folder changes. `companions.part` takes a `path` for such an item, a file of the folder from its
    top, read as its kind is (PNG and JPEG XR up to 32 MiB, other images up to 2 MiB, a 3D model whole, as its grid draws a still
    of it alone) against the stamp its entry gave. A
    text
    file is the lines around those pointed at, read to the last of them and up to 4 MiB
    more to count the rest: `total` once it reached the file's end, else `truncated`;
    lines past the end are pulled back to it and marked `clamped`. A plan is its text, cut
    short past 256 KiB (`truncated`), with `writable` (a plan in a file that is not cut
    short, which `companions.save` can write) and `skill` (Novadeck's plugin is installed
    for its agent). A `changes` item is a checkout measured against its repository's main
    branch (`base` names it, `HEAD` where there is none): `root`, `base`, and `layers`, newest
    first, and `files`, the whole change's own list (git's own listing of the range over every
    layer, so a file added and dropped inside it is not there, a renamed one is one row and the
    counts are the range's: the net against main, at most 300, in `truncated` too), and `read`, the paths of `files` the
    person read (`companions.changeRead`) that have not changed since. A layer is the work not committed yet (`id` `uncommitted`, `time` null: the
    working tree, untracked files included and ignored ones not) or a commit since the merge
    base with main (`id` its hash, its `subject` and `time`), with its `files` (`path`,
    `oldPath` for renames, `status`, `added` and `removed` counts ignoring whitespace,
    `reindented` for lines that only changed it, `binary`, `secret`) and its totals, and no
    diffs; at most 100 layers and 2,000 files in all, 300 to a layer, `truncated` where more
    were left out (or an untracked file past 1 MiB was). A binary file or one that may hold
    secrets (`secret`, judged by the new and the old name) is listed by name; names show
    invisible characters as U+FFFD. It is read with git about
    every 2 seconds while followed (less often after slow reads, keeping the last good
    content through a failed read or two), and `reveal` has no effect on it; a repository that is
    gone is `missing`, and a failing git `unreadable`. A checkout is read through a private
    index: the person's own is never written. Its snapshot is shared with the Worktrees panel
    (`works.watch`): one taken in the last 1.5 seconds serves both. A `shells` item is the
    `agent` and the `shells` its terminal's bound agent lists now, in the order it lists them, each
    with its `id`, `command`, `since`, `exit` and `output`: `ready` with the last 400 lines
    of the file (`lines`, each cut to 4,096 units, a carriage-returned line as a terminal
    leaves it), `firstLine` their number in it, and `total` its lines; `none` where the shell
    has no file (a Codex command run in a terminal of its own); `unreadable` where its file
    is there and cannot be read now (no permission, in use, no plain file); `gone` where its
    file was there and is not (Claude Code's goes with its session). All the shells' lines together
    stay within 1 MiB: the oldest lines of the largest tails go first. It is read every
    half second while followed, from the files' ends, counting a file's lines only from where
    it was last counted (a file that shrank, or whose bytes before that point changed, is
    counted afresh), and its `stamp` changes with
    any shell or file. It is `unavailable` (`missing`) once no agent is bound. The output is
    not redacted: it is not covered by the patterns that keep secrets out of files.
  - `companions.changeFile({ itemId, path, layers })` reads one file of a changes item for
    the layer ids selected: `{ run }`, one run for the range they span (the layers between
    the newest and the oldest selected are taken in; layers no longer there are left out, and a
    file the selection did not change has `run: null`). A run is the `layers` it covers, the `file` as they changed it, its
    `hunks` (context, add and remove lines, diffed from the oldest layer's parent to the
    newest layer, or from `HEAD` to the working tree for the uncommitted one) and the text of
    the file on each side (`before`, `after`; null where it doesn't exist, is binary, may hold
    secrets or passes 512 KiB). Past 4 MiB of diff text the run is `big`: no hunks, no sides.
    A name that is no valid text is `badName`: named, not read. An unknown item, or one that is
    no change, is `NOT_FOUND`. A range that reaches the oldest layer starts at the merge base with
    main; one that takes in a merge without reaching it starts at its oldest layer's parent with
    main's work merged in (in memory), so what main brought in is no part of either. A snapshot's objects
    are written to a folder of the runner's own, never to the person's object store, and a file
    that may hold secrets is never hashed.
  - `companions.changeRange({ itemId, layers })` lists the files the layers selected changed as
    one range, over the same span as `changeFile` (a file added and dropped inside it is not
    there, a renamed one is one row, counts are the range's own, at most 300): `{ files,
    truncated }`. The changes pane asks it for a range of two or more layers. An unknown item, or
    one that is no change, is `NOT_FOUND`.
  - `companions.changeRead({ itemId, path })` marks a file of a changes item read, by the path
    its content lists it under: the item's content names it in `read` until the file changes
    again, across restarts (the runner keeps it beside the Worktrees panel's memory). A file the
    change as a whole did not list when last read is not marked. An unknown item, or one that is
    no change, is `NOT_FOUND`.
  - `companions.save({ itemId, text, basedOn })` writes the person's edit to a plan kept in
    a file, atomically, keeping the file's permissions, unless the file's stamp is no longer
    `basedOn` (a text plan's stamp is a hash of its text; a file plan's is its size,
    modification time and inode): then nothing is written and it answers
    `{ saved: false, current: { stamp, text, truncated, skill } }`; else
    `{ saved: true, stamp }`. What can never be saved is `PLAN_UNWRITABLE`, whose data says
    why: `transcript` (the plan is in an agent's messages), `too-large` (a text or file over
    256 KiB), `gone` (the file is missing or no plain file), `folder` (the runner may not
    write in the plan's folder), `outside` (the file is in neither the project's folder nor
    the agent's own plans folder: `~/.claude/plans` for Claude Code, Antigravity's `brain`
    folder; Codex keeps its plans in its messages) or `not-a-plan`. Any other failure (a full disk, a file held
    open by another program) is an ordinary error that may pass; an unknown item is
    `NOT_FOUND`.
    Saves of one plan are handled one at a time.
  - `companions.attach({ terminalId, path, lines?, title? })` puts a file or a folder the
    person picked on a terminal's bar, by a path absolute, from the terminal's directory, or led
    by `~` for the person's home folder (the folder view's path field types one):
    `TERMINAL_NOT_FOUND`, or `INVALID_FILE` saying why for a missing path, a folder that may
    hold secrets, a pipe or a device. Binary files are accepted. A folder is a `folder` item.
  - `companions.folders({ terminalId, path })` names the folders a path being typed in a folder
    view's path field may be, as `{ path, count, open }[]`: those in the path's parent (all of
    them for a path that ends in a separator) whose names start as its last part does, in any
    case, by name, at most 20. `path` is written as the person typed the parent (a leading `~`, or
    relative to the terminal's directory) and ends in the folder's name, so it completes the
    text; `count` is how many entries the folder holds, up to 1000 (a folder holding more says
    1000, which the client writes `1000+`); `open` says a folder item of the session already shows
    it. Only folders are named (a link to one counts), never a dot folder unless the last part
    starts with a dot, never one that may hold secrets (`folderSecrets`, as `show` refuses
    one) nor anything in one, and a parent that is no folder, can't be read, or may hold secrets
    names none. The parent is read as far as its first 5000 entries. `TERMINAL_NOT_FOUND` for a
    terminal not kept.
  - `companions.wroteTo({ terminalId })` names the folders outside the project that the agents
    of the terminal's session wrote a file in, as `{ path, handle, agent, at }[]`: the latest first,
    once each, at most 8, the terminal's `handle` and its agent's harness id. They are told by each
    harness's file-tool writes (Claude Code's file-writing tool hooks, as Write and Edit; Codex's
    `apply_patch` hook and its rollout's `FileChange`; Antigravity's file-writing tool hook),
    which name absolute paths, as the `file-touched` events the terminal's `work.wrote` keeps (the
    latest 20 folders written in outside the folder the terminal works in, each with when; kept
    with the terminal, so it outlives a restart, and shaped as the rest of `work`, so no schema
    change). A command's output is told by no harness, so a folder only a shell command wrote in
    is not named. Each time is the fact's own (the hook's start, or the rollout line's stamp), so a
    backlog told again after a restart is no newer. Never named: a folder in the session's
    project or in the folder its terminal works in (as written and as they resolve through
    links, also left out when kept), one a harness keeps for itself (each harness's `bookkeeping`: Claude Code's `plans`,
    `projects` with its transcripts and memory, `todos` and the like under its config folder;
    Codex's `sessions`, `memories` and `log`; Antigravity's `brain`), under the home the runner's
    environment names and under the home the writing session's own transcript names, as a second
    account's, each compared as written and through links. The rest of a home (a skill, a
    `CLAUDE.md`, a setting) is work the person asked for and is named. The session's own home is told by its transcript's place (`<home>/projects/<project>/<id>.jsonl` for Claude Code, `<home>/sessions/<y>/<m>/<d>/rollout-*.jsonl` for Codex, `<home>/brain/<conversation>/…` for Antigravity; a path laid out otherwise names none), and its bookkeeping folders are left out as a write is recorded, so a moved home's plans are never stored, one that may hold secrets, one that is gone. `path` leads with `~` for a folder in
    the person's home. `TERMINAL_NOT_FOUND` for a terminal not kept.
  - `companions.repoint({ itemId, path })` points a file's item (an image, video, audio,
    PDF or file, held by a terminal's bar or an undocked window) at another file of the same
    kind, by a path absolute or from the folder of the file it points at now, as the person
    stepping through a folder's files does. It answers the same item (the same `id` and holder)
    with a later `version`, `by` `person`, `openAsked` set and `shownAt` now; the pointer is
    built as `attach` builds it, so a file that may hold secrets opens onto its gate. An item the
    bar held under the new pointer is replaced. `NOT_FOUND` for an unknown item, `CONFLICT` for the
    item of a project window (which `openInProject` points), or `INVALID_FILE` saying why for an item
    that is no file's, a path that is no file, a folder, or a file of another kind. Nothing in it
    depends on an agent or its harness.
  - `companions.openInProject({ sessionId, path, windowId })` opens a file the person
    picked in the session's project window, by a path absolute or from the project's
    folder, and answers the `item` and `window`. A session has one such window (`home` is
    `project`, as against `undocked`): it holds one file, and opening another points the
    same item at it, with a later `version` and the window named by it again. With no
    window yet, one is made under `windowId` with an item whose `from` is null.
    `NOT_FOUND` for an unknown session, `CONFLICT` for a taken `windowId`, or
    `INVALID_FILE` saying why (a folder opens through `attach`, not here). No agent's show lands in it, and closing it deletes it.
  - `companions.move({ itemId, terminalId })` moves an item onto a bar of its session,
    from a bar or a window, which goes with it; an item that bar held under the same
    pointer is replaced. `NOT_FOUND`, `TERMINAL_NOT_FOUND`, or `CONFLICT` for another
    session's terminal. `companions.undock({ itemId, windowId })` moves it into a new
    window the client names (`CONFLICT` for a taken id). A project window's item takes
    neither: `CONFLICT`. `companions.close({ itemId })` deletes it and its window.
    `companions.renameWindow({ windowId, title })` and
    `companions.resetWindowTitle({ windowId })` give a window the person's title or its
    item's name again (`NOT_FOUND` for an unknown window; `CONFLICT` for a project
    window, which its file names).
  - `companions.pageTrouble({ itemId, shown, troubles })` tells the runner what went
    wrong on a page item while it showed its show `shown` (its `version` then), as the
    desktop pane saw it: up to 20 `troubles`, each an `error` (text, source, line), a
    `request` (url, status, what; status 0 for no answer) or a `load` (text). The
    runner tells the agent that showed the page at the person's next prompt, once per show
    (see [Agent messaging](agent-messaging.md), "Nudges"). It answers nothing, and a valid
    call fails with nothing: an unknown item, a file, a person's item, a show other than the
    latest, or a page not served from this machine is let be.
  - `companions.looks()` streams agents' looks at a page item, made with the MCP `look`
    tool, to the client that subscribed last: `{ lookId, itemId, shown, url }`, `shown` being the
    item's latest show (its `version`) and `url` the address that show pointed at. The client answers each with
    `companions.answerLook`: a JPEG data URL (up to `maxLookPicture`, 4 MiB) with the
    page's `url` and `title` now, `taken` (`pane`: as the pane shows it; `fresh`: loaded
    anew at the pane's size), its `size` and the `troubles` seen; or `{ lookId, reason }`.
    The runner waits 20 s; an answer it no longer waits for, or sent from another client
    than the one the look went to, is `NOT_FOUND`. See [Agent
    messaging](agent-messaging.md), "Looking at a page".

  An agent shows things with Novadeck's MCP `show` tool, which puts each on its own
  terminal's bar; showing the same file or page again updates it, with a later version,
  there or wherever the person moved it (a page's content carries it as `shown`, and
  loads afresh for each). `showing` lists what its bar holds.
  Plans come from the agents' own records: Claude Code's are the Markdown files plan mode
  writes in a `plans` folder, and what `ExitPlanMode` presents (the file Claude Code
  names, or the plan's text); Codex's is the plan its Plan Mode proposes, as text;
  Antigravity's is the Markdown artifact it writes asking for review
  (`implementation_plan.md`). Each agent session's latest plan per actor is an item on
  the bar of the terminal it runs in, updated as it changes; a plan presented as text
  points at the transcript or rollout that records it, and is read back from there with
  the harness's own decoders, so it outlives its terminal. Only a plain Markdown file one
  of those names as a plan is ever read. When another agent session binds the terminal,
  the plans its bar mirrored of the earlier one go; moved ones stay.

- `settings.get()` and
  `settings.set({ transcripts?, welcomed?, inboxOrder?, inboxSnoozed?, inboxHistory?, hibernateAfterMinutes?, worktrees?, keepMain?, agentModes?, agentMode?, shippingGate?, nova?, murmur?, computerUse?, shell? })`
  read and change whether transcripts are kept (unless turned off; turning them off forgets
  every saved transcript), whether the person has seen the first-run choice of agents, the
  Inbox entries that ask in the order the person dragged them into, and the entries they snoozed
  (each `<entry id>@<when it began>`, at most 200 of each, and 200 characters), the Inbox's entries
  that ended and the runner can't tell of itself (a dialog answered, a held message released, a
  usage limit over) as the app made them resolved, and those it still had open, each a JSON
  string with its long texts cut, the latest ten resolved and at most fifty open, about 64 KB
  in all, so they come back after a restart (a client that is closed while a row ends finds it
  gone at its next start), and after how
  many idle minutes an agent is stopped to rest as a sleeper (60 by default, at most a week;
  it can't be turned off: a `null` from an older client keeps the wait chosen, and one an older
  runner saved reads as 60; see "Idle agents rest" in agent-messaging.md), and whether agents may
  open git worktrees through Novadeck's tools (on until the person turns it off, in
  Preferences' Agents tab; carried on once for everyone as it left Experimental, since a stable
  launch had saved it off), `agentModes` (always true from revision 31, when agent modes left
  Experimental; a UI before it reads it as its switch, and a runner from 31 ignores a `set` of it), whether the shipping gate is on
  (`shippingGate`, off until the person turns it on in the same tab; see "The shipping gate" in
  agent-messaging.md), whether agents may ask to use the desktop
  (`computerUse`, revision 58, off by default), whether Murmur may be installed (`murmur`, revision 20, off until the person
  turns it on in the same tab; a Murmur already on disk runs either way; see [murmur.md](murmur.md)), and how agents work with each other,
  `"herd"` until the person picks `"solo"` or `"swarm"` (see "Herd, Solo and Swarm" in agent-messaging.md), and the
  shell new terminals start in (`shell`, revision 44, in Preferences' Terminal tab): `"system"`
  (`$SHELL` on Linux and macOS, `%COMSPEC%` on Windows) until the person picks `"bash"`, `"zsh"`,
  `"fish"`, `"pwsh"`, `"powershell"` or `"cmd"`. Only shells the integration starts commands in are
  offered, so agents start and resume in each (`backend/runner/src/shell/choices.ts`); it's this
  computer's own, never carried to another runner. Each new or restored terminal reads it as it
  starts: a terminal restarted in place keeps the program it ran while that's still there, and a
  picked shell that isn't installed starts the system's. `get` also
  reports `transcriptsAvailable`: false once it is known there is no key to seal
  transcripts with, true when there is one and while it is still awaited (it waits about a
  second for it), and `shells` (revision 44): the system shell's name and the shells installed
  where the runner runs (on Linux and macOS bash, zsh, fish and PowerShell 7, found on the login shell's
  `PATH` or in `/etc/shells`; on Windows cmd and Windows PowerShell in System32, and PowerShell 7
  on `PATH`, in Program Files or as the Microsoft Store's alias), looked for each time it's
  asked, and again as a terminal is created, which `watch` yields where they changed. A UI offers the picker only where `get` reports `shell`, and marks a picked shell
  `shells` lacks as not installed. `settings.watch()` (revision 7) yields the settings as `get` reports them,
  then again each time any client changes them, so every device the person uses follows: the
  app shows each switch, the Inbox's order and its snoozes as another device left them, but a
  change of its own still under way stands until the runner answers it.

- `preferences.get()`, `preferences.set({ key, value, writer })` and `preferences.watch()`
  (revision 7; see [Preferences](#preferences)) keep the person's own preferences, which follow
  them from device to device.

- `tour.prepare()` readies a run of Novadeck's tour (`backend/tour/`, which the runner builds), always on
  Nova (the pinned pi `harnesses/nova.ts` downloads, agent `pi`), its lead on GPT-6.1 Terra
  and its teammates on GPT-6 Luna, at medium effort, paid for by Novadeck through its website (revision 21; from 12 to 20 it ran
  opencode, and before 12 the input took the person's own `agent`, which is now optional and
  ignored, so an older UI still works against a newer runner; a UI of this build offers the tour
  only to a runner at 26, and only while Nova is switched on). First of all it waits for Nova to
  be in place (`Nova.ready`: the download Nova's switch started, joined, started or tried again);
  Nova switched off, a runner without shell files, which can't start it, and a download that
  fails are a `CONFLICT` ("Novadeck couldn't get Nova, so the tour can't start." and the
  refusal's or the download's own words). The tour's project is a browser game that already plays, which
  the person's team reshapes and the person can keep: plain JavaScript modules with no build step
  (`index.html`, `src/main.js` starting the kit in `kit/` with the game's two files,
  `src/rules.js` and `src/arena.js`; `kit/README.md` is what agents read of the kit), a neon
  arena on three.js where the player races named bots. Its files are the seed in
  `backend/tour/assets/seed/` (real files; a `__pycache__/` folder, `*.pyc`, `.DS_Store` and
  `Thumbs.db` in it are skipped), and three.js is written beside them as files under `vendor/`
  (`three.module.js`, `three.core.js` and its license). The seed's `.gitignore` keeps
  `vendor/` out of the sandbox's git, so worktrees don't carry it and agents' searches skip it
  (the project's note tells agents never to read it). The runner reads the files in one place
  (`seedFiles`, `tour/seed.ts`): from the repository (`assets/seed` and three's
  folder in `node_modules`) in development, tests and a standalone runner, and from the folders
  `RunnerOptions.tour` names (`TourAssets`: `seed`, `three`) where given. The packaged
  desktop app ships them as `extraResources` (`tour/seed`, and three's few files in its
  package layout under `tour/three`), the main process names them
  (`tourAssets()` in `apps/desktop/src/main/resources.ts`: the resources folder when packaged,
  the repository otherwise) and passes them to the runner utility process as one JSON argument
  (`--novadeck-tour=`). Files that can't be read are a `CONFLICT` in words for the person
  ("Novadeck's tour project files couldn't be read here ... Reinstall Novadeck"), asked before
  anything is removed.
  The folder is the first of `~/.novadeck/tour`, `tour-2`, `tour-3`, ... up to `tour-99` that is
  missing, empty or holds the `.novadeck-tour` marker (so a run wipes it); one the person kept
  (files and no marker, see `tour.keep`) is passed over, never refused. It is `CONFLICT` only
  where `tour` itself is no folder, or all ninety-nine are taken. "The tour's folder" everywhere
  (`isTours`, `openPolicy`, the worktrees exception, the page's own check) means one of those
  names with its marker in it, checked with one synchronous look, by the path as given or by real
  paths, with Windows' and macOS' case folding.
  The folder is a tiny git repository with one commit on `main` by "Novadeck tour"
  (`tour@novadeck.invalid`, given per command: the person's git config is never touched, nor
  their signing or hooks, nor their global ignore file: the seed is added with
  `core.excludesFile` emptied, so only the seed's own `.gitignore` (which keeps `vendor/` out)
  decides what is committed). The seed's `.gitattributes` (`* text=auto eol=lf`) keeps a
  worktree's files byte for byte the ones committed on Windows too, where git would otherwise
  check text out with CRLF: the seed's dev server shows a worktree's copy of a file where it
  differs from the folder's, so converted line endings would make every worktree's every file
  count as changed. What is committed is the project as the person keeps it:
  `AGENTS.md` is the project's note and `CLAUDE.md` imports it. The tour's own files are laid
  over it after the commit, where git doesn't see them (`laySandbox`): the sandbox note (no role,
  no steps, since every tour agent starts in the same folder and would follow a script it loaded;
  with the run's harness's shell rule) in the working `AGENTS.md`, marked `skip-worktree`, so the
  status stays clean and every worktree made from the commit carries the project's note; and a
  project `.claude/settings.json` (`defaultMode: acceptEdits`, so a Claude Code agent started
  there with no flags takes edits unasked and a plan mode in the person's own settings doesn't
  hold it), uncommitted. The marker and that file are kept out by `.git/info/exclude`. Without git
  it is a `CONFLICT` ("The tour needs git..."), asked before anything is removed. It removes every
  project open at the chosen folder, closing their terminals, so nothing runs there; empties the
  folder and writes the seed and libraries; it also makes the folder agents' worktrees live in (`~/.novadeck/
  worktrees`), before any agent starts, as the harness shims pass it on only where it exists;
  and answers `{ directory, command, brief, model?, removed, page }`.
  `page` is whether the lead will run the game's dev server (`tour/serving.ts`): the first of
  `node`, `python3`, `python` that answers `--version` (5 s at most) as Node or Python 3, looked
  for on the PATH of the person's environment as their terminals have it (the login shell's, what
  `agents.environment()` gives, which a desktop app started from Finder has but its own process
  doesn't), since the server command runs in a terminal of theirs (a
  Windows Store alias stub doesn't count) runs the seed's `dev.mjs` or `dev.py` on a free port
  of 127.0.0.1 (bound to port 0, read, closed); with none, `page` is false and the lead's script
  has no serving steps.
  `command` starts Nova there (`novadeck-nova --model nova/gpt-6.1-terra --thinking
  medium`; pi asks no permission for an edit, so no write flag), with no prompt on it, and nothing
  written to pi's settings. `novadeck-nova` is the word Novadeck stores and compares the command
  by (`novaProgram`; `expectedAgent` reads it as `pi`): as the terminal's shell starts it, the
  runner puts the launcher's path there in the form that shell runs a quoted path (`novaStartupLine`,
  `programWord`: `& '…'` in PowerShell), so the stored line holds no path of the computer's, and a
  person typing the word runs nothing. Its model service is not on the line, and the tour keeps
  no ticket of its own: before anything is removed or started the runner asks Nova's model
  service for a new tour's ticket (`{"kind":"tour"}`), which its Novas then share (`NovaTickets`; a 429 or 503 `error` is a `CONFLICT`
  whose message is the service's sentence, which the consent shows as it is; any other failure
  is a `CONFLICT` saying the service didn't answer), and every Nova's launcher, the tour's lead's
  and teammates' among them, gets that ticket through the fetch above, a restart, a restore or a
  resumed session too. Only the run's lead is kept in `tour-runs.json` beside the database (the
  runner's own, mode 0600, by the folder's name; never in the tour's folder or the workspace's
  schema; a new run takes its folder's record over). What a launcher gets is
  `NOVADECK_NOVA_BASE_URL` (the endpoint) and `NOVADECK_NOVA_KEY` (the ticket), from which Novadeck's
  extension, in Nova alone, registers the `nova` provider and its models, `gpt-6-luna`,
  `gpt-6.1-terra` and `gpt-6.2-sol` (`harnesses/nova/src/model.ts`: OpenAI's Chat Completions,
  OpenRouter's reasoning field, every thinking level from low to max, `max_completion_tokens`,
  their context held under the 272k past which they cost more), and takes both out of pi's
  environment before anything runs, so no command of the agent's (its bash or powershell tool)
  and no pi started from one sees the key. Without them (the service refused or didn't answer)
  the provider points at an address that refuses, so the session fails there rather than going
  on with another model on the person's own keys, as pi does with a session's model it can't
  find. Nothing is written to pi's settings
  or models. pi then calls `POST <endpoint>/chat/completions` with
  `Authorization: Bearer <ticket>`, streaming with its usage, and the effort as
  `reasoning.effort` (probed in `model.ts`, against the live service too). `brief` is always
  `doorbell`: the lead's script reaches it by `tour.brief`.
  The script is composed for each run, and never names the person: it calls them "you", and
  tells every agent never to use their name, even one it knows. The seed already runs a skeleton
  of the game (`gameFrame`: a neon arena on a plane, the player on the keys against bots that play
  like rivals, rounds of about two minutes). It has the lead describe itself and, where `page` is
  true, `open_terminal` the dev server's command (`node dev.mjs <port>`, say, which the person
  approves in the app's usual dialog) and `show` the page once it started. Then it opens two
  builders with `open_agent` on Nova (agent `pi`), GPT-6 Luna at medium effort, as above (`parts`:
  Rules on `rules` with `src/rules.js`, Arena on `arena` with `src/arena.js`), each told in one line
  to read its task in `.tour/builder.md` (`mateTask`, laid in the folder out of git, gone once the
  person keeps it) with its `[[role]]`, `[[branch]]`, `[[part]]`, `[[lens]]`, `[[other]]` and
  `[[lead]]`. The builders each pitch two games in that frame to the other, judge the other's
  ("what do I fight over, who stops me, what do I decide every few seconds, why play another
  round"), settle three, and Rules sends them to the lead as "Pitches:", which the lead `ask`s the
  person as one options question, own words allowed (dismissed, it takes the first). With the
  answer it writes `PLAN.md` (the game, controls, how a round is won or lost, each builder's file
  and the functions between them) and sends each builder "Build:". Each opens a worktree on its
  branch, `send`s the other what it exports and needs, builds on the kit, `ask`s the person one
  question that changes what its part becomes (a fork, never a tweak) and keeps working while it
  waits, `show`s its changes and tells the lead its first version is in. Once both are, the lead
  opens a playtester the same way (`.tour/playtester.md`, `testerTask`): it `show`s the page beside
  itself, `look`s and plays, `send`s each builder the worst thing broken in its file, and sends the
  lead three directions; the lead `ask`s the person "Where should it go next?" with them and
  `send`s each builder its part of the answer, which each builds, `show`s and tells the lead it's
  polished; the playtester plays once more. Without a page there is no playtester and no such
  question: the lead sends each builder its part of one change that makes the game best. No agent
  runs git. What each agent is told of the shell follows its harness (`shellRule`, in the
  folder's note): pi asks no one before a command, so the tour's agents may run `node --check`
  and small node scripts, and never install anything, run git or start a server of their own. A
  teammate the lead opens in the folder is Nova too (`OpenPolicy.program`, through
  the Terminals option `openPolicy`: `open_agent`'s command line starts with `novadeck-nova`, and the
  person's pi need not be connected), and on the run's model and effort whatever
  model the call names, never judged against the person's own models (`OpenPolicy.pinned`); any other harness is refused there ("The tour runs Nova only…", `OpenPolicy.refuseAgent`). Only the run's lead opens agents in the
  tour's folder: every other terminal there, a teammate or any other, has its `open_agent`
  refused (`Tour.openPolicy`), so an agent that follows a script anyway can't nest a team. The
  lead's terminal is kept with the run's record (`tour.brief` writes it), so the lead resumed in a
  runner started again still opens its teammates.
  `removed` names the projects it removed. A second run while one is being readied is a
  `CONFLICT`, as are Nova where it can't be had and a ticket the service refuses
  (`MODELS_UNLISTED` is no longer raised). None changes anything. The client then opens the folder as a project and
  starts `command` in a terminal of it (`terminals.create`).
  Agent worktrees work for every terminal in the tour's folder whatever the person's "Agent
  worktrees" setting (never changed by the tour): the MCP server lists the worktree tools and
  the calls go through (`WorktreesWiring.enabled(terminalId)`), the folder counts as ready for
  the agent's process once it exists, and each worktree's changes are shown on its owner's bar.
- `tour.fetch()` (revision 21) is kept only for UIs from 21 to 25, which call it as the tour is
  offered: since 26 it answers at once and does nothing, as Nova's switch is what downloads Nova,
  and it goes once `oldestClient` passes 25.
- `tour.brief({ terminalId })` rings the lead's script (composed of the run last readied) to the
  agent in the terminal, as Novadeck's notice, for every harness: the doorbell delivers it once
  the agent's prompt shows and its MCP tools are listed. It records the terminal as the run's
  lead. Its delivery's note frames it as the agent's task (the one notice that is), and its text keeps its quotes and angle brackets (escaped as every message's is),
  whole: it is under the 8 KB a delivery prints. A terminal whose agent hasn't shown yet, or
  that isn't in the tour's folder, is a `CONFLICT`, as is a runner that has readied no run; the
  client asks once it has bound.
- `tour.artist({ terminalId })` is always a `CONFLICT` ("The tour has no artist."): the story
  has no artist any more, and the procedure stays for a client that still asks.
- `tour.keep()` is the person keeping the project. The client calls it by itself when the tour's
  story ends (the closing card shows), so a finished tour is never wiped by the next one, and
  again if the person presses the card's button: it is idempotent. For the run's folder it first
  brings the team's work home (`bringHome`, `tour/repo.ts`), with no agent running git: each
  other worktree's files that it changed since it parted from the folder (as the dev server
  counts them: differing from that commit, or untracked and not ignored) are laid over the
  folder, the newest copy of each where several changed one (the folder's own among them where
  it changed it too), as the dev server picks what to serve; a file a worktree removed stays.
  Where that changes anything, it is committed on `main` as "The team's game" by "Novadeck tour"
  (as the first commit is, while the tour's files are still kept out of it), and each worktree
  is then moved to that commit (`reset --hard`), so it holds nothing main doesn't and its work
  reads as merged in the Worktrees panel. So the folder holds the game the page last showed, and
  "Keep building" starts from it. Then it writes the project's note back to `AGENTS.md` and clears its `skip-worktree` bit (`releaseSandbox`),
  takes the tour's two lines out of `.git/info/exclude` (so a `.claude/settings.json` the person
  adds later isn't ignored), removes the tour's `.claude/settings.json` (and `.claude` if then
  empty) and, last, the marker (`keepTourFolder`; the marker going last means a failure midway can
  be repeated). After it `git status` in the folder is clean and `git ls-files` has no `.claude/`.
  It rings the lead that the tour is over, best effort and only when the run's lead is known, and
  forgets the run; no tour rule applies to the folder and a later run takes the next name. A
  folder without the marker is not the tour's and is left alone, so a repeat does nothing. With no
  run in memory (the runner restarted since) it keeps every folder among `tour` to `tour-99` that
  holds the marker and is open as a project (by its cwd, with `inTour`'s real-path and case
  handling), and with none it resolves doing nothing. It never fails for want of a run.
- `tour.nudge({ terminalId })` rings the agent in one of the tour's terminals a fixed line, as
  Novadeck's notice, to carry on from the step it is on: the UI's tour driver sends it where a
  step has waited on the agent past its patience. Refused as `tour.brief` is.

Typed errors include `UNAUTHORIZED`, `INCOMPATIBLE_PROTOCOL`, `CONFLICT`,
`INVALID_DIRECTORY`, `INVALID_FILE`, `PLAN_UNWRITABLE` (a plan can never be saved; its data says why), `NOT_FOUND`, `TERMINAL_NOT_FOUND`, `CONTROL_REQUIRED`, `CONTROL_IN_USE`, `CONTROL_BUSY`,
`INVALID_CURSOR`, `UPLOAD_TOO_LARGE`, `RESOURCE_LIMIT` (too many calls in flight; retry later),
`TERMINAL_LIMIT` (the runner's terminal cap is reached), and `SLOW_CONSUMER`. A
`CONFLICT` about typing into an agent's terminal (`agents.prompt`, `agents.answer`,
`agents.interrupt`) carries `{ reason }` as its data (`conflictReason`) where one applies:
`agents.prompt` and `agents.interrupt` give one for every conflict about typing into the
terminal, and `agents.answer` only `ringing` (a doorbell ring that outlasts 10 s), its
other conflicts carrying none. `question-words-only` (a `setAside` prompt with images over a
question that takes the words as its answer, Antigravity's) is for the person to send the
words alone or answer first. `pending` (a request waits on the person), `ringing` or
`no-paste` clear by themselves or by answering, while `draft`, `shell`, `too-tall`,
`no-box` (the agent's input box is not found on its screen) and `no-agent` (no agent runs
in the terminal) are for the person to settle in the terminal. Other conflicts carry no
data, and a client takes a reason it doesn't know as none, so it words each one itself,
by what the person did (send, stop, answer), rather than showing the runner's message. The schemas and contract in
`contract/protocol/src/` are the authoritative API definition, with the wire's own error
codes (`wireErrors`) in `libraries/wire/src/errors.ts`.
