# Novadeck reference

Everything Novadeck does, in detail: installing and removing it, its views, terminals,
agents and Inbox, restoring after a reboot, Zen mode and keyboard shortcuts. For a short
tour, see the [guide](guide.md).

## Install

- **macOS:**

  ```sh
  curl -fsSL https://github.com/novadeck-org/novadeck/releases/latest/download/install.sh | sh
  ```

  Run it as yourself, not with `sudo`, and quit Novadeck first. It checks the download
  against the release's `SHA256SUMS` and puts the app in `/Applications`, or in
  `~/Applications` when your account cannot write to `/Applications`. Run again, it
  upgrades the copy already there, preferring `/Applications`. If another account put
  Novadeck in `/Applications`, the script stops and leaves that copy for the account that
  installed it. You can also download
  [`novadeck-mac-universal.dmg`](https://github.com/novadeck-org/novadeck/releases/latest/download/novadeck-mac-universal.dmg)
  and drag the app to Applications.

- **Windows:** run [`novadeck-win-x64-setup.exe`](https://github.com/novadeck-org/novadeck/releases/latest/download/novadeck-win-x64-setup.exe).
  It installs for the current user without an administrator prompt.
- **Linux (x86_64):**

  ```sh
  curl -fsSL https://github.com/novadeck-org/novadeck/releases/latest/download/install.sh | sh
  ```

  Run it as yourself, not with `sudo`. It puts the AppImage in `~/.local/share/novadeck`
  with a menu entry and a `novadeck` command in `~/.local/bin`, checks every download
  against the release's `SHA256SUMS`, and upgrades when run again. The AppImage needs FUSE
  (the `fuse3` package), but not libfuse2.

  On systems that block unprivileged user namespaces, as Ubuntu does from 24.04, Electron's
  sandbox starts only with an AppArmor profile, so the script asks for your password once
  to write `/etc/apparmor.d/novadeck-appimage-<uid>`. The profile lets a program at your
  install's path, or at `~/Applications/novadeck.AppImage`, use user namespaces, and so
  does everything Novadeck starts, including the programs run in its terminals. Both paths
  are yours to write, so any program running as you could use them too. Without the
  profile Novadeck still runs, without its sandbox, and says so in the footer. To write the
  profile later, or for an AppImage in `~/Applications`, run the script with `--sandbox`:

  ```sh
  curl -fsSL https://github.com/novadeck-org/novadeck/releases/latest/download/install.sh | sh -s -- --sandbox
  ```

### Checking a download

Linux checks no signature when an AppImage starts, so check a Linux download by hand. These
commands work for the macOS and Windows packages too.

Each release attests every asset it publishes. The attestation records which workflow
run, commit and repository built a file, and is logged in Sigstore's public
transparency log:

```sh
gh attestation verify novadeck-linux-x86_64.AppImage --repo novadeck-org/novadeck
```

Releases up to v0.0.95 were built before the repository moved from `mzpkdev/novadeck`, so
their attestations live under that owner; verify those with
`--owner mzpkdev --signer-repo mzpkdev/novadeck`.

Each release also signs `SHA256SUMS` with the Novadeck release key, as
`SHA256SUMS.asc`, which needs only `gpg` and `sha256sum` to check:

```sh
gpg --import novadeck-release-key.asc
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
```

`gpg --verify` accepts a good signature from any key in your keyring, so check that the
`Primary key fingerprint` it prints is the one Novadeck publishes.

To remove Novadeck, press **Uninstall…** under About in Preferences. It disconnects the
agents you connected, ends your terminals, and removes the app: on Linux the AppImage, its
`novadeck` command, menu entry and icon, and, through a password prompt, the sandbox profile
(if the prompt is not available it shows the command to run instead); on macOS it moves the
app to the Trash; on Windows it starts the uninstaller. Uninstalling this way, or from Windows Settings, opens a goodbye page in your browser (it is told only your system and Novadeck's version). Your projects and sessions stay unless
you untick **Keep my projects and sessions** (there is no such box when Novadeck runs with
its own `--user-data-dir`, whose folder it never deletes). A portable copy has nothing installed and shows
no such button, and a Homebrew install shows the `brew uninstall --cask novadeck` command to
run instead. On Linux and macOS the script does the same without the app, and leaves your data
and agent plugins alone, printing how to remove them:

```sh
curl -fsSL https://github.com/novadeck-org/novadeck/releases/latest/download/install.sh | sh -s -- --uninstall
```

An installed build keeps itself up to date; an unsigned macOS build only tells you when a
newer release is out until signing lands. Once an update has downloaded it installs when you
next quit, and a "Restart to update" chip in the footer waits for you: its card says what a restart
would do to your workspace (Novadeck asks which agents mid-turn carry on, other agents and
terminals reopen in their folders, and a program running in a plain shell stops, which the card names) and has Restart now.
Novadeck never restarts by itself. An AppImage run from anywhere other than the
install path (`~/.local/share/novadeck/novadeck.AppImage`, or Homebrew's
`~/Applications/novadeck.AppImage`), a macOS app run from outside an Applications
folder, and the Windows ZIP (`novadeck-win-x64.zip`, unpacked anywhere), is portable: it only looks for new releases and offers to install Novadeck (from itself on Linux and macOS,
the latest setup on Windows; see [dev-docs/auto-update.md](../dev-docs/auto-update.md)). Those links point to the latest stable release; newer
prereleases, the experimental channel, are on the
[Releases page](https://github.com/novadeck-org/novadeck/releases). See
[dev-docs/auto-update.md](../dev-docs/auto-update.md) for how updates work.

## Working in Novadeck

Canvas arranges its windows itself, from the Terminals list. Terminals on no team sit
together in one block, in the list's order, filled from the end: the last row is full and
the first row is the short one, against the right. A new terminal, which goes at the top
of the list, takes the next place at the block's start, so no other window moves while
Canvas is open, nor when it opens again unless the block takes a different width. Each team is a group of its own: the lead on
the left and its team to the right, a teammate that leads others one step further right
with its own team. Reorder the list and Canvas follows. While Canvas is open, a new
terminal or a growing team moves only the windows that have to make room, and closing a
terminal moves nothing. Opening Canvas again arranges everything afresh and frames it all;
coming back to it from Focus by a terminal's minimize button finds it as you left it.
Every window is the same size, 864×576.

In Canvas, scroll to zoom in or out, and drag the background or an inactive terminal
to pan. Click a terminal to activate it, then select its text, scroll its output,
or drag its header to move it out of the way: it stays where you leave it until Canvas
next arranges its windows afresh. Activating a terminal brings it in front of the
others; Canvas retains that stacking order until you leave the view.
Double-click or double-tap a terminal header outside its name to smoothly center and zoom that terminal
to fit the canvas viewport. Repeat the gesture on the same terminal to return to the
previous camera position and zoom. Manual pan or zoom (including keyboard shortcuts),
Fit all, sidebar camera navigation, leaving Canvas, or switching sessions clears that
return point. Flying to a different terminal starts a new visit from the current camera.
Repeated double gestures during a flight are ignored. Going to a terminal from outside the
canvas, as Show terminal on an Inbox item or a click on a desktop notification does, flies to it
the same way, from another session's camera too; it never flies back, so a terminal already
visited stays, and going on to another keeps the way back to where the visit began, which the
gesture on the header returns to. The header's maximize button opens Focus view; in Focus, its
minimize button opens Grid or Canvas.

Click **New terminal** or use its keyboard shortcut to create and select a terminal
immediately in any view, with or without Zen, ready to type in; F2 renames it. It goes
at the top of the Terminals list. Focus shows it right away. Grid shows it first and scrolls
it into view, the others shifting along without changing size. Canvas puts it first in its block, where no
other window moves, and pans only as needed to reveal it without changing zoom.
Right-click the Grid background and choose **Terminal** to create one without entering
rename mode. Terminals created with the New terminal control open in rename mode with their name
selected: in the sidebar when visible, or in the terminal header otherwise. Enter or clicking
away saves the name; Escape keeps the original name. In any
view, double-click or double-tap a terminal's name in its header to rename it
directly; in the sidebar, use the tab's Rename button or F2. The header and sidebar share rename mode and
the live draft. Move between either name field to continue editing; saving or
canceling ends the edit in both places.

Terminal tabs show the program in the foreground in small gray text beneath the
name, updating as programs start and finish; the line stays empty when it is unknown.
The runner reports each terminal's foreground process as its name and, on Linux, the
process group leader's command line (`argv`); macOS reports only the name (the one the
program was run by, not a versioned file a link points at, as Claude Code's `claude` is), and Windows
reports none. `frontend/core/src/terminals/process.ts` turns that into a program name,
resolving known Node CLIs from the script Node runs, so the Codex and Claude packages
show as `codex` and `claude` while other Node programs stay `node`. Where the process
cannot tell, as on Windows or for a Node CLI on macOS, a connected agent that reported
its session since the shell's last prompt names the program.

On Linux with systemd, each terminal's shell runs in a transient scope of its own (such
as `app-dev.mzpk.novadeck-term<pid>.scope`, named after the app's scope), which the
runner asks the user's service manager for right after the shell starts
(`libraries/terminal/src/pty/scopes.ts`). The app's own scope stops everything in it on
one OOM kill, so before this a program in any terminal that ran out of memory took the
whole app down. Now a kill inside a terminal's scope stays there. The scope's
`OOMPolicy=continue` keeps the shell when the kernel kills only the program, as outside
a scope; a terminal whose shell was killed for memory, as systemd-oomd kills the whole
scope, ends as "Killed · out of memory". What stays in the app's scope can still take it
down: the app's own processes, and anything a shell started in the few milliseconds
before its move. A startup command, as an agent opened in a terminal is, waits for the
move, about a quarter of a second at most on a calm machine, then runs either way; what
the person's own startup files start doesn't wait. Without a user bus (no systemd, a container, WSL without systemd),
shells run in the app's scope as before. macOS has no scopes, and Windows has a job object per
terminal instead, which holds what the terminal starts but limits nothing (see the priority below);
on macOS a terminal's processes are told instead by the terminal their environment names (below).

A program started detached stays in the scope of the terminal it was started in, though it
has left the shell's tree, so a close or a quit ends what an agent left there (see "Closing"
in `dev-docs/backend-api.md`): what started in the scope while an agent ran, and is not what the
person started there before it or after it, nor its harness's shared service. An app opened
with `xdg-open`, `gio open` or `BROWSER` gets a scope of its own through Novadeck's shims, so a
browser window an agent opened for the person stays open. Without a user
bus nothing changes, and such a program outlives its terminal as before. Once a terminal's
program has exited, a scope it left empty is stopped: one whose program died as systemd moved
it in otherwise stays active, with no process in it, for ever, as systemd collects a scope only
once its cgroup empties (measured: 8 of 60 such moves; 272 empty scopes after 16 hours).

On macOS a close or a quit ends what an agent left detached too. Each shell starts with
`NOVADECK_TERMINAL_ID` naming its terminal, and a program started detached keeps that
environment, so the relay finds it by it among the app's own processes. An app an agent opens
(`open`, `osascript`) gets the terminal's environment too, but launchd starts it apart from the
app, so it stays open, as does a launchd job. Not found, so it outlives its
terminal as before: a detached Apple program (`caffeinate`, `tail -f`, `ssh -fN`, a `bash`
loop), whose environment macOS hides from other programs, an app with restricted entitlements
started by its binary, and a daemon that writes over its own environment (redis, postgres).

On Windows a terminal's job object, held by the runner's relay, plays the scope's part: a
program started there stays in it however it was started, so a close or a quit ends what an
agent left there detached (`start /b`, `Start-Process`, a detached child) by the same rules.
A startup command waits for the shell to be in its job, as on Linux. An app an agent opens is
in the job too: a browser that was already running only takes the new tab, but one the agent
starts from nothing ends with the terminal, as Windows has no shim for that as Linux's
`xdg-open`.

A terminal's scope also asks for `CPUWeight=10` (`terminalCpuWeight`), a tenth of the
app's scope's default 100. Inside the desktop's `app.slice` every thread otherwise weighs
the same, so agents' builds and test runs in many terminals at once starved the app's
window: measured on a 22-core machine at load 52, its main thread waited 1.1 s for a CPU
in every 10 s, about 1 ms on each wakeup, and every hover, key and scroll lagged. Weighted
like this (the same 10:1, measured by raising the app's scope instead), the wait fell
about fourfold at the same load. The weight only matters while the CPU is short; idle, a
terminal's programs have all of it. It is each terminal's, not their total: ten busy
terminals weigh as much as the app. It also holds against the desktop's other apps, so what
the person runs by hand in a terminal yields to a busy browser too, and a Novadeck started
from one of its own terminals (`pnpm dev`) has its window at a terminal's weight. The first
weighted scope makes systemd turn the CPU controller on in `app.slice`, so from then on
every app there shares the CPU by its scope rather than by its threads. Where the user's
systemd has no CPU controller to give its apps (a `Delegate=` that leaves it out, or
cgroup v1), the weight is left unset, and terminals share the CPU with the app as before.
Scopes themselves need systemd 253 or later, the first to take `OOMPolicy` on a scope;
below that the first start fails and terminals stay in the app's scope.

On macOS and Windows each terminal's shell is lowered to "below normal" priority
(`terminalPriority` in `libraries/terminal/src/pty/priority.ts`: nice 10 on macOS,
BELOW_NORMAL_PRIORITY_CLASS on Windows, through `os.setPriority`), and what it starts
inherits that, so the agent, its builds and its test runs all sit below the window when
the CPU is short, the same aim as the weight above. On macOS the call comes right after the
shell is spawned, before it can have started anything. On Windows node-pty's `pid` stays 0
until its data pipe connects, by which time the shell may already run its startup command
(`cmd /k` with an agent). So the call comes with the shell's first output, and the
programs running by then are lowered once the relay has read the shell's process tree
(spawning it, taking the snapshot, a call per pid: hundreds of milliseconds, up to
`relayMs` on a cold machine). Anything they start in that window stays at normal, and if
the relay can't run, only the shell is lowered; what the shell and the lowered ones start
after that inherits it. Between the snapshot and a call a program may exit and its pid be
reused, which would lower an unrelated process; that is accepted, for it is rare and
costs one process some speed. A failed call (the process gone, no permission) is ignored. Linux gets no
nice: with scopes, the weight does it, and a second penalty would only starve terminals
beside other desktop apps; without them (no systemd or user bus), nice would do nothing
anyway, as the kernel's autogroups, on by default in desktop distributions, share the CPU
per session and each terminal is one, so nice only orders a terminal's own programs.
`priority.e2e.ts` checks it for each harness on macOS and Windows. The latency benefit
there is expected, not measured: the Linux figures above come from a Linux machine, and
none of this has been measured on macOS or Windows.

The terminal the person is using is the exception: it runs at the app's own share, so
typing in a busy agent's TUI doesn't wait behind other terminals. The UI reports it for its
window (`terminals.active`, from `watchActiveTerminal`): the selected terminal, which is the
one Focus view shows and the one Grid and Canvas select, while the window has the person's
focus, else none. The runner (`ActiveTerminals`, in `backend/runner/src/terminals/active.ts`)
keeps one per connected window, drops a window's when its connection ends, and applies
changes together, at most once every 150 ms. On Linux the terminal's scope is set to
`CPUWeight=100` through systemd's `SetUnitProperties` (`setScopeWeight`) and back to 10, so
the agent's tests and scripts, all in the scope, go with it. On Windows the shell and every
process under it now (read through the relay) go to normal and back below it; on macOS the
same by the process list. What the terminal starts meanwhile inherits. macOS lets only
root lower a nice value, so there the raise is refused and skipped: a terminal stays at
nice 10 (not verified on a Mac). Where nothing lowers a terminal, nothing is raised.

While a program holds the foreground, its profile decides how the terminal looks.
`frontend/ui/src/terminals/processes/profiles.ts` maps program names to a tab and
header icon and a body around the terminal's content; programs it does not list,
shells, and terminals starting or ended use Lucide's Terminal icon and no body. Every
terminal keeps the same `frontend/ui/src/terminals/WindowShell.tsx` window, so a
program starting or ending never replaces the header: a rename in progress, focus,
and the terminal switcher carry on. Claude and Codex have their own icons in
`frontend/toolkit/src/icons/` and their own bodies beside the profiles, where
their presentation can grow. To give another program its own look, add a profile
entry, with its own body if needed, and a launcher entry in `frontend/core/src/terminals/process.ts` if it
runs as a Node script. Profiles are presentation only: per-program behaviour goes beside
`programName` in `frontend/core/src/terminals/process.ts`, as `frontend/runner-adapter/src/terminals/resumable.ts` names the agents whose sessions resume.

Someone who updated past the welcome dialog is offered Agent Chat once, as a card over the
footer's right end (`frontend/ui/src/shell/AgentChatOffer.tsx`) the first time an agent's terminal
is selected with it off: Try Agent Chat, or No thanks. Either answers it for good, as does choosing the
setting in Preferences or finishing the welcome dialog with Agent Chat ticked. Finishing it with
Agent Chat unticked is no answer: the offer only waits out that run (held in memory, so a restart,
reload or the app booting again after a reconnect counts as a new run) and comes at a later launch. The answer is kept in local storage
(`novadeck.agent-chat-offer-answered`, `frontend/core/src/agents/chat-offer.ts`), not in the
preferences, so preferences saved earlier load as before.

Agent Chat is off by default. With **Agent Chat** on (Preferences → Appearance → Layout, or the welcome dialog), a terminal
running an agent (Claude Code, Codex, Antigravity, OpenCode or Pi) has a **Chat** button in
its window header wherever the backend reads the agents' transcripts
(`backend.conversations`). Chat shows the agent's own conversation as it records it,
read from its session's transcript rather than a second agent process: your messages,
its replies as formatted text, its tool calls (one line each, opening to their input and
result), other agents' messages to it, what waits on you, and whether it is working. Its
box types a prompt into the agent's real TUI the way you would (Enter sends, Shift+Enter
adds a line): the runner's `agents.prompt` pastes it, checks it landed in the agent's
box, then presses Enter. The words leave the box as they go, and come back to it, before
anything typed meanwhile, if they don't arrive. What you send while the agent works waits
in its queue, as when typed in its terminal; **Stop** presses Escape there, and gives what
waited back to the box. The TUI keeps running underneath
at its full size, so the Chat button, or **Answer in terminal** on a request card, shows
it again as it was. What waits on you (a permission, a plan to approve, the agent's
questions, a form an MCP server asks you to fill) shows as a card under the conversation
and is answered right there: pick an option, give your own words where the agent's
dialog takes them (a refusal with instructions, plan feedback, an answer of your own), or
fill the form's fields and accept or decline it. Novadeck answers by pressing the
dialog's keys in the agent's terminal, as you would, then checks that it took; each
agent's dialogs are read by its own adapter (`harnesses/<agent>/src/dialogs.ts`), which checks what it reads against what the agent asked and never guesses. When
it can't read a dialog, as after an agent update changed it, or an answer didn't take,
the card shows the dialog's text as the terminal draws it, with **Answer in terminal**. The choice and
the draft last until the agent ends; a reload starts in the terminal again. The
behaviour specs' demo (`?demo=agents`) has a conversation for each of its agents.

The backend port keeps windows out of the backend: a backend draws one terminal into an
element the UI gives it (`mountTerminal(element, key, props)`), and `app/MountedTerminal.tsx`
puts that element in the shared window and the profile's body, and draws what lies over it
(the lock, a failed paste's notice, the ending bar) from the mount's `state`. The UI keeps
the element for the terminal's life, so a program change swaps the body without restarting
the terminal; the UI moves the element into the new body, keeping output, selection and
focus. Switching between Focus, Grid and Canvas mounts a new one, which takes the same
xterm and attachment from `libraries/terminal/src/view/screens.ts` instead of opening and attaching
again. A terminal no view shows keeps them while its session is on screen, and for 30
minutes after its session leaves the screen, so going back to a session or project finds
its output in place; they go when that time passes or the terminal closes. Of the screens
no view shows, `screens.ts` keeps at most the 16 parked most recently, closing the one
parked longest first (a closed one resyncs from the runner's snapshot when shown again);
screens a view shows, Focus's kept windows among them, don't count. A Canvas node or a Grid
tile out of sight keeps its mount but lets its screen go, so the screen parks after 5 s and
counts toward the cap, and its content is hidden until it is back in sight. Those coming
into sight together take their screens a couple at a time, the selected one first, so
switching to Grid or Canvas with many terminals doesn't freeze the window. How often a
shown screen draws its output depends on what the person can see and what drawing costs,
the same in every view (`paceFor` in `libraries/terminal/src/view/screens.ts`). The
selected terminal, and any screen WebGL draws, draws output as it comes. One the person can
see that isn't selected, drawn by the DOM renderer (every window in Canvas, and in Grid or
Focus a screen past the WebGL contexts), gathers what arrives and draws it every 250 ms. One
they can't see (behind its chat, or kept hidden by Focus) draws it every second, still fitted,
so the terminal behind a chat keeps telling its agent its size. Gathering ends at once when
anything else arrives on the stream, so events still apply in order. Focus keeps the last
four terminals it displayed mounted, parked out of sight with `display:none`,
so switching back finds a terminal's companion pane as it was: a page still loaded, a
plan's editor, where each was scrolled. A component that docks status, opens over the
page or plays sound reads `useShown()` (`frontend/toolkit/src/shown.ts`), which Focus sets false
for a terminal it parks, and leaves that to what is on screen.

The runner owns every terminal: which terminals a session has, their names (the ones
you give them; else one an agent gave, or your first prompt to its agent, shortened;
else the program it was opened to run, or "Terminal"), directories, what
they run and the program each last had in its foreground (only its name, never its
command line, which can hold secrets). The UI shows them, renames through the runner,
and saves only how it shows them: layouts, sidebar order, the view and the selection,
by terminal id. A terminal has a `restoredProcess` only while it
has no live shell: a program running when the runner lost the shell, the shell was
killed, or the app closed becomes it, and it ends once a shell reaches its prompt or
runs a program. Every replacement shell starts in the runner backend's `freshShell`,
which resumes that program when it can (see [Restoring terminals](#restoring-terminals)).
Quitting or closing the desktop app's window saves before the runner ends its shells,
except on macOS, where closing the last window leaves them running, so the save reflects
that close rather than the final quit. A system shutdown or log-off saves the same way:
on Linux and macOS it quits the app, and on Windows the window saves as soon as the
session may end.

New terminals start the system shell (`$SHELL` on Linux and macOS, `%COMSPEC%`, which is cmd,
on Windows) until you pick another in Preferences → Terminal → Shell for new terminals: bash, zsh,
fish or PowerShell 7 on Linux and macOS, Command Prompt, Windows PowerShell or PowerShell 7 on
Windows, each listed only where it's installed: on Linux and macOS on your login shell's PATH (so
Homebrew's and Nix's shells count) or in `/etc/shells`. Only shells Novadeck's integration starts
agents in are offered. Open terminals keep their shell, and so does one restarted in place, unless
it resumes an agent its shell can't start; a restored terminal, and a sleeping agent's as it wakes,
take the pick. A picked shell that's uninstalled leaves new terminals on the system shell, and
Preferences says so.

Shells start with the runner's environment. On macOS, where an app started from the Dock
or Finder gets no locale, a runner with none of `LANG`, `LC_ALL` and `LC_CTYPE` gives its
shells `LANG` for the system's language and country in UTF-8 (`AppleLocale`, its `@rg=`
region override left out), as Terminal.app does (`en_US.UTF-8` when the system has no such
locale), so typing a character such as "ż" works in bash.

Grid lays its terminals out from the Terminals list, as Canvas does: in the list's order,
left to right and then top to bottom, skipping hidden ones. Grid is made of cells of one
size, 416 px tall, and as many columns fit as leave each at least 480 px wide, stretching to
fill the row (one column at the full width on a narrow window). A terminal takes one cell
until you size it: drag the corner at its bottom right and it snaps to whole cells, as wide
as the columns there are and up to three tall, or focus the corner and press the arrow keys
to widen, narrow, lengthen or shorten it a cell at a time. Escape while dragging the corner
leaves it as it was. Each terminal keeps its size in the session. In the list's order, each
terminal takes the first place it fits, so a small one after a big one fills the gap the big
one left beside it. Opening or closing a terminal never resizes another, which would resize
its program's screen; the later ones shift along. Only sizing a terminal yourself, or a
change to the window's width, does. Drag a terminal by its header to reorder: the others
make room as you go, and on release the Terminals list changes to match, as if you had dragged
its tab, and Canvas follows it too. Reordering the list reflows Grid at once.

In Grid, selecting a terminal from its tab smoothly scrolls it into view. With
reduced motion enabled, it scrolls immediately.
Double-clicking or double-tapping a Focus or Grid terminal header outside its
name has no effect; use the header action to move between those views.

A terminal tab's tooltip says who its name is from: you, the agent in another terminal
(`@fox`), your first prompt there, or the default. Right-click a tab for **Rename**,
**Close**, and, for a name you gave, **Reset to automatic**, which hands the name back
to Novadeck.

A terminal's sidebar tab ends its name's line in a small icon for each icon on its
taskbar, in the taskbar's order: its plan, images, files, pages and messages. What
you've seen is faint; something you haven't opened yet, and the messages while some wait
for the agent, is a step brighter with a small dot. A long name truncates before them,
so they line up down the list.

An agent that finishes the task it was given calls its `done` tool, a short report of
its own. That marks its terminal done for as long as the report stands, whether or not
you look at it, until you write to the agent or a message reaches it: a green "✓" before
its program on its tab and "Done · reported" in its tooltip, and on its window a solid
green line under the header (no glyph; red for an error). Only a `done` call makes a finish: a turn that ends
without one, or with only a question, marks no state. The tab stays idle and its program
name brightens ("Reply unread" in the tooltip) until you look. A turn that ended on an
error is marked in red, "✗" on its tab and "Stopped with an error · reply unread"; once
you look it reads "Stopped with an error", and the mark stays while the agent rests on the
error, as a done report's does, until its next turn. Looking means that terminal is the selected one of the session on screen while Novadeck's window has focus
(on a narrow window, not while the Inbox list covers the screen). Starting another turn
clears the unread mark of a reply. The desktop app also shows one system notification for
a `done` report, "@moth is done: <its name>" with the report's subject, and one for a
failed turn, "@moth stopped with an error: <its name>"; clicking one brings Novadeck to
the front with that terminal selected, or opens its report in the Inbox. **When an agent
is done** (Preferences → Notifications) turns both notifications off; the marks stay. Marks
belong to the window that showed them: another window keeps its own, and a reload or a
restart forgets those of unread replies. The browser build (`pnpm dev:web`) shows no
notifications. The behaviour specs' demo (`?demo=agents`) finishes a prompt you give its
Claude Code in Build, with a `done` call.

When agents message each other (see [Agent messaging](../dev-docs/agent-messaging.md)), a
terminal's tab says in its tooltip how many messages wait for its agent: queued, being
delivered or held, never those delivered, and whether a thread is held for your release
or messaging is paused. A terminal that has had messages gets a **Messages** icon in its
taskbar, with that count, which opens its
conversations in the companion pane: one per peer, each with its critter, and **You**
for its entries to you, first while one waits on you, then latest first. Opening one
reads it as a chat, the agent's text exactly as written, never formatted, saying where a
message is only while it's on its way or lost. A thread held for your release is answered
in the Inbox, not here. The pane's row has **Pause all agents' messages**, one pause icon
for every project and session. It pauses only messages between agents; your Inbox replies
still go through. It all updates as messages move. The content preview
(`pnpm dev:previews`) shows a conversation between its two agents; the behaviour specs'
demo (`?demo=messages`) has every state, entries to you and the pause.

Right-click a window's header for the same menu as its sidebar tab: Rename, Reset to
automatic for a name you gave, Dock in for an undocked window, and Close.

Use the eye on a terminal tab to hide it from Grid and Canvas without closing it.
Hidden tabs stay in the list with a faded label. While selected, a hidden terminal
appears at 50% opacity in Grid and Canvas, then disappears when it is no longer active.
Its hidden setting stays unchanged; use the eye to make it visible permanently.
Hidden terminals retain
their content and layout and remain available in Focus view.
Showing and hiding use a short fade and scale transition; reduced motion skips it.
Switching terminal tabs in Focus uses the same transition.

The project switcher in the top bar lists every project with what its agents show: the
most pressing of its terminals' marks, as their tabs have them ("?" or "!" while an
agent needs you, "✓" while a done report waits unseen, "✗" while a failed turn waits
unread, a spinner while one works, "∅" while one is paused at its usage limit, a slow
drip while one waits on a job or a wake-up, "○" while Novadeck can't hear from one). A
dot on the switcher's button marks what another project has waiting on you, in that
mark's colour; projects only working, paused, waiting or unheard don't light it. The list
grows to 560px before it scrolls.

Drag projects into any order, or move the focused one with Alt+Up and Alt+Down. Pin up to
nine with the pin beside a row's trash icon: pinned projects lead the list, and dragging
one across the rule below them pins or unpins it. While any are pinned, a bar under the
header shows them in that order, each as its number, its name and its mark, the same
as its row in the list shows; the current one is underlined, and a click switches to it.
Drag a pin along the bar to reorder the pins, or focus one and press Alt+Left or
Alt+Right; a pin stays on the bar as you drag it, and unpins from its row's pin in the
switcher. The number is
its shortcut: `Ctrl+Shift+1` to `Ctrl+Shift+9` (`Cmd+1` to `Cmd+9` on macOS, in the
desktop app, since a browser keeps those for its tabs) switches to that pin, from
terminal input too. Shift keeps a bare `Ctrl+3` to `Ctrl+8` for the terminal, where they
send `Esc`, `Ctrl+\`, `Ctrl+^` and other control codes; `Ctrl+Shift+2`, a terminal's
`Ctrl+@`, is the pin's while there is a second, so use `Ctrl+Space` for that `NUL`.
Without a pin of that number the key reaches the terminal as usual, and it's left alone
while you rename a tab or type in another field. The bar slides in with the first pin and
out with the last, and Zen hides it. Pins that don't fit drop off its end, and the
switcher's dot covers them again. The phone layout (a phone, or a window 700px wide or
less) has no bar: the switcher lists the pinned projects first, its dot covers them, and
their shortcuts still work. The order and the pins are kept by the runner, so they
survive clearing the browser's data; another client of the runner sees a change at its next
load, not as it happens. An arrangement an older version kept in this browser
(`novadeck.project-arrangement` in local storage) is sent to the runner at the next load
and then removed from storage.

The Inbox (the bell on the sidebar rail) lists everything
across every project and session that waits on you, each item its own row, of one of four
kinds: an Unblock ("!"), where the agent can't go on without you (a permission or plan
dialog, a message held for you to release, or an `ask` whose answer is an action only you
can do, such as a sign-in, access or a key); an Ask ("?"), a question from the harness or
sent through the agent's `ask` tool; Trouble, a failed turn, a usage limit or messages held
long; and an Update, an agent's `done` report or a `tell`. A row looks and moves like a
terminal's tab: the kind's icon and the subject on one line (whole in its tooltip), then a
tab's detail line with the project, anything extra (a draft, a snooze, how it ended) and how
long the agent has waited at its end. Click a row to read it and answer in place, or reveal
its terminal. An `ask` returns immediately so
the agent can keep working; your answer reaches that exact agent session later as a message.

Every row is open, resolved or withdrawn, and only a withdrawn one disappears: an ask its own
agent withdrew. Everything else that ends stays, as history, in gray, saying how it ended: an
ask answered here (with your answer), dismissed, or replied to by you writing in its terminal; a
tell or `done` report once you opened it, or saw its row in the list and then left the list; a dialog answered here, in
the chat (with your answer) or in the terminal, or closed in the terminal with no word of
how (a No or Escape); a held message once you released it or stopped its thread; a failed turn or a usage
limit once the agent works again, a failed turn too once you read it; messages held long once they
are delivered; and any of them once its agent session ends or its terminal closes, or, for a
row Novadeck had open when it was closed, once it finds it gone on the next start. A resolved
row outlives its terminal. A resolved
row opens as a read-only card, with no controls that change anything. The list is one list, the
row added last first, open and resolved rows together, with no lines between them; of the resolved
rows only the ten that resolved last are listed, whatever their kind. Messages keeps its own,
longer history. A turn that ends without a `done` call or an ask makes no row; its tab
marks it (see above). A failed turn is a stored row that stays, across a reload and a runner
restart, until the agent works again or you read it (viewing its terminal reads it); it is
trouble that counts only while it is the agent's latest end and the agent isn't working. Asks,
tells, done reports and your replies also remain in that terminal's Messages pane, in the
conversation **You**.

Each kind has one icon, and its colour says what it wants of you: amber for what waits on you (a
permission dialog, a plan approval, a question, an ask with options or for an action, a held
message), the note colour for a usage limit or messages held long, red for a failed turn, green
for a `done` report, plain for a `tell`, and gray once resolved. The bell, and Zen's dock, show a
dot toned by the most pressing item; how many wait on you is in its tooltip and the Inbox's
header. Updates and resolved rows are not counted. A usage limit is a state, not a stored row:
it stays until the agent's next turn, so Continue is there after the reset.

Every item lands in the list at once. What concerns the terminal you are looking at (the
selected one, while Novadeck has your focus, in every view) lands quietly: counted on the bell,
but with no toast or system ping, because you see it happen there, and it stays quiet when you
look away. A new ask from that terminal, while its agent works, is held for a moment: it is in
the list, but the bell, the app icon's badge and the "?" on its tab, window and session don't
count it yet, as the agent is about to write the same question in the terminal you are reading.
The hold ends at the first of the agent's next words in that terminal, the end of its turn and
15 seconds (a turn that ended while background subagents run counts as ended); then it counts, quietly. If you look away first, it counts at once as a row that
arrived elsewhere does, and rings after its two seconds. Permission requests, updates and asks
from other terminals aren't held. Closing the asking terminal or switching session or project during a hold counts as looking away, and a row first seen late can be held up to 15 seconds past that. An update (a `done` report or a `tell`) is read in the Inbox, never by looking at
its terminal. Its row counts as seen once it has been in sight in the list for about a second
while Novadeck has your focus and no dialog covers it; a glance while scrolling past sees
nothing. It stays as it came for as long as you look, and turns resolved when you then leave the
list: you close the sidebar or turn it to another panel, Novadeck loses your focus, or a dialog
opens over it. So what is new stays new while you read the list, and is history when you come
back. Opening an update reads it at once. The tab's unread marks of replies and failed turns are
apart from this: they clear as soon as you look at the terminal. On a narrow window, while the
Inbox list covers the screen, no terminal counts as looked at. If a read fails it isn't tried
again, so you can read the update by opening it. The tabs' and windows' "!" and "?" read the
same landed items, so a held ask makes none.

The rows that ask something of you keep the Inbox's own order (the row added last first) until
you drag one: they drag among each other into your order, or move a place with Alt+↑/↓ on the
focused row, while updates and resolved rows keep their places. Your order is kept across a
restart; a row that arrives later goes ahead of the rows you placed, so one you put off stays
below what comes after. Next, after an answer, follows your order. With a card open, ← and → open the card before and after it (as j
and k do), not in a text field, and not on a list row, where → goes into the card.

To set one aside without answering it, snooze it: **S** on the row or in its open card, or the
bell-off button on the row or in the card's head. A snoozed row keeps its place and height,
with a gray wash, a dashed bar and a bell-off where its wait shows, and still drags with the
rest; Next, the arrows and j/k step past it, and the bell, its count, toasts and OS pings
leave it out. Snoozed from its card, the next card opens. S again, or the bell button, brings
it back, which rings nothing. A row's snooze and dismiss buttons fade in over its wait under
the pointer or with the keyboard on it, as a tab's Hide and Rename do. On a snoozed row the
bell button fades in over the bell-off, in place of the button that dismisses an ask: bring
one back before you dismiss it. A terminal whose every need is snoozed shows a gray bell-off for
its "!" or "?", the tab a gray wash and dashed bar and the window's head a wash, with no warning
line; a new prompt from it is marked at once. The project switcher's dot leaves snoozed needs
out. Snoozes are kept across a restart, each for the row it was made on: a message thread held
again later is a new row.

While Novadeck has your focus, a new item that needs you (an approval, a question, or trouble
that stopped an agent) shows as a toast over the header's right end after a 2 s grace. When
Novadeck is in the background, the OS ping rings instead, never both for one item. Up to three
stack, with the rest behind a "+N more" pill. A click takes you to the item's terminal (its
project and session in front, the terminal selected, the sidebar on Terminals) and opens the
item beside its tab, as a click on the tab's mark does; where the tab can't show, as a
teammate's folded under its lead, and on a phone, it opens the item in the Inbox instead.
"Open toasts beside their tab" (Preferences → Notifications) turned off opens it in the Inbox,
and you stay where you are. **×** closes the toast, and it goes by itself after 30 s, unless the pointer rests on it. No toast
comes for the terminal you have selected or while the Inbox is open. While Preferences,
Search, the close confirmation, the crash-loop dialog or the terminal switcher you opened by
click is open, a new one waits and shows when it closes, if Novadeck still has your focus;
if you've left by then, the OS ping rings instead (where there are no desktop
notifications, as in the browser, it waits for you to come back). Toasts already showing
close when the Inbox opens, when you select their terminal or when one of those dialogs
opens; their items stay in the Inbox, as they do when you close or ignore a toast. A toast
also leaves once its item has been answered elsewhere, after the same grace. "When an agent
needs you" (Preferences → Notifications) turns both off.

The project switcher removes a project from its row's trash icon, after
you confirm; its terminals close, and the folder on disk stays. The last project stays.
The runner forgets the project with its sessions, what its agents showed and the
windows undocked from them, and its agents' messages, so it stays gone after a reload. While the runner can't be reached, the app keeps asking until it
answers or the app quits; quitting waits briefly for it. A reload before the runner
answers leaves the project there, and it comes back.

Sessions group a project's terminals, and the Sessions panel lists them in the order you
put them in. A session's row looks and moves like a terminal's tab. Under its name is the
most pressing of what its terminals show (what needs you, how many run, or how many there
are), and at the line's end how long ago it was last open ("now" for the open one). Its
Rename and Delete fade in over that under the pointer. Drag a session to move it, or focus
it and press Space, the arrows, then Space again. A new session goes first. Rename one with its pencil or a double-click on it: Enter
saves and Escape keeps the old name. Its trash icon deletes it, asking first when it has
terminals. They close and go to History, and you can restore them into another session.
A project's last session can't be deleted. The order, names and deletions are the runner's,
so they stay after a reload, and the project opens the session you were in last.

## History

Closing a terminal doesn't end it for good. It moves to **History**, a panel on the
sidebar's rail, last by default, with one list per project, newest first. A terminal comes
back for 7 days; after that its row goes by itself. Closing a terminal no longer always
asks (see "Closing asks first" below), because what it loses can be got back from here. A rail order you saved before History
existed puts its toggle at the end. There is no button to delete one.
Where a backend keeps no History, as in a browser demo without it, the panel isn't there
and closing is final.

A terminal nothing was ever run in leaves no row, and neither does one whose project you
remove. Every way of closing counts: your own, an agent closing another's, a terminal
that ended by itself once you close it.

A row looks and moves like a terminal's tab. Under its icon and title is a tab's detail
line: a glyph for how the row stands, the agent's program (a plain terminal's folder), and
when it closed where a tab shows its @handle, the time for today and the date for an
earlier day. Under that is the start of its summary, on one line. A click selects a row
and does nothing more. Under the pointer, with the keyboard on it, or while it's
selected, the time slides out and its action fades in, as a tab's Hide and Rename do:
Restore, or an arrow to the terminal it's open in. A right-click opens the same as a
menu. The tooltip has the full date, the summary, and who closed it where an agent did.
The search box matches a title, a handle, the folder it ran in (an agent's row doesn't
show it) or a summary, and the count beside the title reads matches over total. A summary's match is lit, and the summary starts
a little before a match its line wouldn't show. With nothing closed there is no search box.

Restore brings it back: a new terminal in the session on screen, selected, at the
top of the Terminals list, in the folder it ran in. A plain terminal gets a fresh shell with its saved output above; an
agent resumes its conversation. The row stays, a tab's spinner in its glyph, until the restore is
confirmed, and leaves then. If the resume fails, the terminal stays as a plain shell
with a note and the row stays. A restored terminal comes back on its own, with no lead,
no opener, no taskbar items, messages or asks, and keeps its handle unless another
terminal took it. Closing it adds a new row with a new date.

A row that can't be restored is hatched, as an ended terminal's tab, and says why in its
tooltip, and to assistive technology. Three other states show on its detail line:

- **Unavailable** where the date was, with a `×` glyph. The agent no longer has the
  conversation, or the folder is gone.
- **Not connected** where the date was, with a `○` glyph. The agent isn't connected. Under
  the pointer a plug icon fades in, which opens Preferences at that agent's switch, as its
  menu's Connect does; it isn't offered for an agent that isn't installed or while its
  connection changes.
- **An @handle** where the date was (not hatched). The conversation is open in another
  terminal; its arrow goes there.

### Closing asks first

Closing no longer always asks, because a closed terminal stays listed in History for 30
days. Novadeck asks before closing a terminal only when closing loses something you can't get
back from History: a program is running in its shell (on Windows too), its agent is in
the middle of a turn, its agent is idle but waiting on a job, a monitor or a wake-up it set
(or has tasks running in the background), which closing ends and a restore doesn't start
again, or it can't be restored, such as a running agent with no session yet or one that isn't
connected. An agent waiting at its prompt with nothing of that, that can be restored,
closes without asking.

A terminal that leads other agents always asks, whether or not they are running and whether
its team is folded in the sidebar. The dialog lists its team, each teammate under the one
that leads it, and offers Close all, which closes the lead and everyone below it (each goes to
History), or Close @handle only, which closes just the lead and leaves its teammates without
one.

## Restoring terminals

After a reboot, Novadeck opens each terminal where it was: in the directory its shell
was last in, with its earlier output shown above a fresh prompt, and with Claude Code,
Codex or Antigravity resumed in the session that was running once you connect that
agent.

- **Shell integration.** Each shell Novadeck starts loads your own startup files first,
  then reports its directory at every prompt: bash through `--init-file`, zsh through
  `ZDOTDIR`, fish through `--init-command`, PowerShell by dot-sourcing a script after
  your profile, and cmd through its `PROMPT`. Other shells start as they are. A new
  terminal and a restart open in the last reported directory. This comes from files in
  Novadeck's own data directory (a `shell` folder beside `workspace.sqlite`) and never
  touches your rc files.
- **Connecting agents.** The first-run welcome dialog includes an interactive preview
  of Focus, Grid, and Canvas, which shows each layout once until you pick one (never with
  reduced motion), plus a choice of agents, with every installed one chosen, of Agent
  Chat, off unless it is on already, and of transcripts, on. A chosen agent's preview terminal shows it connected,
  and with Agent Chat chosen the agents' preview terminals show as their chat, while a
  plain terminal stays as it is. “Let’s build something” applies those choices and is the only way out:
  there is no skip, and Escape or clicking outside leaves the dialog open. If the app quits
  with it open, it shows again at the next start. Its scheme picker (System, Light, Dark; left out for a theme
  drawn in one scheme) applies at once and stays however the dialog closes, as Preferences →
  Appearance's does. The preview is illustrative and starts no terminals. Preferences offers the same agents as immediate switches.
  An agent that is not installed offers Install instead, in both places, with the command
  it runs (in the welcome dialog, a dashed card to add it, whose command shows on asking and
  is read out with Install): its vendor's official installer, in a terminal of the workspace (Preferences
  closes for it; the welcome dialog stays open, its card reading "Installing…" until the agent is found, then a ticked choice). Once the installer ends, Novadeck connects the agent and starts it in a
  terminal of its own, for you to sign in; while it runs, Preferences shows the agent as
  installing. Connecting installs a small Novadeck plugin into
  it with the agent's own plugin commands (`claude plugin`, `codex plugin`,
  `agy plugin`, from a local marketplace or folder in Novadeck's data directory; OpenCode
  and Pi load it for each launch instead);
  turning it off uninstalls it. The plugin holds a single hook that tells the Novadeck
  terminal it runs in which session it is, and does nothing when the agent runs
  anywhere else. It adds nothing to the model's context but the messages other agents in
  Novadeck send it, wrapped as theirs (see [Agent messaging](../dev-docs/agent-messaging.md)).
  Agents address each other by terminal handle: a word its project gives each terminal,
  such as `moth`, which no other terminal of the project has. Novadeck shows it as `@moth`
  and it stays the terminal's when you rename it. After a terminal closes, its handle can
  go to a new terminal of the project an hour later; an agent that still knew the old one is
  refused its first call to the handle, which names the new terminal, and chat words written
  before then draw `@moth` as plain text. A sidebar tab shows it beside Close where an agent runs
  or has run, or where an agent opened or leads the terminal; a window's header shows it
  in its switcher, under the pointer.
  An agent that opens terminals with a brief leads them, and a worker's window header says
  `led by @moth` while its lead runs. The sidebar shows every team without a word in the
  tabs: a dim wire on the border between the icon rail and the sidebar runs from the team's
  topmost tab to its bottommost, on into the list's edge where one is scrolled out of view,
  a block cursor on it marks the lead, and a tick reaches each worker's tab. Grid draws the
  same wires through its gutters, and Canvas between the windows. Selecting a member lights
  its team's wire, a quick fade with nothing replayed. A wire moves only as its team changes:
  a team forming grows in, its ticks reaching out (in Grid and on Canvas its cursor blinks
  twice too), and a teammate joining reaches out its own tick. A change made while the person
  was in another session plays once they come back to it; scrolling, switching views and
  selecting play nothing. The team's other tabs take a faint tint of the accent and their
  handles light up, the lead's in a chip; the selected tab keeps its own look. A terminal
  that both works for a lead and leads shows the team it leads. The wire is only drawn:
  assistive technology hears the team in each member's tab description, whatever is selected, as
  a sentence after what else it says: "Led by @moth", "Leads @fox and @owl" (by handle,
  or by name where one has none; past four, the first three and how many more).
  Without a connected agent
  there is no resume for an open terminal, even for sessions it reported before:
  disconnecting forgets them, and the terminal comes back as a plain shell with its
  transcript. A terminal you closed keeps its session in History, and restoring it
  needs the agent connected again.
- **Resuming.** When a terminal lost a connected agent, its fresh shell comes back
  with that session already running: the runner runs `claude --resume <id>`,
  `codex resume <id>` or `agy --conversation <id>` as the shell starts, after your rc
  files and prompt hooks, as if you had typed it at the first prompt, but nothing is
  typed and nothing goes into your shell history. When the agent exits you are at
  that shell's prompt. Typing before it starts, as while a slow rc file runs, cancels
  it, so the shell gets what you typed. A terminal without a known session gets a
  plain shell, never "continue the last session", a session resumes in one terminal
  only, never beside another running it, and a shell Novadeck cannot integrate shows
  its transcript instead. An rc file that replaces the shell, as with `exec fish` or
  `exec tmux`, resumes nothing. Terminals with an agent to resume start at once, in every session and
  hidden or not; the others start when their session is shown.
- **Transcripts.** Each terminal's recent output is kept, and a restored terminal shows
  it read-only above a separator and its fresh prompt (on Windows, scrolled up just above
  a fresh screen); a resumed agent shows its own history instead. A closed plain terminal's
  output is kept for the 7 days its row stays in History; an agent's row keeps none.
  Transcripts are on by default and can be turned off in Preferences → Terminal → Keep recent output,
  which also forgets the saved ones. A changed terminal's transcript is saved about every
  30 seconds, and when its shell exits or restarts. What looks like a secret (a known
  token prefix, a value named like a secret, a key, a long key-like run) is masked before
  the transcript is saved; anything else that was typed or printed may still be saved.
  The masked transcript is then encrypted with a key Novadeck keeps in your system's
  keychain (Keychain on macOS, DPAPI on Windows, and on Linux the Secret Service: GNOME
  Keyring, or KWallet where it offers the Secret Service).
  Where nothing protects that key (no keyring on Linux, an unlock you refuse or that fails,
  the standalone runner) no transcript is saved or shown, and any left unencrypted is
  forgotten at every start. Transcripts live in `workspace.sqlite`, readable by your
  account only, with up to 256 KiB kept per terminal; the key keeps the file alone from
  showing them, not other programs running as you on Windows or Linux.

Codex may ask you to review Novadeck's hooks ("Hooks need review") and records the
answer itself; it asks again when Novadeck changes how its hooks are registered, as when
they gained their time limit for agent messaging, and, from Codex 0.164.0, when any
file of Novadeck's plugin changes: switching between two Novadeck builds (an installed
app and a development build) asks each time, as each names its own launcher there.
Until you trust them (in Codex, `/hooks`), Novadeck's hooks don't run there, so
messages can't reach that session.
Interactive Codex normally runs its sessions, hooks included, in a shared background
server that cannot tell which terminal a session belongs to. So while Codex is
connected, Novadeck's shells run `codex` through a small shim that adds `--no-daemon`,
keeping the session in the terminal, and sets its terminal title's items to its state
and thread, which tells Novadeck when its prompt is up (Novadeck shows no terminal's own
title); `codex agents` and `--remote`, which need that server, go unchanged, and Codex
started by its full path bypasses the shim and does not resume. Sessions started this
way do not show in `codex agents`.
Antigravity runs the hook before each model call, and Codex with your first message,
so their sessions are known from then on; before that, Codex's title and Antigravity's
status line tell Novadeck that their prompt is up, so other agents' messages can wake
them. On Windows, Claude Code and Codex run the hook through PowerShell, Claude Code's
status line through Git Bash, as Claude Code runs every status line there, and
Antigravity through cmd, which can't run your own Antigravity status line after Novadeck's: there
Novadeck leaves yours as it is, and knows Antigravity's prompt is up only once you have
sent it something.

Agents in Novadeck's terminals run Novadeck's own tools (`ask`, `send`, `open_agent` and the
rest) without asking you first, however they started: typed, opened by an agent or the app,
or resumed. The same shims allow them for that launch alone, and change none of your
settings: Claude Code gets `--allowed-tools=mcp__plugin_novadeck_novadeck`, Codex an
override that approves the tools of Novadeck's server, and Antigravity `--settings` with your
own allow rules from its settings.json and Novadeck's added (Antigravity would otherwise drop
yours for that session; Novadeck only reads the file). A rule you save in a session counts in
Antigravity from its next launch, and a `--settings` you pass yourself replaces Novadeck's.
Claude Code's plan mode still asks before each of them, as it does whatever its rules allow.

Uninstalling from Preferences disconnects the agents you connected first. Removing
Novadeck any other way (the script's `--uninstall`, a Homebrew uninstall, deleting the app)
does not remove plugins you left connected: switch agents off first, or remove the
`novadeck` plugin with the agent's own `plugin` command. A plugin left behind does nothing.

The runner saves each terminal's directory and agent sessions as they change, and its
output every few seconds and when the app quits, so a crash or a power cut loses little.
Once the runner starts shutting down it saves nothing more, so shells ending on the way
out cannot replace what it saved while they ran. On Windows, which doesn't tell which
program a terminal runs, the agent whose session the terminal reported is the one to
resume, and a worker stays led, until its shell has outlived the agent by 30 seconds:
Windows ends the agents before their shells as it shuts down, and an agent ended that way
still resumes, so a team comes back as a team after a reboot. Once Windows says the
session is ending, no agent's end counts for 15 minutes. An agent you end yourself with
Ctrl+C, Ctrl+D or its exit command (`/exit`, `/quit`) lets go after a second. On every
system, a terminal whose agent Novadeck was asked to resume and couldn't says why. A worker whose agent hadn't
started its first session yet, as one still at its trust screen, starts that agent again
with its task, still led.

## Zen mode

Choose **Enter Zen mode** in the top bar to hide the header, sidebar, rail, and footer
without leaving the current Focus, Grid, or Canvas view. The floating dock provides
New terminal, enabled view choices, and Exit Zen. It starts unfolded. Folded, it shows
New terminal and a small chevron, faint until the pointer or keyboard focus reaches it. Click or tap the chevron to toggle the remaining
controls, or activate it with Enter or Space. Clicking outside, leaving with keyboard focus,
or pressing Escape folds it.
Canvas navigation uses gestures and
keyboard shortcuts: +/− to zoom and 0 to fit all terminals.
Focus becomes an edge-to-edge terminal, while Grid and Canvas gain the available space.
In any view, click the terminal icon beside the name to open the terminal switcher.
Choose a terminal, or use Up/Down and Enter. Escape closes the switcher. A terminal that
closes while it shows leaves its list, the highlight moving to the one below it.
This also works outside Zen; double-click or double-tap the name still renames it.
Terminal names stay visible; header actions appear on hover or keyboard focus on desktop
and stay visible on touch devices. Search and terminal shortcuts remain available.
On macOS, where the window's close, minimise and zoom buttons sit in the top bar, Zen hides them
too; move the pointer to the window's top-left corner to bring them back. On Windows the window's
buttons stay in the top-right corner in Zen.

Zen preserves the active terminal and Canvas camera on entry. Exit Zen restores the
previous sidebar visibility and panel. Explicit sidebar shortcuts or Browse sessions
leave Zen to show the requested panel. Zen is temporary and resets on reload.

## Keyboard shortcuts

| Action                                            | macOS              | Windows and Linux                |
| ------------------------------------------------- | ------------------ | -------------------------------- |
| Find a terminal                                   | `Cmd+K`            | `Ctrl+Shift+K`                   |
| Recent terminals                                  | `Ctrl+Tab`         | `Ctrl+Tab`                       |
| Cycle backward through recent terminals           | `Ctrl+Shift+Tab`   | `Ctrl+Shift+Tab`                 |
| Toggle Focus and the previous Grid or Canvas view | `Cmd+Enter`        | `Ctrl+Shift+Enter`               |
| Toggle Zen                                        | `Cmd+Shift+Z`      | `Ctrl+Shift+Z`                   |
| Terminal in that direction, typing there          | `Cmd+Option+↑↓←→`  | `Ctrl+Shift+↑↓←→`                |
| New terminal                                      | `Cmd+T`            | `Ctrl+Shift+T`                   |
| New session in the current project                | `Cmd+Shift+N`      | `Ctrl+Shift+N`                   |
| Toggle Terminals                                  | `Cmd+Shift+E`      | `Ctrl+Shift+E`                   |
| Toggle Sessions                                   | `Cmd+Shift+S`      | `Ctrl+Shift+S`                   |
| Toggle Inbox                                      | `Cmd+Shift+B`      | `Ctrl+Shift+B`                   |
| Toggle Worktrees (with agent worktrees on)        | `Cmd+Shift+G`      | `Ctrl+Shift+G`                   |
| Toggle Files                                      | `Cmd+Shift+F`      | `Ctrl+Shift+F`                   |
| Toggle History                                    | `Cmd+Shift+H`      | `Ctrl+Shift+H`                   |
| Switch to pinned project 1 to 9                   | `Cmd+1` to `Cmd+9` | `Ctrl+Shift+1` to `Ctrl+Shift+9` |
| Open preferences                                  | `Cmd+,`            | `Ctrl+,`                         |
| Navigate the workspace                            | `Shift+Esc`        | `Shift+Esc`                      |

In a terminal's companion pane, `Ctrl+PageDown` and `Ctrl+PageUp` show the next and
previous of its tabs, and on a tab with focus the arrow keys, `Home` and `End` move along
them and `Delete` closes it.

The keyboard's home is the selected terminal. A mouse click on the sidebar, a header or
the view switch leaves typing there, and the shortcuts above work from terminal input.
`Shift+Esc` leaves the terminal to navigate the workspace, in normal and Zen mode: a
ring marks the selected terminal, and outside Zen the footer says "Navigating". While
navigating:

| Key            | Action                                      |
| -------------- | ------------------------------------------- |
| `↑ ↓ ← →`      | Select the terminal in that direction       |
| `Shift+← / →`  | Previous / next view                        |
| `Enter`, `Esc` | Go back into the selected terminal¹         |
| `F2`           | Rename the active terminal                  |
| `Delete`       | Close the active terminal                   |
| `+` `−` `0`    | Zoom the Canvas in / out, fit all terminals |

¹ On Canvas, Esc first ends a visit to a terminal; an undocked window, which takes no
typing, keeps you navigating.

Typing a character, clicking, or moving focus anywhere but the view, as with Tab, also
ends navigating. Outside it, these keys do nothing on the workspace, so a key meant for
a terminal never acts on it; only the Canvas zoom keys also work whenever the Canvas
itself has focus, as after clicking its background.

Letters and other typed characters are never shortcuts: typed outside a terminal, they go into the selected terminal, which takes keyboard focus. With no
terminal selected they do nothing, and Space still presses the focused button. The Inbox is
the one exception, on its own list and open card: j and k move down and up it, and S snoozes.

Web addresses in a terminal, and the web hyperlinks programs print, open in your browser on
Ctrl-click (⌘-click on macOS); hovering one shows where it goes. A plain click still selects
text or reaches the program. A program that reads the mouse isn't told of a click that opens
a link, so one that opens links itself, as Claude Code does, doesn't open it a second time. An
address such a program breaks at the end of a row is the program's to open.

Pasting an image, such as a screenshot, into a terminal pastes the path of a file
holding it, as a native terminal does for a dropped file. A paste with any text stays
text, even with an image beside it, as cells copied from a spreadsheet come. On Linux and
Windows, Ctrl+V and Ctrl+Shift+V paste, files and images included, and Ctrl+C and
Ctrl+Shift+C copy the selected text and clear the selection. With nothing selected,
Ctrl+C reaches the program, so it still interrupts, and Ctrl+Shift+C does nothing. On
macOS ⌘C copies and ⌘V pastes, and Ctrl+C and Ctrl+V stay the program's. These keys work
the same in a shell and in Claude Code, Codex and Antigravity sessions.
In the desktop app, a file or folder copied in a file
manager pastes its own path, whatever its size, so an agent edits the file itself; a
Windows name with anything but letters, digits, spaces and `.`, `_`, `-`, such as
`&`, `%` or the brackets of `Screenshot (1).png`, or with a space before a `-`, as in
`Report - Final.pdf`, goes as a copy instead. If a folder in your user path has characters like `&`, Novadeck puts quotes around a pasted upload's path so the shell reads it as one path; PowerShell can still split it when it passes the path to a `.cmd` program such as VS Code's `code`. On macOS that path may be in a folder the system protects, such as
Desktop, Documents or Downloads, so a program in the terminal may need macOS's
permission to read it, where a copy needed none. The runner saves a copy of anything else (a screenshot, an image from a
page, any file pasted in a browser) on its own machine, readable by its owner only, under a name of letters, digits and `.`, `_`, `-` or spaces, in an `uploads`
folder beside its database, or a temporary folder without one; each upload removes
those older than a week. Claude Code, Codex and Antigravity take a pasted
image's path as the image. The desktop app may read the clipboard for this; in a
browser, a paste with no text (an image, or an empty clipboard) may ask for permission.
A paste that fails, as of a copy over 32 MB or with the clipboard unreadable, says why for a moment at the top of the
terminal.

Dropping files from a file manager on a terminal does what pasting them does: each one's
path, in the order they came, the same way in Focus, Grid and Canvas. While they are over a
terminal that would take them, that terminal alone says so; the drop goes into it and the
keyboard follows, so you can type the rest after the paths. A terminal that takes no typing
at the moment, as while reconnecting or once its shell ended, takes no drop either, and a drop
anywhere else does nothing. A folder goes in by its own path in the desktop app; in a browser,
where only files can be uploaded, it can't. In a chat, images dropped anywhere on it join your
message as pasted ones do.

The new-session shortcut creates and selects an empty session in the current project
and opens the Sessions sidebar.

A rail icon or sidebar shortcut opens or switches to its panel. Pressing it again on the open
panel goes back one step, to the panel you were on just before, so a look at the Inbox, Sessions
or History returns to where you were; back there, or on the panel the sidebar opened on, it hides
the sidebar. A rail icon's tooltip says where the next press goes. Hiding the sidebar by its
shortcut leaves typing in the terminal.

Hold Ctrl while pressing Tab to choose a terminal, then release Ctrl to switch.
While navigating Grid and Canvas, the arrow keys select the nearest terminal on that
side as it appears on screen, keeping to the current row or column when anything is in
it, and stop at the edge. In Focus, where one terminal shows, every arrow steps through
sidebar order: Up and Left back, Down and Right forward, wrapping at either end. With a
terminal tab in the sidebar focused, Up and Down follow the list, navigating or not.
Selection pans Canvas or scrolls Grid just like clicking a tab.
From terminal input, Cmd+Option+arrow (Ctrl+Shift+arrow on Windows and Linux) moves the
same way without leaving the terminal and keeps typing in the one it reaches; at an
edge it does nothing, and the keys never reach the program.
Shift+Left and Shift+Right cycle through enabled views in Focus → Grid → Canvas order,
wrapping at either end and retaining the selected terminal; so do Left and Right on the
view switch.
Escape while navigating first returns a Canvas visit to where it began; otherwise it
goes back into the terminal. Terminal input, editors, and dialogs retain Escape.
Text inputs and open dialogs retain their own arrow behavior. Arrow keys no longer
pan the canvas camera. While the recent switcher is open, Up and Down cycle its list.
The new-terminal shortcut creates a terminal immediately and opens the desktop Terminals sidebar
when outside Zen. On narrow screens the sidebar stays closed so the new terminal is visible. The new terminal's input receives focus. These shortcuts are available in the desktop app; browsers may
reserve `Ctrl+Tab` for changing browser tabs. The Shortcuts tab in Preferences
groups bindings into Navigating and Anywhere for the current platform. On the Canvas
background, `+`/`−` zoom and `0` fits all terminals.
