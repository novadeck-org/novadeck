# Developing Novadeck

Requires Node.js 26, pnpm 11.22.0 and Rust ([rustup](https://rustup.rs)), which builds
the relay in `backend/relay`; its `rust-toolchain.toml` names the version, which
rustup installs. Run commands from the repository root.

The runner ships on another Node than the tools': the desktop app runs it in Electron's
utility process, on the Node Electron bundles (24.24.0 with Electron 45.8.2), and the
headless server ships the official build of that Node. `backend/runner/node.json` pins it
with the server's checksums, `apps/desktop`'s tests fail while it differs from the pinned
Electron's own (`src/runner/node.test.ts`), and CI runs the runner's tests and E2E on it
(`.github/actions/setup`'s `node: runner`). So an Electron bump moves the pin too: the new
version, and the SHA-256 of its `linux-x64` and `linux-arm64` `.tar.xz` from nodejs.org's
`SHASUMS256.txt`. Node 26 runs the runner's tests locally too; to run them as CI does, put
that Node first on PATH. The runner's code, and what it loads, keeps to that Node: none of
Node 26's newer APIs, and no JavaScript newer than official Node 24's V8 (13.6), which the
server runs, though Electron's own V8 has more.

```sh
pnpm install
pnpm dev
```

A new worktree can come without Electron's binary, which `apps/desktop`'s tests need ("Electron
failed to install correctly"): `node install.js` in `node_modules/.pnpm/electron@*/node_modules/electron`
fetches it.

`pnpm dev` launches the Electron desktop application. Development launches keep their own
data (database, settings, agent launchers) in `novadeck-dev`, beside and apart
from an installed Novadeck's `novadeck` folder. Run one `pnpm dev` at a time:
the UI dev server holds port 5173, and the single-instance lock keeps a second Electron dev
host from sharing `novadeck-dev`; its runner's own lock (`runner.lock`, see "One runner per data
folder" in backend-api.md) keeps out any other runner there too. An agent's Novadeck tools always come from the Novadeck whose terminal it runs in, through the relay of the build that connected it. On Linux and macOS, once you disconnect and connect each agent after upgrading, an agent in any Novadeck's terminal starts that Novadeck's own relay (`NOVADECK_MCP`), so a build that changed or removed its relay doesn't affect the others; on Windows it starts the connecting build's relay. To run the UI and runner in a browser
instead:

```sh
pnpm dev:web
```

Open <http://127.0.0.1:5173>. `dev:web` starts a runner with a fresh random token
and hands the same token to the UI dev server. A browser has no desktop app, so it shows
no notification when an agent finishes; its terminals are still marked done. For UI-only work, use
`pnpm --filter @novadeck/desktop exec vite --host 127.0.0.1 --mode web` with `VITE_NOVADECK_RUNNER_URL` and
`VITE_NOVADECK_RUNNER_TOKEN` pointing at a runner you started; the web entry reads
`.env.web` (in `frontend/ui/`) rather than `.env.development`.

A runner that opens a `workspace.sqlite` an earlier build wrote carries it forward to its
own schema version in place, one step per version (`migrations` in
`backend/runner/src/workspaces/store.ts`), so your projects, sessions, kept terminals and
messages stay. The oldest it carries is schema version 6: one from before that (the steps
from 2 to 6 went with schema 7, before release), or whose step doesn't fit it or finds it
damaged, or whose tables differ from its version's, is set aside as
`workspace.sqlite.earlier-<time>` (with its `-wal` and `-shm`) for a new one to start; that
file stays for you to delete, and may hold saved terminal output that was never masked. A
`workspace.sqlite.restoring` an earlier build's restore left half done also stays for you
to delete. A runner keeps a copy from before each step in `snapshots/` beside it (the newest three). A standalone runner keeps it at `~/.local/share/novadeck/workspace.sqlite` unless
`NOVADECK_DATABASE` is set; the desktop app keeps it in its data folder, `novadeck` on every
platform: `~/.config/novadeck/workspace.sqlite` on Linux, `~/Library/Application
Support/novadeck/workspace.sqlite` on macOS and `%APPDATA%\novadeck\workspace.sqlite` on
Windows (`novadeck-dev` in place of `novadeck` for `pnpm dev`). Novadeck never deletes it
for you.

### Plan review design preview

Run `pnpm dev:previews` and open <http://127.0.0.1:5181> for a UI-only study of
how an agent's plan is reviewed in each view. Novadeck hosts other agents, so it
neither dictates how a plan is written nor answers the agent's approval prompt.
The reader shows the Markdown as written, and the plan file is the only channel
back: notes you leave are written into it, and a small Novadeck skill tells the
agent to re-read the plan before acting on it, apply the notes, and remove each.

Two samples show the range. “Build Studio” runs Codex with a structured plan
(headings, a task list, file paths) and the skill installed. “Refactor auth” runs
Claude Code with plain prose and no skill. Each terminal asks its own question:
answer `y` to approve or type anything else to keep planning.

A taskbar along each terminal's bottom has an icon for the plan. Opening it shows
the plan beside its terminal, never over the workspace:

- **Focus** and **Grid** split the window: terminal on the left, plan on the
  right, with a draggable divider. In a Focus window of 640 px or less, or a Grid window of
  864 px or less (most are), the pane covers the terminal instead, which keeps its size underneath, until you
  minimize or close it. While it covers the terminal, Escape minimizes it and never
  reaches the agent, Enter only uncovers the terminal, and any other key the terminal
  would take uncovers it and goes into it, so typing a reply brings the terminal back;
  keys typed into the pane's own fields, such as a plan, stay there.
- **Canvas** opens the plan inside the node's window, which is 864 px wide, so it covers
  the terminal as in a narrow Grid window, with the same keys. It pans and zooms with the
  window, and a window that recedes, unselected, fades with its plan; over an unselected
  window the wheel still zooms the canvas, and a click selects it.

The plan is always editable: it's the file's
Markdown in a CodeMirror 6 live-preview editor. Markdown syntax shows, dimmed,
only on the line being edited, so typing Markdown is how you format the plan;
there are no formatting controls. A heading's `#` marks hang in the margin so its
text doesn't move. Note wrappers never show. The note icon in the margin adds a
note under a line, written into the file as an HTML comment; Backspace in an empty
note removes it. Tables always render as tables: click a cell to edit it, Tab and
Shift+Tab move between cells, Enter moves down, Escape cancels, and only that
cell's text changes in the file. A cell with formatting or links in it reads formatted
until you edit it. A link reads as its words: click it to go to the heading it names or to
open the web page; ⌘↵ or Ctrl+Enter follows the one the cursor is in. While a cell is being edited, a toolbar adds a
row below or a column to the right and deletes the current row or column; Tab past
the last cell starts a new row. Every row has its own note button: a row's note is
written inside the row, at the end of its last cell, and shows under it; the
header's note is on the whole table and goes after it. When the agent writes a new
version, its changes merge into yours line by line, the lines it wrote are
highlighted, and the notes it applied are gone. Without the skill, as in “Refactor
auth”, notes wait until you ask the agent in its terminal to re-read the plan.
Escape closes the plan. A plan gets a sidebar tab and a window of its own only once you
undock it (below).

Besides its plan, an agent can show you other things: an image, a file from the project,
a page in a preview browser. They join the plan in the terminal's companion pane, which
has no header of its own. Each is an item the backend keeps: a pointer to the file or
page, never a copy, so it always shows what the file holds now, and it is still there
after a restart. Each item has one holder, a terminal's bar or a window of its own, and
there is no limit to how many a bar holds. One that can't be shown stays on the bar and
says why: the file is gone, can't be read or is no longer a file, it's too large to
preview, it isn't text, or the plan it pointed at is gone. A file that may hold secrets,
such as `.env` or a key, never opens by itself: it says so until you open it. The agent
lists what is beside its terminal with Novadeck's `showing` tool, and showing the same
file or page again updates it. A page from a server on your own machine is the same
page whatever route or anchor it's at, so a dev server stays one item as the agent
moves through it. In the desktop app a page is live, and signed in wherever you signed in:
sign in to a site in one page and every page is signed in there too, the agent's included,
and stays so after a restart. A sign-in that opens a small window of its own, as "Sign in
with Google" does, opens it in Novadeck, titled by the site it's at; the page stays live
while it's open, and closing the page closes it. A passkey sign-in that fits more than one of your passkeys asks
which; on macOS, passkeys saved in iCloud Keychain don't show yet. Each gets an icon in the taskbar, as an OS taskbar has, with
several of a kind (images, files, pages, or plans) stacked under one; only Messages
never stack. A markdown file the agent shows reads as a document, formatted like a plan
with its outline, but read-only: it's the agent's file, not a plan to edit or note (the
demo's Codex has shown `docs/brand-voice.md`). Its links to other files open them too: beside
the terminal, or, in the window a file from Files opens in, in its place. The pane shows one icon's worth at a time:
the last thing opened, by you or by the agent when you asked for it, and for a stack the
rest of that icon's things as tabs under its header, each with its ×, Delete closing the
tab with focus. The arrow keys, Home and End move along the tabs, and Ctrl+PageDown and
Ctrl+PageUp step through them from anywhere in the pane; neither opens something that may
hold secrets until you pick it. Every other icon with something open waits behind it, the
nearest five as thin card edges above the pane, as in a file drawer (the rest only on the
taskbar): the edges stay compact on hover,
and a click brings its icon forward. The mark under
an icon says whether it's new, showing, open behind, or seen: something new gets a dot,
quietly, and nothing opens on its own unless you asked for it. Something the agent opens
for you opens at once only on the terminal you're on, so the view never moves under you:
on any other terminal it waits, new, with a toast over the header laid out as the Inbox's
are ("@haze wants to show you", localhost:3000, and Order status page at its foot), which a
click takes you from to that terminal, in view with the keyboard in it, and it opens when
you go to that terminal by any route. In Grid, where nothing moves as a pane opens, it
opens in its window at once and the toast still tells you. Opening, peeking at, hiding,
closing or moving it yourself first ends the wait, as does putting it away in Grid, which nothing keeps across a restart. Hover an icon to peek: a
card per thing behind it, each a preview, its name and the same mark, with no copy. Once
you've peeked, what was new is seen, without opening it. Click an icon or a card to open
it on top; a stack's icon brings all of it forward, as tabs. Click the showing icon again,
or the pane's minimize button, to minimize it with the rest of its icon, uncovering what's
behind; press Escape to hide the whole pane, which keeps what's open in
it for when the pane comes back. Close from the pane's header, a tab's ×, a card's corner button or the icon's
right-click, which uncovers what's behind too. The pane's header × closes all of its tabs;
a tab's own × closes only that tab. Closing a plan or Messages on its own terminal's bar hides it: the
plan comes back with the agent's next version of it, Messages with the next message,
last on the bar each time. Closing anything else deletes it, with the window it's in;
nothing keeps a history, so ask the agent to show it again. Icons line up in the order they came,
plans and Messages among them; drag any icon to reorder the bar, a group moving as one,
or use Move left and Move right on its right-click.

Drag any icon onto another terminal's bottom bar to move it there (Grid and Canvas,
where both are on screen); a terminal with nothing to show grows an empty bar while an
icon is dragged over it. Along its own bar an icon reorders freely; past the bar's edge
it resists, stretching less the further it's pulled, and only breaks free to go elsewhere
once pulled far enough (the toolkit's pull-out drag). Let go before then, it stays on
its bar. It now belongs to that bar: its peek, menu and pane still say
which terminal it came from, and an image or file stacks with the bar's own like any
other. If that bar already holds the same file or page, the moved one replaces it. Its
agent showing it again updates it where you put it, as it does an undocked window.
**Send back to** its terminal, on its right-click, or a drag onto that terminal's bar,
moves it home. Items go with the terminal whose bar holds them when it closes, and the
backend keeps where each is across restarts. Messages are the exception: a terminal's
messages are its agent's conversation, so they stay on its bar. Dragged off the bar,
their icon stretches toward the pointer, giving less the further it's pulled, and
springs back when let go; nothing out there lights up for it, and the pointer shows it
can't go. Within the bar it reorders like any icon.

Any card in a peek can be dragged out too, one of a group's on its own: it turns into an
icon under the pointer, which goes wherever a dragged icon goes, onto another terminal's
bar or into a view's empty space, while the rest of a group stay grouped. Dropped where
nothing takes it, or with Escape, it settles back into the icon it came from.

Drop a plan or a single artifact in a view to undock it right there. On Canvas,
over its empty space, a ghost window joins the canvas under the pointer and follows it
freely, as a dragged window does; dropped, the window opens where the ghost was and
settles onto the canvas's grid, where it stays until Canvas next arranges its windows
afresh. On Grid, a placeholder window joins the grid under
the pointer as soon as the icon is over it, and the grid makes room for it like any
window: the tiles from that place on shift along. It goes as the icon leaves the grid; dropped,
the window is listed at that place in the Terminals list, which Grid follows. In
“Build Studio”, type `show` to have Codex show the next thing, or `open` to play
asking it to open it; it opens `projects.json` for you as the demo starts. Files are
syntax-highlighted by their extension (JSON, JavaScript and TypeScript with JSX, CSS,
HTML, XML, Markdown, YAML, Python, Rust, Go, Java and C/C++), with each language's
parser loading the first time one of its files opens; any other file shows as plain
text. A page shows as a snapshot until the pane hosts a browser.

**Undock to its own window**, in a plan's or a viewer's header or an icon's right-click,
moves a plan or what the agent showed out of the pane into a window of its own beside
the terminal; a plan stays editable there. It joins the sidebar and every view like a
terminal: rename, hide, resize, reorder, Focus and close all work. While it's
undocked, the terminal's taskbar leaves it out. **Dock in** the terminal it came from,
on the window's right-click, closes the window and opens the item in that terminal's
pane again; once that terminal has closed, Dock in shows disabled. Closing the window
deletes the item, as closing it anywhere does. Nothing runs in a window, and it reads
the file as it is now. Windows are the runner's, as terminals are: they outlive the
terminal they came from and come back after a restart; the session saves only where
each sits.

Items and windows reach the workspace the way terminals do, through the backend's seed
and its changes. The pane loads what an item points at through the backend's optional
`companions` capability (`frontend/core/src/items.ts`): its content as it changes, and a save
that writes the person's edits and notes into the plan file unless it changed since, in
which case the pane merges and saves again. Edits save once typing pauses and when focus
leaves the plan. The runner reads content from disk and can't write plans yet, so its
plans are read-only; the content-preview demo writes them, with sample agents in
`frontend/demo/src/showcase/` that revise their plans over the file as the person left it and
remove the notes they apply. `dev-docs/agent-workspace.md` ("Companion pane") describes the
runner's side. The editor and its merge code load when a plan first opens.
Normal development and packaged builds keep their runner behavior.

### Debug panel

Turn on **Use Machines** in Preferences > Machines to try pairing and linked machines on any
update channel. The switch starts off and follows the person across machines.

The **Connect a device** group exercises pairing in Preferences > Machines. Choose **Show QR code
and link** and then **Tunnel: a phone pairs** to see the relay menu beside the count. Signing out
the last paired device hides the menu. The group also covers a connected relay, an older relay,
a full address and an unknown relay protocol. Check that pairing is available only
on the supported, admitted host. A full address differs from a relay that has
stopped accepting new addresses.

[Machines after pairing a device](machines.png)

The App section's **Machine sharing** group rehearses the shared machine list in Preferences >
Machines. **Healthy direct and indirect list** shows home-pc through server beside direct links.
**Join: this machine has phones** and **Join: invited machine has phones** ask for confirmation
when you paste any invite into Link a machine and press Join; each lists the machines and the
2 phones that pair again. **Machine needs an update**, **All sharing exceptions** and
**Confirmation waiting** cover the row warnings and the pending Confirm… action. **Remove an
indirect machine** opens its review from home-pc's Remove; **Remove splits both sides** opens a
review from server's Remove, listing both sides and the 3 phones that pair again. **Forget:
Leave out and away** makes home-pc away in Forget every phone; leave vps out to see the review
and confirm it. Confirmations update the demo list and phone count. These scenes leave the
usual empty machine list unchanged until selected.

The content-preview demo has a panel for reaching every state of the app on demand,
including the ones that need a runner to go wrong. Run `pnpm dev:previews`, open
http://127.0.0.1:5181 and click the Debug handle in the middle of the footer to slide
it up or back down; Escape closes it too. The runner has no panel. Its header shows the
connection state, the crash-loop count and the terminal count, over the demo switcher.

The Agents section's **Account limits** group plays what the runner reads of each agent's
account with no terminal needed: **Read just now** adds a pill for each agent with no terminal
running, **Read 40 min ago** dims those and their popovers say how old the reading is, **Turns
stale** dims them by themselves after 5 s, **Nothing used** removes them and **Forget readings**
leaves only the running agents' pills.

The Agents section's **Cut short by a stop** group shows the question Novadeck opens with soon after
it stopped: **Ask to wake selected** asks about one agent, **Ask to wake several** about up to three,
each with its box. **Wake agent** or **Wake all** starts them; **Leave asleep** and Escape leave
them asleep.

`?demo=` in the address's hash picks the variant: `showcase` (the default, with the
sample agents' plans and artifacts), `plain`, `agents` (its seven projects each with
an agent in a state of its own: waiting, asking, working, and two that finish done and
failed a moment after it opens, for the project switcher), `messages`, `inbox` (the agents
demo with hardcoded Inbox entries of every kind over those its agents make), `welcome` or
`chirp` (a one-off for the runner-skits video "Chirp": a desk of twelve agents at work on the
Canvas, one waiting to run a command; `frontend/demo/src/videos/chirp.ts`) or `babcia` (a one-off
for the video "Babcia": project bar-mleczny's twelve Claude Code, Codex and Antigravity agents
on the Canvas, all working, beside a second project, setlist; its beats are the debug panel's
"Babcia" group, one cue each, fired by a capture plan: 1 three asks (a permission to run
`pnpm test`, a plan, a question with its own pick; 1d an agent's rude ask, told No, then its
polite one), 2 a failed turn, 3 the lead Site API opens
three helpers, 4 a helper's free-text question, whose answer reaches its lead through a message
and the doorbell, 5 a page shown in the pane (the cue selects its agent's window first, as an
open waits for a terminal you're not on), 6 every agent finishes but those waiting on the
person (an open ask, one told No, a failed turn until prompted again, and the helper and its lead
while the helper's answer is on its way); a second press ends whoever works by then. Answered or
told, an agent works until cue 6; `frontend/demo/src/videos/babcia.ts`) or `launch` (a one-off for the
launch walkthrough video: project northwind's ten Claude Code, Codex, Antigravity, OpenCode and Pi agents on the
Canvas, all working, beside a second project, northwind-docs; its beats are the debug panel's
"Launch" group, numbered by the video's beat: 3 a spread of states (an agent asking, one failed, one
done; or each alone), 4 three asks at once (or each alone: a permission, after the three steps
its Inbox sheet lists, a plan, a question with its own pick), 5
the lead Orders API opens three teammates, each briefed by its lead as a message; one asks the
person a question and messages its lead the same one, the lead answers first and the teammate
withdraws its ask; another reports done (a done mark and an Update entry, and the same to its lead as
a message), 6 the page and then the changes (`show { changes }`) or a screenshot of three takes
on a button (6c), a video (6d), a PDF (6e), a 3D model (6f) or a folder (6g) shown in the pane, each cue
selecting Order status page first as Babcia's 5 does, 7 every agent
finishes (each teammate reporting to its lead, which finishes after; whoever waits on the person
stays waiting, and a second press ends whoever is still working), and for the website's /vs pages 8a
one agent asking another by message to review its change, which it answers, 8b an agent showing
its plan in the pane, and 8c a Codex agent asking in Codex's words to run its tests, which once
allowed runs them and reports done (8a and 8c share Search index, so each does nothing once the
other has run), 8e Cart drawer writing a Markdown table mid-turn and working on, which its window
draws as Claude Code boxes it at its width (`screen/claude-markdown.ts`) and Agent Chat as a table,
9a a check passing and a teammate's pull request opening in the Worktrees panel
(its worktrees and their pull requests come with agent worktrees on, as the demo starts; the
lead's three teammates' worktrees head to its branch, so they
hang under it on the team wire, from 5a), and 9b the agents writing files in the Files panel (the
panel and its rail button are there only with `&files=on` or the Launch group's "Files panel on",
as no other beat shows them; `videos/launch-files.ts`); `frontend/demo/src/videos/launch.ts`,
sharing the desk's builders with Babcia and Chirp in `videos/desk.ts`). Every variant's Inbox
lists what its agents wait on, built as the runner's is. In it each
agent carries a transcript, and api-service's worker a brief from its lead, so a row's
sheet shows the context block built from its transcript: the person's last words to the agent
(never another agent's, so the worker its lead briefed shows none), and under them up to three
steps since that edited, ran or failed, each with what came of it (`+4 −2`, a command's last
line, the error). The switcher in the panel's header,
which leaves out `welcome`, `chirp`, `babcia` and `launch`, changes between them without reloading
(pressing the current one boots it again), and the browser tab remembers the last one chosen.
`&turnMs=` sets how long a demo agent's turn works (1500 ms unless given), as a spec does
that must act on the screen before the turn ends.

A dialog Novadeck can't read has "Save for debugging" under it: in the `agents` demo the fifth
agent's chat (its `run_command` dialog, raw as `unrecognized`) and in the `inbox` variant the
Edit row (`unsupported`); the demo writes nothing and says where the runner would have, after
300 ms. The runner writes `dialogs/<time>-<harness>-<kind>-<id>.json` beside its logs (the
desktop app's logs folder, or beside the database for `pnpm dev:web`); see `agents.saveDialog`
in [Backend API](backend-api.md) and "Why a read refuses" in
[Harness adapters](harness-adapters.md).

The search field at the top filters actions by label, hint and group. Groups start folded,
under three sections (Terminals, Agents, App), and the panel remembers which you opened in
this tab. A ↺ beside an action marks one that boots the demo again.

Terminals:

- **Selected terminal:** put the selected terminal in each of its states: starting, asleep (an
  agent with a saved session and no process; a showcase sleeper, once seen for a moment, in Focus or
  in sight in Grid and Canvas, wakes by itself: waking, then its agent resting; one the panel set,
  from here or the gallery, stays asleep), waking (that agent on its way back), loading
  output, another window holding its keyboard (idle, or typing so a key shows the strip's busy
  form; see "Observing a terminal another client controls"), back at the prompt, running a long program, Claude Code, Codex, Antigravity or Nova (a pi the
  runner says is Novadeck's own: its tab, window header, chat and avatar say Nova with Novadeck's mark, and
  the footer's pi account leaves it out; any other agent there makes it the person's again), Nova asleep (its tab, sleep screen and close dialog say nova), a failed
  paste, and each way to end (clean exit, exit code, killed, killed for memory, failed to
  start). Each one that changes the state calls off what the terminal's agent had
  pending, so a finish due later doesn't bring the agent back. "Leads the others" makes the selected terminal
  lead every other live terminal of the session, for the team wire with many workers on
  the rail, in Grid and in Canvas; with "Burst of" first, part of the team scrolls out of view.
  "Leads the next one" moves the next live terminal after the selected one into its team, out of any
  other; done on two terminals that aren't neighbours, it makes two teams, which Grid and
  Canvas wire side by side (on neighbours, the teams chain through the middle one).
- **New terminals:** "Every state at once" adds one terminal per state, named after it, so
  the tabs and the windows in Grid and Canvas show done, replied (unread), failed, working,
  planning, subagents, asking, waiting, paused at its limit (resetting soon, or in 8 days) or at a model's own (weekly Fable), waiting on a wake-up due in minutes or in 7 days, asleep (plain, done, asking),
  waking (plain, asking), ended and the rest side by side. Its agents are of the harness the group's switch chose (see Agent), but for "Nova", which is always a pi. "Asks (MCP)" and
  "Needs a sign-in" are agents with an `ask` open in the Inbox (a
  question, and an action ask), so their "?" and "!" show beside "Working, a side question",
  an agent that works on with a question open. You stay on one that needs permission, and the
  marks land on the others as you look away. Its shell an agent opened and its shell an agent
  exited from keep their handles on their tabs; its other plain shells show none. Also a
  burst of 30, a quick failure, a spawn failure and the terminal limit.
- **Worktrees:** acts on the selected terminal's first worktree in the Worktrees panel, which lists the
  open project's worktrees (every demo seeds a few from its own terminals, in several projects, so
  switching projects switches the list: one in conflict with main, two with each other, one
  merged; the plain demos' storefront also has one with no owner, one just made and one its owner is
  working in; a demo agent that starts a turn gains lines in the first worktree it owns and holds its
  trash button disabled until the turn ends). Every row state in Worktrees replaces the project's
  rows with one in each state a row draws (each glyph, `!` and `?`, draft, open, merged and closed
  pull requests, a bar of 25 checks, an untitled branch with no agent, and pi harness leading a
  team with a nested member on the rail's wire), for checking them side by side; Heads to another
  worktree hangs the selected terminal's worktree under another's (its home and pull request's
  target become that one's branch), to light the wire and fold the team from the gutter. New lines make a worktree at a terminal's first change, its branch brightened as unread;
  Many files changed adds nine files; the conflict actions give the row a `!` whose tooltip says
  what it conflicts with; Work merged empties the row (a worktree with no files stays) and marks it
  ✓, its trash at full strength and counted in the header's Trash N;
  60 merged worktrees piles up safe ones, for Trash N's dialog, whose list scrolls.
  Worktree just made empties it without that, marked ·. Commits main lacks gives a
  worktree with no changed files but two commits main lacks, not read as merged (its trash button asks,
  naming them); Owner in History shows it on the selected terminal's
  bar. Worktree just made and Worktree with changes show the
  two sides of the trash button: closing at once, and the confirm dialog saying what is kept. No owner ends
  the row in "no agent" (click it to show it on the selected terminal's bar). Work with a home reads
  "JIRA-123 ‹ branch"; Untitled worktree names the row by its branch; Untouched a day marks it z. Owner working in it and Owner
  done dim and restore the trash button (hover it for why). Worktrees not read yet empties the panel for 3 s,
  with no count and no empty state, as before the runner first reports the worktrees. Refuse the
  next close shows the refusal above the list. Slow next close holds the next one for 4 s, its row
  dimmed and reading "Being trashed…". Close every worktree closes the selected project's, leaving the list empty with
  what appears there; other projects keep theirs. The demo starts with Agent worktrees on
  (Preferences > Agents); turned off, Worktrees hides until it is on again. New worktree adds another clean worktree to the selected
  terminal's, and the Worktrees toggle in the rail flares the History toggle's dot and ring for a
  moment (close Worktrees first: it shows nothing while Worktrees is open); any first change that makes a
  terminal's worktree flares it too. "Every state in Worktrees"
  gives the session's first four terminals a worktree each. The plain demos' worktrees also carry what the
  rows' safe-to-close standing reads (a failing, a running and a passed check, a draft with none, a
  merged and a closed one that are safe, and docs-site's merged one holding two uncommitted files); New lines,
  Many files and Work merged move those counts too. Commits not pushed gives the worktree 2 commits no
  remote holds, Work with a home toggles its home (again to remove it), Untitled worktree
  takes the work's agent-given title away (again to give it one), Untouched a day dates its last change 26 h back, Uncommitted files 3 uncommitted paths (a merged one then reads unsafe), and Origin
  fetch failing fails the selected terminal's project's fetch for two hours, so the footer's middle
  shows Can't fetch within 20 s (a click on it clears it); Commits main lacks is not merged because a merged one with nothing
  uncommitted is safe, and closes without asking. The demo's
  fetch moves its project's fetch time to now. In the showcase, selecting a row shows its work as a changes item on the terminal's
  bar (see Changes below); in the other demos there is no pane to show it in.
- **Projects and sessions:** mark the selected terminal running, then start a fresh
  session and open Sessions to see the old one count it; make the next folder pick fail; or
  refuse the next move of a terminal to another session, whose toast says why.

Agents:

- **Agent:** verbs on the demo's agents, which have one owner that keeps their status, the
  requests their chats hold and what their screens show in step, as the runner's do. A
  switch at the top of the group, remembered in this tab and shown with each search hit,
  picks the terminal they act on: the selected one; another terminal of its session (added
  in the background when there is none, so you look elsewhere and get the unread mark and
  the notice); or the first terminal of another project, for the switcher's marks. A second
  switch, here and on New terminals, Agent fixtures and Waiting agents, picks what a terminal
  that runs no agent becomes first: Claude Code, Codex or Antigravity. A verb leaves an agent
  already running as it is. Work, Plan mode and Subagents start a turn that works on; Many tool
  calls works through 12 calls, which the chat keeps to a box of its latest 5.
  Needs permission, Asks a question, Plan ready and 3 permissions stop it on
  requests you can answer in the chat or on the screen, which clears the tab and the
  notification. Completes, Replies (no done call), Fails, Interrupted and Ends without reply
  work for 3 s, then end the turn the way asked: Completes calls `done` with a report, so the
  tab marks it done and the Inbox lists the report; Replies, no done call ends with its reply
  and no `done`, so its program name brightens until you look and no row appears; Fails marks
  the tab failed; Interrupted ends with a short reply (no unread mark); Ends without reply
  has none. Background work (2 tasks counted) and Background, uncounted end the
  turn and leave work running; Finishing subagents keeps the agent working until its 2
  subagents finish. Shell running, 3 shells running and Working, 3 shells leave background shells
  under the chat's working line; as the runner does, the demo then makes the terminal's Shells item
  (one per terminal, on its bar, not opened by itself) from the agent's shells, each with sample
  output (`frontend/demo/src/agents/shell-output.ts`) that a running shell goes on printing every
  3 s. The shells' states are one verb each: Shells, one failed (two run, a third exited 1: the
  item's icon gets a red dot, its row is tinted and has "Tell <agent>", which drafts after the
  chat's text when the chat view is on, and says "Not drafted" if the box holds a `!` command, and the chat's shell lines show each one's last line, red
  for the failed one, and open the item at that shell), Shell ended ok, Shell stopped (no exit
  code), Shell output elsewhere (the agent ran it where Novadeck can't read it, as Codex does
  in a terminal of its own), Shell output unreadable (its file is there and can't be read just
  now), Shell just started (it says "No output yet." for 5 s, then that Novadeck can't read it),
  Shell output gone (cleared with its session), Shells, none listed (the status lists an empty
  set, which the runner never keeps an item for, so the item stays to show "has no background
  shells now") and Many shells (ten, in every state, to scroll and unfold). When a later verb
  leaves the agent with no shells at all, the demo takes the Shells item away, as the runner
  does, and an open pane says "The shells are gone." Rest leaves it at its prompt with nothing running or asking; the Inbox entries it wrote (a done report,
  a failed turn) stay. "Every state at once" has Shells, one failed and Many shells.
- **Agent fixtures:** what no turn produces: an unheard agent (of the chosen harness, in
  place of whatever ran, whose hooks say nothing), an agent starting ("Agent starting", of the
  chosen harness, before its prompt shows: its chat says so and holds what is sent), an agent
  held at its startup screen (of the
  chosen harness) or Antigravity at its sign-in screen, before its first session, Claude Code
  bound at its prompt that says it isn't signed in ("Signed out at its prompt"), Codex held
  by its untrusted hooks ("Hooks not trusted") or the chosen harness with Novadeck's hooks off
  in the person's settings ("Hooks off in settings"), and context and limits, with a model's own weekly windows beside the account's ("Fable", "Third-party") or not, or tokens alone, in the tooltip, status and the footer's subscriptions; those set
  only the usage of the selected terminal's agent, so a turn, request or queued prompt stays.
- **Approvals:** "Ask to close selected" has another terminal of the session ask to close the
  selected one, with a reason, and "Ask to lead selected" has it ask to lead the selected one,
  each listed in the Inbox as an approval, answered from its sheet (two presses queue two;
  approving closes the terminal, or makes the asker its lead); "Raise approvals to the dialog"
  raises what waits to the approval modal, as an agent that asks again; "Ask to take selected's worktree" has it ask to take the selected terminal's worktree
  (allowing changes nothing in the demo); "Ask to join selected's team", "Ask to leave
  selected's team" and "Ask to hand its team to selected" raise the cards for `join`, `leave`
  and `hand_lead` (confirming sets the asker's lead in the demo workspace); "Ask for something
  newer" raises the placeholder for an action a newer Novadeck's runner asks about (only Not now,
  which puts it aside); "Withdraw approvals" takes them back.
  "Ask to run a command" queues a command for the selected agent. Its dialog shows the folder,
  command and character and line counts. "Ask to use a linked computer" names studio in the
  dialog and says where to stop access. "Ask to use the computer" asks at once for the selected agent. "Ask without a reason"
  leaves out its words. "Computer request in Inbox" shows the same request in the sheet
  alone. Allow shows the agent with Stop, as "Computer in use" does. "Computer in use with
  stop key" adds the shortcut beside Stop. "Computer in use,
  Stop fails once" lets you retry Stop. "Computer use unavailable" hides the switch under
  Preferences > Agents > Running unless it’s on. "Computer use available" brings it back.
  These actions simulate control and never read or operate the desktop.
- **A newer Novadeck's values:** the placeholders for what a newer runner sends that this build
  doesn't know show nowhere by default, so a visitor to the public demo never meets "update
  Novadeck"; each has an action: the approval above; the Inbox group's "Ask in a shape from a newer
  Novadeck", "Dialog from a newer Novadeck" and "Update from a newer Novadeck" (never marked read);
  "Chat: a newer Novadeck's words" adds a dialog and a quiet note row (text unfolds) to the selected
  agent's chat, and "Back to normal" takes them away; in the `showcase` demo "Items from a newer
  Novadeck" shows a Timeline item (kind `newer`) and scene.usdz (content reason `newer`), each saying
  it needs a newer Novadeck to show; "Asleep, a newer Novadeck's agent" (also in the gallery) is a
  sleeper this build never wakes; and History's "Closed agent of a newer Novadeck" adds a Gift cards
  row saying its agent needs a newer Novadeck to restore.
- **Doorbell** and **Messages:** only in the `messages` variant, on the selected terminal.
  Doorbell puts its idle agent where the doorbell can't ring it (working, a prompt queued,
  shell mode, text in its box, a dialog, asking you, failed, away), which its Messages pane
  says while messages wait for it. "News from a peer" has its latest peer write to it: as it lands, a
  pulse runs along the wire from the peer's tab into its own (in Grid and Canvas, through the
  gutters between their windows), and the peer's row in its Messages list says Unread until the
  person opens it; "News from another project" has `kite@website` write, whose row names it
  by that address; "News from a
  repeated handle" has `foxz` (or `mothz`) write, whose critter is its word's. The variant's
  Messages pane has the rest at rest: the person's entries (an answered ask, an unread tell,
  an open ask with Answer), a thread folded to one line, messages waiting, delivering and
  not delivered, and the critters of agents working (hopping), at rest and gone (dim).
- **Waiting agents:** "Fill the Inbox" has 12 terminals across
  the projects ask for you (questions, permissions, plans), and after 3 s finish with a done
  report or failed, so the Inbox lists every kind: its header counts the 10 that wait, and the
  2 done reports are Updates. It
  adds terminals to the current session if the workspace has too few, without selecting
  them or leaving the Inbox. "Clear waiting agents" rests every agent,
  which answers every request and calls off the finishes still to come, reads every finish and
  the done reports its agents wrote, and withdraws and clears the MCP asks the panel opened
  (those of "Every state at once"), so nothing the agents or the panel made waits. The rows
  of the variant's own, as the `inbox` variant's, stay for the Inbox group's actions. The notices for finishes need the Preferences switch
  "When an agent is done" on.
- **Chat: next send or Stop fails:** arm the next send from a chat to fail as the runner turns it away: a
  draft in the agent's box, its shell mode, too tall a message, no box on screen, or no
  agent running (each with Open terminal), a request waiting (answer it first), or a
  doorbell ringing or a screen not ready (try again in a moment), or no reason given, as
  from an older runner (check the terminal). Arm the next Stop to fail as the runner's does
  when the words queued behind the turn stay in the box (with Open terminal), or when a
  request waits (answer it first).
- **Chat: pictures of recorded prompts:** how the thumbnails of a prompt's images come, for the
  pictures not asked for yet: found (as the demo has them: the content preview's first prompt
  has two, and an image pasted into any demo chat shows as pasted once the prompt is
  recorded), gone (boxes naming each `[Image #N]`), slow (quiet boxes for 6 s) or unreachable
  (the boxes, asked again when the row is drawn again). Click a thumbnail to see it larger.
- **Chat: shipping permits:** the shipping gate's standing permits, which no demo agent is given
  (`agents.detail`'s `permits`). "Permit by words, not used" and "Permit by card, not used" give
  the selected agent one for a merge or a PR, "Permit by words, used" and "Permit by card, used"
  one that was used and stands only for its retry (`Used at … · ends …`). Each shows in the agent's
  chat as an `Allowed` card under the requests, and in the Inbox as an Update entry with the same
  facts (`On your words: "…"` or `You allowed it on its card`, then when it stands until) and one
  Take back, which the demo answers after 300 ms and which resolves the entry. "Next Take back
  fails" makes the next one say it couldn't, on the card and the sheet, with the permit standing;
  "Back to normal" removes the selected agent's permits (`frontend/demo-debug/src/permits.ts`).
- **Chat: nothing to show:** what the selected agent's chat says when it has no items, as the runner's
  facts about its record and screen decide (`emptiness` in `frontend/core`): "Empty, proven" is
  the plain "Nothing said yet. Send a prompt below."; "Transcript not found", "Records
  unreadable" and "Turn with no records" say the conversation isn't showing here and why, with
  a Show terminal button above the agent's screen; "Dialog on its screen" says so and draws a
  dialog the agent put there, live, once, below the log as a view does, its keys on the title's
  line (the panel sets the view slice as the runner would, so the screen isn't drawn twice);
  "Waiting on the screen" is the loading line the chat keeps until the runner has looked at the
  screen. "Back to normal" gives the agent's own conversation back
  (`frontend/demo-debug/src/emptiness.ts`). A demo agent with no transcript of its own is a new
  one, proven empty. The screen counts as something other than idle only after 1.5 s, and a
  transcript with no word from the runner for 10 s counts as lost; the panel sets the facts
  after both.
- **Chat: a handle given again:** a project gives a handle to a new terminal an hour after its
  terminal closes, so chat words from before that name an earlier terminal. "Handle given again"
  gives another terminal of the session its handle just now (its `handleGivenAt`) and adds two
  entries to the selected agent's chat, one dated three hours before and one just after, both
  naming that `@handle`: the old one draws it as plain text, the new one in the handle's hue.
  "Handle back to its first terminal" undoes it (`frontend/demo-debug/src/mentions.ts`).
- **Plan:** only in the `showcase` variant, on the selected terminal's agent (Build Studio or
  the auth agent), for what happens to a plan the person has edited. "Plan in the agent's
  messages" makes it read-only; "Plan file deleted" shows that its file is gone, with the
  edits kept; "Plan folder can't be written" and "Plan too large to save" show their
  message once you type, with Copy my edits and Try saving again; "Plan saves keep
  failing" shows "Not saved yet. Trying again." and, after five failures in a row
  (about 30 s), Retry; "Copying plan edits fails" has the browser refuse the clipboard,
  every copy in the page until "Plan back to normal" or the demo boots again, so with one of
  those faults Copy my edits says Couldn't copy, and closing the plan with Copy my
  edits and close keeps it open, saying its edits couldn't be copied; "Plan back to normal" lets
  saves and copies work again. Specs open the showcase
  with `&planFault=` `transcript`, `gone`, `folder`, `too-large` or `failing`.
- **Video:** only in the `showcase` variant, on the selected terminal's bar. The dev server's
  terminal (`@fox`) already holds walkthrough.webm, a four-second test card with a quiet tone
  (`frontend/demo/src/showcase/clip.ts`; its bytes load only when played), played with the
  pane's own bar. "Show a video" opens it again as a later show; "Show a video that loads
  slowly" reads it in 8 KB parts half a second apart, so the pane says "Loading 24 of 79 KB"
  for about five seconds; "Show a video too large to play" and "Show a video that's gone" and
  "Show a video that can't be read" are the pane's unavailable states; "Show a video whose read
  fails" rejects its first part, as a dropped link to the runner does, so the pane says
  dropped.webm couldn't be loaded; "Show a file the browser can't play" is garbage under a video's name, which the pane says it can't play here;
  "Show a video that may hold secrets" joins the stack unopened until you pick its tab.
  "Show the video again from 0:02" starts walkthrough.webm at 0:02, once, and "Rewrite the video"
  shows it under a new stamp, as if its file was rewritten: the old one plays on under a
  Loading chip, then the new one swaps in at the same time, playing or paused. "Rewrite the
  video, caught mid-write" first shows a half-written file (read a second after it settles,
  unplayable, so the old one plays on), then the render's end 2.5 s later, which swaps in.
- **Audio:** the same variant, the "Audio" group beside "Video". The dev server's terminal
  also holds voiceover.opus, six seconds of a tone that swells and fades (`showcase/recording.ts`;
  its bytes load only when played), played as the whole pane: its name over its waveform,
  which scrubs, and the video's bar below, with no picture.
  The group mirrors Video's: "Show a recording", "...that loads slowly" (four parts, about two
  seconds), "...too large to play" / "...that's gone" / "...that can't be read" (the unavailable
  states), "...whose read fails" (couldn't be loaded), "Show a recording the browser can't
  play" (garbage under a name), "...that may hold
  secrets" (a tab that opens when picked), "Show the recording again from 0:02", "Rewrite the
  recording" and "Rewrite the recording, caught mid-write".
- **PDF:** only in the `showcase` variant, on the selected terminal's bar. The dev server's
  terminal (`@fox`) already holds quarterly-report.pdf, a five-page Letter report written as
  bytes in code (`frontend/demo/src/showcase/pdf.ts`), drawn by the pane's PDF viewer; opening
  a `.pdf` from the Files panel shows the same report. "Show a PDF" shows it again;
  "Show a PDF that loads slowly" reads it in 512-byte parts 0.6 s apart, so the pane says
  "Loading" with its progress for about 3 s; "Show a PDF too large to preview" is the pane's
  unavailable state, "Novadeck previews PDFs up to 128 MB."; "Show a PDF that may hold secrets"
  joins the stack unopened until you pick its tab; "Show a PDF locked with a password" is a one-page PDF locked
  by Ghostscript, which the viewer says "This PDF is locked with a password, which Novadeck doesn't
  open."; "Show a PDF whose read fails" is the pane's "couldn't be loaded", as when the link to the runner
  drops; "Stop the PDF viewer" sends the open PDF's frame to another page, as only a script in it
  could, and the pane says "The PDF viewer stopped."; "Show a file that isn't a PDF" is text under
  a PDF's name, which the viewer says "This file couldn't be read as a PDF."; "Rewrite the PDF"
  shows the report under a new stamp, as if its file was rewritten, read in 512-byte parts 0.3 s
  apart: the old one stays on screen under a Loading chip for about 2 s, then the new one swaps
  in on the page you were on.
- **Web page:** only in the `showcase` variant, on the selected terminal's bar. The pages are
  files in code (`frontend/demo/src/showcase/html-samples.ts`), drawn by the pane's page viewer
  with the files beside them read by name, as the runner reads them: "Show a web page" is
  `strip.html`, a three-panel comic strip on a cream ground, styled by `strip.css` and drawn with
  three SVGs beside it (two as `<img>`, one as a CSS background), with a Show source switch in the
  pane's row; "Show a web page that loads slowly" reads its files 0.7 s apart, the pane blank and
  busy till they are in; "Show a web page whose files are missing" draws plain, with no styles and
  no pictures; "Show a web page with no styles" is a bare heading on white; "Show a web page too
  long to draw" opens on its source under "This page is too long to draw, so its source is shown.";
  "Rewrite the page's stylesheet" writes `strip.css` again with another ground (a new stamp each
  time), and the pane draws the strip again on it; "Stop the page viewer" sends the open page's
  frame to another page, and the pane says "The page viewer stopped.".
- **Markdown document:** only in the `showcase` variant, on the selected terminal's bar. The
  sample is a file in code (`frontend/demo/src/showcase/markdown-samples.ts`), its pictures read by
  the name the file writes, as the runner reads them: "Show a Markdown file with pictures" is
  `sheet.md`, three panels side by side under X1, a sun read by an absolute path, and a picture on
  the web and one not saved, which show their words in a dashed frame; "Show a Markdown file with links" is
  `guide.md`, a contents table over long sections, with links to them, to a web page and to other
  files, and one that opens nothing; "Show a Markdown file whose
  pictures load slowly" reads each 0.9 s apart, its words faint till it's in; "Save the sheet's
  first picture again" writes `X1/load.svg` again with another sky (a new stamp each time), and
  the pane draws that picture again in place.
- **3D model:** only in the `showcase` variant, on the selected terminal's bar. The models are
  bytes made in code (`frontend/demo/src/showcase/model.ts`), drawn by the pane's 3D viewer:
  "Show an STL bracket" is an L-bracket as a CAD loop writes it, 60 × 40 × 40 mm; "Show an
  animated glTF" is an arm read with its `arm.bin` beside it, whose Play swings its boom; "Show an
  OBJ with materials" is a crate coloured by its `crate.mtl`; "Show a PLY scan of points" is a
  dome of coloured points; "Show a model that loads slowly" reads one in 1 KB parts 0.3 s apart;
  "Show a model too large to preview" is the pane's "Novadeck previews 3D models up to 256 MB";
  "Show a model that may hold secrets" joins the stack unopened until you pick its tab; "Show a
  model whose read fails" is the pane's "couldn't be loaded"; "Show a glTF naming a texture
  elsewhere" is drawn without it, under "Not read: https://cdn.example.com/arm-skin.png (an address
  of its own)"; "Show a 3MF spacer" is a tube read from its zip in the millimetres it names; "Show a glTF whose files
  were refused" lists one refused file for each reason; "Show a glTF whose buffer can't be read" is a
  buffer whose read fails; "Show a glTF claiming 4 GB" is refused before three.js allocates it; "Show an
  STL with nothing in it" says there's nothing to draw; "Show a model past what a peek draws" keeps
  its peek a badge; "Show a Draco-compressed glTF" says Novadeck can't read that compression yet
  (the one state the panel can't reach is no WebGL at all);
  "Show a file that isn't a model" says "This isn't a model Novadeck can read."; "Stop the 3D
  viewer" sends the open model's frame to another page, and the pane says "The 3D viewer
  stopped."; "Rewrite the bracket" writes it again 10 mm longer, read in small parts: the old one
  stays in view under a Loading chip, then the new one is drawn from where you were looking.
- **Folder:** only in the `showcase` variant, on the selected terminal's bar. The dev server's
  terminal (`@fox`) already holds `render`, a folder an agent wrote into (`frontend/demo/src/showcase/folders.ts`:
  SVG stills, a JPEG XR tile (`landscape.jxr`), a clip, a PDF, a log, a Markdown note (`notes.md`) and a JSON file (`results.json`), a
  folder inside it, a secret file and folder and a link out), listed as thumbnails, newest first;
  double-clicking a file opens it in its kind's group, Alt+double-click (or "Open as text" in the
  entry's right-click menu) opens `notes.md` or `results.json` on its source with "Show source"
  pressed, Space is a quick look (a still larger, the clip's first frame and length, an icon card
  for the PDF, the log and the secret; ← → step, Enter opens, Space or Escape closes), "Copy path"
  copies an entry's path, and opening a folder from the Files panel (`agents` demo) lists a stand-in.
  Right-click a file or folder in the grid or list, its tab, lone title or single taskbar icon
  for the desktop's file manager action. The Files sidebar tree in the agents demo offers the same
  action and Copy path. Both demos leave the sample paths on screen and open nothing on your computer. A file opened from
  it, while the folder is on the bar, has ‹ and › through the folder's files of its kind (a
  still: ← and → too; ‹ is off on the first still and › on the last, and the log, the only
  text file, has both off) and Show in render, which goes back to the folder with the file selected
  (a still of `old-runs` has "Show in old-runs", which opens that folder inside render). The Folder group:
  "Show a folder" shows it again; "Open a file of the folder" opens the newest still of it as a
  double-click would; "A file lands in the folder" puts a new picture on top (held
  in a pill while the pointer is in the grid); "A file is being written" grows one for about 3 s
  (write cursor and pulse); "Show a folder with nothing in it", "...too large to list whole" and
  "...that may hold secrets" are the pane's other states; "The folder goes away" strikes its tab
  through and says it is gone, with a Close action; "Bring the folder back" undoes it. Every state
  of the path field needs no action: with the `render` pane in focus, Ctrl+L (Cmd+L) turns the
  crumbs into the field with the groups "Shown by agents" (`render` itself), "Agents wrote to,
  outside the project" (three folders, one by an agent of each harness) and, once something has
  been opened, "You opened"; typing `~/re` adds the matches with `render` marked open
  (`frontend/demo/src/showcase/path-field.ts` holds the folders it knows); Enter on `~/Downloads`
  opens a stand-in, and on a name with an extension nothing is there for (`missing.txt`) the
  field shows the reason under itself.
- **Changes:** only in the `showcase` variant, no action needed: the dev server's terminal
  (`@fox`, the third) holds its items on the bar beside those that can't show, thirteen of them
  changes, one in each shape the changes pane draws: an ordinary change in layers (a refactor of
  auth: two commits since main and an edit not committed, with a re-indented file, new,
  changed and removed declarations, imports, a test, a Markdown heading, a small edit and a
  clipped long change, to select, unfold and open), a file renamed with one deleted and one
  added, a change with very long lines, a binary file, a file that may hold secrets, a change
  past what the runner reads (files listed by name, and "This change is too large to show
  here"), a merge of main shown against its first parent, flagged, as on a runner whose git is
  older than 2.38 ("merge, against its first parent"), and one with no changes ("No changes against main"); and a compare of two refs (`change-compare`). Their data is
  `frontend/demo/src/showcase/changes.ts`: each is a small history of file texts
  (`history.ts`, a small git for the demo), from which the layers, their counts and every
  file's hunks and sides are read, as the runner reads them from git, so the facts the pane shows
  are real. Selecting a row in the Worktrees panel shows that terminal's work as one such change
  (a layer of work not committed yet). A file opened is kept read, as the runner keeps it
  (`companions.changeRead`), for as long as the demo runs.
- **Files:** the Files panel shows the current project's files, read one folder at a time as
  folders open, and read again when the panel is shown again or an agent's turn ends in the
  project. The runner has no changes to tell yet, so there the panel is the plain tree. In the
  `agents`, `messages` and `inbox` variants (and the try demo), the Files panel shows the
  storefront project's files with what its agents changed: Moth's work as history, and Moth and Crow writing on
  their own, a file every 3 to 7 s, resting 10 to 20 s between turns, only while their
  terminal's agent works and asks nothing of the person (a permission, question or plan stops
  the writing and its cursor; nothing moves under `?still` or reduced motion). The `plain` and
  `welcome` variants have no Files panel, as their storefront terminals are plain shells (the debug panel's demo, and `?channel=experimental`, add one for the tour's project alone; see the Tour item). "Agent
  writes a file" and "Agent stops writing (Files only)" act on the selected storefront agent
  terminal (Crow otherwise): the row pulses and its cursor moves, or goes; the second only
  clears the cursor, and the agent's turn is ended with the Agent group's states. "Third agent
  edits Checkout.tsx" adds the storefront's third terminal's agent (`owl`) to a row that
  already shows Moth and Crow, folding the chips into "+1". "Agent writes Checkout.tsx" has the
  selected storefront agent write that file at once (see "File preview" below). "Agent creates a file in a folder"
  adds `src/api/payments.ts`: a closed `src/api` opens by itself (a folder opens the first time it comes to hold a change, unless the person closed it) and shows Crow's chip, with `payments.ts` added inside. "A folder can't
  be read", "A folder lists only part" and "The project's files can't be read" make the next
  reads of `src/cart`, of `src/components` and of the root fail, list two files, and fail (the
  panel reads again when it is shown again, so switch panels and back): a muted "Can't read this
  folder" row, a muted "More not shown" row, and a line in place of the tree. "The project's folder
  is empty" and "The project lists only part" make the root hold nothing (the line "This project's
  folder is empty.") or two entries and a "More not shown" row; "Files read normally again"
  ends them all. "Agent makes a folder in its worktree" adds `src/receipts/Receipt.tsx` in a folder
  the project's own reads can't find, as one an agent made in its worktree: it opens with no
  "Can't read this folder" row. Every sample project has a small tree of its own. `node_modules` is the demo's
  empty folder: it opens onto a muted "Empty" row.
  A repository's row wears a git folder icon and, at its end, a branch icon whose name unfolds
  beside it under the pointer (amber where the checkout is off main). Where a repository asks a
  look (main behind origin, commits to push, a catch-up that changed a lockfile), the rail's
  attention dot sits on that branch icon, and a press on it opens its one card (a press on the rest
  of the row folds it, as on any folder); the
  sample project is one repository, so its own mark sits beside the panel's title (a branch icon
  that unfolds "main"). "Checkout is behind, Keep main current off" puts the dot on it (its card
  lists the waiting merges and moves main with Run), "Checkout can't update" makes Run print git's refusal,
  "Checkout is ahead of origin" makes it a push card (with "Checkout is behind main" too: the pull
  first, then the push), "A nested repository has news" puts the dot on `src/api`'s branch icon (and on `src`
  while it is closed), "A nested repository, nothing new", "A nested repository off main", "A nested repository with a
  detached HEAD" and "A nested repository from an older runner" show its quiet, amber (a branch, a
  commit) and nameless branch icons, and "Checkout is up to date" takes all of it away (the panel asks every 20 s
  while shown). A dot stays until it is done, its card opened or not. "Main moves the
  checkout" adds `src/checkout/Receipt.tsx` and removes `src/components/Price.tsx`, which the shown
  panel reads in within those seconds, and leaves a catch-up whose card lists three merges and the
  lockfile's install, and a dot on the Files toggle while the panel is hidden; opening the card
  pulses the files that came in, and closing it marks the catch-up seen.
  A strip of agent chips above the tree lists the agents with work in the project, in the
  session's roster order, each light-able by a click (any number, Escape lets them go; with
  none kept nobody is lit and nothing is dimmed, whatever terminal is selected). The `messages` variant has a squad, as
  Moth leads Crow there: the two share one track, and a click on `@moth` keeps both. A squad
  stands only while its lead has work too (else its workers are solo chips), and an agent in
  two teams sits in the first squad that names it. The `agents`, `inbox` and try demos have no
  team, so their strips are solo chips.
- **File preview:** in the `agents`, `messages` and `inbox` variants, click
  `src/checkout/Checkout.tsx` in the Files panel (or click it under a selected row of the Worktrees
  panel) to open the project window as the file would be once the agents' work merges onto main:
  Moth's and Crow's changes carried onto main's copy (`frontend/demo/src/preview.ts`), each under a
  head naming the agent, a clash at the line that submits the order (the last writer shown, a
  picker on its right), the merge set in the summary line (each agent a toggle, everyone merged
  each time it is opened), and the lines Moth removed folded into "5 lines of main removed". It
  needs agent worktrees on, as the demo starts. The Files group's "Agent writes Checkout.tsx" (and the agents' own writes) grow the
  selected agent's change by a line, pulse it and put the agent's cursor after it, which becomes a
  trail once "Agent stops writing (Files only)" runs; a clash follows the agent that wrote last.
  The File preview group's "Third agent clashes with the others" adds `owl` over the same line (a
  third version in the clash), "A change doesn't apply" a change of `owl`'s to a line main has
  rewritten since (a red box saying so, with Show, and "1 change doesn't apply" in the summary),
  and "Third agent leaves the file preview" takes it away. Lighting an agent in the Files strip
  dims the others' changes in the preview. Two more files are previewed: `src/checkout/OrderSummary.tsx`,
  which main lacks and Moth adds (the whole file as added lines under Moth's head; "Crow adds
  OrderSummary.tsx too" makes a whole-file clash, the last writer shown), and
  `src/checkout/PaymentStep.tsx`: "Crow renames PaymentStep.tsx, moth edits it" puts a note at the
  top of PaymentStep.tsx saying crow renames it to `PaymentForm.tsx` (Open shows that file's
  preview: main's PaymentStep with crow's head "renamed from", crow's edit and Moth's change to
  the old file carried onto it); "Crow's add and rename end" takes both away. Other files and
  projects have no preview, so they open as main's copy.
- **Agent connections:** make the next connect in Preferences fail, refresh the agents, or
  connect Antigravity with the note Preferences shows where its own status line keeps
  Novadeck's out, as on Windows, or opencode with the note for a release too old for Novadeck's
  plugin, or for an opencode 2, which Novadeck doesn't know yet.

App:

- **Inbox:** each action adds one row of its kind to the Inbox, over what the agents wait on,
  waiting from now and in place of the one of its kind already there: a stuck agent, Codex's
  command permission, an unreadable dialog, a held message, a decision with options, a
  detected question, an ask while its agent keeps working, a login request, the 5-hour limit, a usage limit Novadeck can't resume (no switch), a request whose dialog never read, a
  failed turn with no error, a held message whose sender is gone, a plan approval
  (its options in Claude's own words, as the chat's card shows them, the bypass-permissions yes
  armed before it sends; in the agents and Inbox demos it brings its long
  checkout plan, shown again on storefront's terminal 6 as a harness shows the plan it asks
  about; "Plan still loading" keeps that plan's box on Loading, and "Plan not found" shows no
  plan, so the box waits five seconds and the dialog's own words stand in), a failed turn, a free-text ask, a permission
  whose no is a plain no, messages held long behind what keeps the doorbell from an idle
  agent, a heads-up and an agent's done report. "Several asks at once" adds four asks from four
  projects together, so three toasts stack with a "+1 more" pill behind (the page needs focus
  and the Inbox panel closed, and a row from the selected terminal lands quietly, with no toast: with
  storefront's terminal 4 selected you get three toasts and no pill). "Fail the next answer" makes
  the next answer to any row fail (not an update read by seeing it), so its sheet shows why and keeps the row and draft for retry. Ask, Tell and Your reply
  also appear in the terminal's Messages pane, in the conversation You; replies show queued and delivered states.
  "Stale next answer" makes the next answer report that the ask is no longer available,
  keeping the draft. "Ask withdrawn" removes the sample preview ask from the Inbox, as its
  agent's withdrawal does, and keeps its outcome in Messages; "Ask session ended" keeps it as a
  resolved row, tagged Ended, saying so in place of its answers, and so does "Ask replied in
  terminal" (Replied). "Resolved dialogs", "Resolved asks", "Resolved updates" and "Resolved
  Novadeck rows" add the resolved rows of every way a row ends (answered with the words of the
  answer, answered in the terminal, gone unanswered, dismissed, replied, ended, read, released,
  stopped, and trouble the agent worked past or messages delivered), each opening as a
  read-only card in gray; "Seventeen resolved rows" adds all of them at once, to see that the
  list holds only the ten that resolved last. Answering any open row resolves it in place the
  same way. "Next reply not delivered" queues the next reply, then
  shows the delivery failure in its Inbox receipt (on the sheet the Inbox moved on to, with
  Back to it) and Messages history. A box for your own words says when it is over 4,096
  characters, and won't send until it isn't. Pausing messages between agents leaves
  your replies going through. "Usage limit, reset passed" adds the limit Novadeck can't resume, with its
  window reset, offering Continue now. "Browser signed in" adds the note a runner
  tells of a browser that signed in through it: an update of no terminal,
  so no handle and no Show terminal, read once opened. "Command hiding lines" adds a permission whose command
  buries a line under blank lines and spaces; its box counts the lines and marks what draws
  as nothing. "Long command" adds a permission for a 12-line script, every line in a box that
  scrolls. "Pick several, with your own words" adds Claude's question that takes several picks
  and words, on the chat's pages: numbers tick, "Something else…" takes words in place, and the
  Review page sends them. "Plan with a change field" adds Claude Code 2.1.287's plan, whose only
  way back is "Tell Claude what to change": that row is a field that must say what. "Form from
  an MCP server" adds the form an MCP server asks Claude Code to fill in, answered in the card as
  the chat's is (a text, a choice, a number and a yes/no; Submit or Decline); "Form from an MCP
  server, in Codex" adds the one Codex draws, which only its screen tells, shown as its text to
  answer in the terminal. A request's sheet
  is the chat's own card, and its draft (the words in its options, its picks and page, a form's
  entries) stays with its row. Answering any
  row moves the sheet on to the next that needs you (updates skipped) with a one-line receipt,
  and closes it once nothing is left; "Decision with options" is hard to undo, so its first
  press only arms the answer. "A new row
  arrives" adds the next kind not there yet, and "Clear the added rows" takes away the
  hardcoded rows and those added here, leaving what the agents wait on. An added row
  stands alone; one that waits on the person for its agent (a request, an ask, trouble) takes the place of a dialog its agent's
  story shows there, as no real agent shows two; answering an added request for an
  agent that waits takes the agent past it. The group shows in every variant over the
  sample projects, so not in the content showcase.
- **Murmur:** Experimental, so its switch starts off and the demo has it not installed, so none of
  it shows, unless the address names a Murmur state (`&murmur=…`, which also starts the debug
  demo's update channel on experimental, so the boot leaves the switch on) or a debug action shows one
  (each switches it on first; "Switched off" turns it off, where an installed Murmur stays in
  Addons until it is uninstalled). Named in the address, the demo has it installed and on, and
  never offers it; `&murmur=uninstalled`, `unsupported`, `no-device`, `network-down` (the first install fails
  on the network, the second works) or `offered-out` (the offer already shown in three sessions)
  in the address starts it otherwise. The offer is a chip,
  "Name it for me", beside the title of the first terminal whose agent finishes a turn (or the
  selected one, from "Offer the chip now"); in a narrow window or Grid tile it shrinks to its
  icon. Its popover has No thanks and Turn on. Turn on leads to a footer item: a ring and
  "Murmur 42%", and a card above the footer's end with the step, the bar and Cancel (an update's
  download bar stands aside while it shows). The actions
  set Installed, Not installed, Offer the chip now, Installing, Checking this computer (a
  turning ring), Install done ("Terminals name themselves now", then it leaves), Install fails
  (network) (a danger item whose sheet opens once, with Try again and Not now, which only
  hides it), Install ends Not available (the sheet says so, with Details), Next install ends
  Not available, Not available, Not available, files left (Details and Check again by
  Uninstall, no switch) and Not available (software rendering) (no Check again).
- **Feedback:** where the backend has feedback (every demo but the visitor's, and never the
  runner). "Next send fails" makes the next note Not sent, so the card keeps it and the footer's
  button reads "Not sent · Retry". "Next ask fails" makes the next Ask from an agent window's card
  fail, so the card says no agent is running there. "Show the button's word again" clears
  `novadeck.feedback-opened` and boots the demo again, so the button shows "Feedback" as on a new
  install. "A feedback draft from the selected agent" asks the selected terminal's agent to write
  feedback, as the window menu does: it works a moment (after its current turn, if it is in one),
  then its draft, with a path under the home folder to strike, waits in the demo's feedback
  drafts (the `drafts` port a feedback card reads; no card shows them yet). "An unasked feedback
  draft from the selected agent" puts one there at once, as when an agent wrote it on its own.
  The demo's card says version 0.0.219 and the browser's OS.
- **Voice input:** the demo starts with it installed and on, as the try demo shows it, and
  never offers it. `&voice=uninstalled` in the address starts it without, and
  `&voice=failing` starts it without and makes its first install fail. Voice input's setup
  lives in the dictation strip of the terminal the person reached from (the overlay at the
  app's foot where none shows): the offer, the install's progress, the ready note and a
  failure. The actions set:
  - Installed: on; the mic and Ctrl+Shift+M dictate; no offer.
  - Not installed: the mic of an agent's terminal, or Ctrl+Shift+M, opens the offer; typing,
    another terminal or 15 s hides it and the next press offers again.
  - Offer in the strip: opens it at once.
  - Software rendering: the offer quotes small's size and Turn on installs small only.
  - Installing: held at the model, half there, with Cancel.
  - Install, then ready: follows the steps, then says it is ready for a few seconds.
  - Install, turbo too slow: small's model and check follow turbo's.
  - Cancelled at the check: the engine and the model are on disk, never checked; the offer
    says no size, and Addons shows Install and Uninstall.
  - Install fails (network): the failure with Try again, not a decline.
  - Declined: no mic, Ctrl+Shift+M reaches the terminal, and Addons still offers it.

  The install actions press the chord for you, once for the offer and again to turn it on.

- **Startup:** "Hold the splash" keeps it until you press Escape; "Slow attach" counts
  terminals attaching over about 3 s; "Welcome dialog" opens the first-run dialog for
  connecting agents again (no reboot); "App error" makes a view throw as it draws, for the
  crash screen that stands in for the app, whose Reload boots the demo again; "Views fail to
  load" fails every pane view whose code loads lazily (Markdown, plan, data, web page, folder, 3D model,
  PDF), as a chunk that couldn't be fetched: each one open, or opened next, says "Couldn't load
  this view" in its pane, with a Retry that loads it, and the rest of the app carries on;
  "Relay without the viewer frame" stands in for a relay too old to serve this release's frame
  over the tunnel: each PDF, 3D model and web page pane opened next says "This relay needs an
  update" with a Download of its file, until a reload.
- **Agent Chat offer:** where the backend reads conversations (the showcase and agents demos). "Offer Agent Chat" turns Agent Chat off in the saved preferences, clears
  `novadeck.agent-chat-offer-answered` and boots the demo again, as for someone who updated past
  the welcome dialog: a card, Agent Chat, with Turn on and No thanks, rises over the footer's right
  end once an agent's terminal is selected (a shell or no terminal has none), in Focus, Grid and
  Canvas alike. Turn on shows the selected agent as a chat; No thanks, the ×, or Escape from
  inside the card leaves the terminal as it is. Either answers it for good, as does choosing the
  setting in Preferences or finishing the welcome dialog with Agent Chat ticked (unticked, the
  offer waits out that run). The card goes before What's new
  (`?update=whatsNew`), which returns once it is answered.
- **Agent installs:** an agent that isn't installed offers Install in the welcome dialog and in
  Preferences' Agents (which reads "Installing…" while its installer runs), with the command it
  will run, and the demo plays what the runner does: a terminal titled "Install ..."
  that shows the installer and is busy for 2.5 s, then the agent shows installed, is connected,
  and starts in a terminal of its own. "Nothing installed" opens the dialog with Claude Code, Codex
  and Antigravity each offering Install; "Hold next install" keeps the next one running until
  "Finish held install"; "Fail next install" ends the next in a network error in its terminal and
  leaves the agent not installed (nothing starts). The address does the same for a spec:
  `&agentInstall=held` holds the first install, `&agentInstall=fails` fails it.
- **Tour:** the tour is offered once a beat after the welcome dialog closes (`?demo=welcome`,
  on any channel), unless Nova's free model is out of money (`tour.available`, from the
  website's `GET /nova/v1/status`; `&tourModel=spent` plays it, and no offer comes), and again from the footer's Help button (the question mark by Feedback, which
  opens Take the tour), which shows only with Experimental on and the Help menu's switch on:
  choose the panel's "Experimental on" (App > Updates), as a spec does with
  `?channel=experimental`; the demo starts with the Help menu on, and turning it off in
  Preferences' Experimental tab (or About's Help section) takes the Help button away. Nova has no
  switch. The consent runs Nova alone (no choice of agent), starts Pi's download as it opens, and
  says where it stands (Downloading Pi with its MB, or why it failed with Try again, which
  downloads it again), and Start the tour waits for it. The group's "Tour Pi: ..." actions put
  it in each state (Not asked, Downloading (size unknown), Downloading, Ready, Failed; the consent
  shows it live), and the address does it for a spec: `&tourPi=download` plays a download as the
  demo opens, `&tourPi=held` plays it held a few MB in until the spec lets it go (`holdPiDownload` in the specs' `support/backend.ts`), for a spec that reads the download before it ends, `&tourPi=fails` fails it and the offer's own try (Try again plays it). Start the tour opens a "Tour"
  project with one terminal starting `novadeck-nova` on GPT-6.1 Terra at medium effort. "Fail next start" makes the next Start the tour fail as a folder of the
  person's own at `~/.novadeck/tour` does, the consent staying open with why; "Next start:
  no free ticket left" fails it as Nova's model service with no ticket to give does, with its sentence. A spec asks with the address: `&tourStart=fails` and `&tourStart=tickets` (Nova's model service with no free ticket left, its sentence shown) fail the first start.
  The tour's terminal runs a scripted agent (`frontend/demo/src/tour/player.ts`): after a few
  hundred ms it binds, works and names its terminal "Game lead" (as its own describe);
  Antigravity starts working only once the UI rang `brief`. Then the story
  (`frontend/demo/src/tour/story.ts`, as a runner would report it; its files and page
  are made in `tour/content.ts`, loaded only as a story plays, so the website's bundle doesn't
  carry them): the tour's folder is the seed's skeleton game, a neon arena against bots, as the
  runner's seed has it. The lead first asks to run the game's server
  (`backend.approvals.pending` holds a `run` approval from the lead: the app's approval dialog,
  "Run command"; the plain demo has an approvals store of its own for it, and the debug demo
  routes it to the panel's, so `Tour.prepare`'s `page` can be true on both); once allowed, it
  opens a "Game server" terminal (`openedBy` = the lead, no lead of its own) and shows the
  game's `page` item on its own bar, the skeleton arena with its bots. Then it opens two
  builders (terminals with `ledBy` = the lead, on the lead's own harness), "Rules" and "Arena",
  and sends Rules Arena's handle. The builders pitch each other two games each and say what they
  make of the other's (messages between two teammates, never through the lead), and Rules sends
  the lead "Pitches:" with the three they settled, one a line. The lead asks the person in the
  Inbox, "Which game shall we build?", one options ask (a title and a line each), own words
  allowed. With the pick, it sends each builder "Build: ..."; they tell each other what they
  export, each opens its worktree (`rules`, `arena`), changes its seed file (`src/rules.js`,
  `src/arena.js`), shows a `changes` item with its diffs (read by `companions.changeFile`), and
  tells the lead "<Role>: first version in". Once both are in, the lead opens a third teammate,
  "Playtester", which plays a while, tells Rules what's broken and sends the lead
  "Playtester: first version in" with three directions; the lead asks "Where should it go
  next?", sends each builder its part of the answer, and each makes one more change and says
  "<Role>: polished". The lead then tells the playtester to play once more, and it says
  "Playtester: polished". The lead's page item loads afresh as each lands. Without a page (the
  run declined, or `&tourPage=none`) there's no playtester and no second question: the builders
  polish once their first versions are in. Each agent's
  writes are works (the Worktrees panel) and a feed in the Files panel (cursors, pulses, chips),
  by the writer's handle. `Tour.keep` resolves. The Files panel lists the game's files (`vendor/` ignored; the
  tour's feed is added only where the tour is offered, so no other demo shows a Files button:
  `?channel=experimental`, and the debug panel's demo, which has a Files panel in its plain and
  welcome variants too). The Worktrees panel and the Files overlay show in the tour's project
  even with Agent worktrees off (`useWorktreesShown`, `isTourFolder`: `tour`, `tour-2`, ...), and
  only there.
  The panel's actions: "Tour story: answer the pitch (first game)" / "(second game)" /
  "(own words)" answer the lead's pitch as the person would; "Tour story: the lead's team waits
  until nudged" has the next lead name itself and show its page, then wait for `Tour.nudge`
  before it opens its builders; "Tour story: Rules stays quiet until nudged" leaves the next
  Rules idle at its prompt until a nudge, the pitches with it; "Tour story: Arena asks about the
  pickups" has the next Arena ask "What should the pickups do?" while Rules works on, and wait
  for the answer before it polishes, and "Tour story: answer Arena's question (Dash further)"
  answers it; "Tour story: no page (as on a computer without Node or Python)"
  makes the next `Tour.prepare` answer `page: false` (no server, no page, the steps for them left
  out); "Tour story: keeping fails" makes the next `Tour.keep` reject, for the closing card's
  error line and Try again; "Tour agent: exits to its shell" ends the lead's program with its
  shell back (`agentRan`, an idle shell), for the coach "What? It didn't even start."; "Tour agent: stop"
  exits the lead's process (the UI's "Your agent stopped. Ugh. Rude."). "Tour agent: hold at folder trust"
  / "sign-in" / "hooks" hold the next one at that startup screen until "Answer the startup
  screen"; "Tour agent: quiet until nudged" has the next one sit idle at its prompt, no turn
  begun, until `Tour.nudge`, then work and name itself; "Tour agent: ask permission first" has
  the next one raise a permission dialog (an Inbox entry, Unblock) and wait for the person's
  answer before it goes on, and the tour's coach points at its terminal meanwhile. Addresses:
  `&tourScreen=startup|sign-in|hooks` (`&tourScreenMs=<n>` answers the screen after n ms),
  `&tourAgent=quiet|permission`, `&tourStory=off` (stop after the lead names itself),
  `&tourTeam=quiet`, `&tourMate=quiet` (Rules idle), `&tourMate=asks` (Arena's question),
  `&tourAgent=shell`, `&tourPage=none`, `&tourKeep=fails`, `&tourPatienceMs=<n>` (the UI's wait
  before nudging).
  As the agents go, the tour's driver (`frontend/tour/src/driver.ts`, `useTourDriver.ts`)
  plays the story in Canvas, and its stage (`Stage.tsx`, in its own print look, `print.css`)
  marks the page's own elements, `data-tour-look` where to look (a magenta line) and
  `data-tour-click` what to press (a slowly breathing yellow one), each drawn by a mark a little
  way out from the element, and, a second after a mark shows, letters one caption box beside
  them in space no window takes. The tour opens no sidebar panel and moves the camera only to
  bring the window a step is about into view (`travel`, the app's `travel` command): on Canvas
  the camera stays where that window is on screen at a size to read, and otherwise zooms out to
  every window first and then flies in to it; the team step zooms out only where a teammate
  lands out of sight. A step that shows the person something waits for them (`person`): once
  done, it marks its subject to press, or what opens it first (the rail's Inbox or Files button,
  a window whose pane isn't showing), and moves on only when they press in it or click into it
  (a page or a model takes the focus: `useTouch` in `Stage.tsx`, the reducer's `touched` event),
  however long they take; the last step holds 20 s from that press before the closing card (8 s
  on the model, where there is no page). The tour never moves the view again by itself: where
  what a step marks is there but has been out of sight 2.5 s (the person went elsewhere, opened a
  file over it, or is in Zen with the rail hidden), its caption box shows all the same with
  Show me, which takes the same calm way back (`showAgain`), or opens the panel the rail would. A step the agents end holds a while once done
  (`holdMs`: 4 s, the first and the finish, long enough for Nyx to say their lines) from when its caption box is shown (`onCaption`, the
  reducer's `caption` event); a caption that hasn't shown `captionWaitMs` (8 s) after the step
  was done on screen is given up on, and the hold counts from then. Its
  steps (`frontend/tour/src/steps.ts`), spoken by Nyx as each box shows (her takes in `frontend/tour/src/voice/`, the script in `frontend/tour/NARRATION.md`, Narration beside End tour turns her off): "That's your agent. It does the work. I talk."
  (`start`, the lead describes itself); "Your call. What game? Make it a good one." (`ask`, the Inbox's button,
  then the lead's pitch in it, until it is answered); "It wants to run the game. The yes is yours." (`run`, the
  approval's Run command is marked, and the step waits on the person: the lead hires no one
  before they answer, so the approval has the screen to itself); "It hired its own team. One agent per part." (`team`, every teammate there and named); a page step ("Just the kit's showcase for now. Your game replaces it.", `page`, the lead's page tab); "They're talking to each other. No meeting needed."
  (`talk`, once a teammate has written to another teammate, not the lead: the sender's Messages
  tab); "One of them waits on you. The rest keep working." (`mate-ask`, while a teammate's
  question is in the Inbox: the team's windows to look at, the Inbox to press); "See the files blink? That's an agent, writing."
  (`files`, once a teammate's work has changed a file; the cue "Code's going in. Open your Files." marks the
  rail's Files button, and the line comes once the panel is on screen, which is all the step asks);
  "A model, made
  from nothing. Go on. Spin it." (`shape`, the model's tab, in the pane of the teammate that
  showed it); "Every line it wrote. Nothing hidden." (`diff`, the changes tab in the pane of
  the writer, the first teammate whose work has changed a file (code's, where any wrote some), cast by what it did like the rest;
  its window or the box's eye bring the tab; it needs the writer's `changes` item on its bar); "First versions are in. Watch your page change." (`first`, as the first teammate
  tells the lead so); "It plays. Now say what it becomes." (`steer`, the lead's second question in
  the Inbox, where the game goes next, until it is answered); and "Your call's in. Watch it
  grow." (`polish`, as the first teammate says its part of that is built). `first` and `polish`
  wait for the person to look at the page, as the steps that show them something do, but a
  later beat that has come meanwhile takes an untouched one's place (`TourStep.skip`); `files` and
  `diff` wait the same way and are left out once the team has polished, or where every first
  version is in and nothing was written or shown (once the runner has reported the works: a page
  just loaded knows none); "They're finishing it. Almost yours." (`finish`, every teammate polished, at most 8 min); and "A whole team, one game. Go
  play." (`play`, the lead's page, a while, then the closing card: "It's yours now. Don't
  break it."). A teammate's own question outside the `mate-ask` step is no step: while one
  waits in the Inbox the coach says
  "A teammate has a question for you." and points at it (or the Inbox's button) until it is
  answered or dismissed, and no step makes its moves meanwhile (the camera would take the person
  away from the Inbox). The
  UI calls `Tour.keep` itself, once, as the story ends; the card's Keep building only goes back
  to the lead in Focus, and a refused keep shows "Novadeck couldn't keep the project: ..." with
  Try again. A run whose lead's command was declined, or with `page: false`, leaves out the run,
  page and first steps (`files` and `diff` stay: the team writes all the same) and ends on the model ("A whole team, one model. Yours."). While a startup
  screen holds, the coach says "It wants an answer first. From you." with that screen's words under it,
  "What? It didn't even start." (the lead's program ended, its shell back; "A teammate quit." for a teammate's), or "It's asking your
  permission. Read it first." while an agent of the story has an Unblock row waiting in the Inbox. End tour
  sits in the footer; while another project is on screen, a small bar stands in for it. A run
  kept in session storage by a version with other steps is dropped, not followed. The specs
  (`tour.spec.tsx`, `tour-driver.spec.tsx`, `tour-story*.spec.tsx`, with `support/tour.tsx` and
  `support/tour-story.tsx`) read
  the caption from the page itself, as the approval's modal hides the rest from role queries.
- **Boot failures:** each fails the first attempt as the runner would, so a transient one
  retries on its own and the others wait for Retry (an incompatible runner, or a workspace
  a newer Novadeck has used, only for Quit). Each hint carries the error code, so the search
  finds it; `WORKSPACE_TOO_NEW` is what an older Novadeck shows once a newer one has used
  the workspace, and `UNAUTHORIZED/revoked` what a device whose credential was revoked shows.
- **Runner:** lock the terminals with Reconnecting for 5 s; show them Runner offline until
  you toggle it back; or count four crashes, which opens the dialog, puts Restart terminals
  in the footer and fails the selected terminal's session's terminals (Try again or Restart
  terminals clears the count and restarts them, in every session a trip failed).
- **Sandbox:** boot as a desktop app running without Electron's sandbox, for the footer's No
  sandbox chip and its fix command; "No sandbox, no fix" as one with no command to offer;
  and "Sandboxed" back to normal.
- **Screen reader:** boot as a desktop app that says a screen reader runs, or that none does, for
  Preferences > Terminal's Screen reader support on Automatic: the terminal in focus keeps a
  reader's text only while one runs. "As in a browser" boots back to a page nothing tells, which
  offers On and Off alone.
- **Keep awake:** the page always stands in for the desktop app that keeps the computer awake, so
  with Preferences > Agents > Running > Keep awake on, the footer's coffee cup shows before the
  Feedback button. Its menu chooses For 1 hour, For 3 hours or Until you turn it off, or none
  (picking the checked one again). "An agent works" and "No agent works" stand in for the
  runner's word: with no choice the computer is held while one works, the cup quiet throughout;
  a choice holds either way, the cup in the page's ink with its steam breathing. The page's root marks
  what the app was told, as `data-keep-awake`, `-always` and `-until`, and `data-keep-awake-holding`.
- **Window controls:** boot as the macOS desktop app, whose window sets its close, minimise and
  zoom buttons into the page (drawn in the page as stand-ins): the rail and the sidebar run to the
  window's top, their top 52px a strip of the title bar the buttons sit on, and the header heads
  the terminals' column alone; with the sidebar closed the header runs the width, its mark gives
  way to them and its start keeps clear of them, and in Zen they hide and come back while the
  pointer is in the top-left corner, the Focus window's header moving aside for them, and in Grid
  and Canvas a plate in the dock's look holding them. "macOS, full screen" boots with them gone to
  the menu bar, the header starting at its edge. "Windows, in the header" boots as the Windows app,
  its caption buttons 32px tall in the 72px header's top-right corner, as a Windows 11 app's title
  bar: the mark, project and views keep to the header's top, Search and Preferences to its bottom,
  below them; in Zen a strip as tall as the buttons holds them. "Own title bar" boots back to
  a window with its own, as on Linux and in a browser.
- **Agent worktrees:** the setting starts on, as in the app, whatever the page's update channel.
  "Not offered" boots a backend without the setting, so Preferences > Agents has no Agent
  worktrees row and the rail no Worktrees toggle; "Offered" boots back to normal.
- **Project windows:** the App section's group for the desktop app's project windows. "Offered"
  boots with a backend that can open windows; "Not offered" boots one that can't, as a browser, so a
  project's menu has no Open in new window; "A second window, not the first" boots as a window that isn't the app's first, with no
  welcome dialog, Agent Chat offer, voice or Murmur offer or what's-new card. The other windows
  are pretended: "Another window shows the next project" and "Other windows show every other
  project" put the quiet window mark and its "Shown in another window" tooltip on those projects in
  the switcher and the pins bar (a hint only: picking one shows it in this window all the same),
  and a project's right-click menu opens one in a window of its own ("Open in new window", offered
  for every project, the one on screen too); "No other window" clears them. "Another window sends
  this one to the next project" plays the receiving side of a hand-off; "Another window has the
  voice" and "This window has the voice" move the voice (this window rings no ding without it).
  The page's hand-offs to a pretend window go nowhere a page can see, so the demo only notes them
  (`frontend/demo-debug/src/desktop/project-windows.ts`). Specs use `&windows=on` and
  `&windows=extra` and the `projectWindows` handle of `support/backend.ts`.
- **Forges:** the App section's group for the forges (Preferences > Agents > Worktrees and pull requests, and
  the pull request marks in Worktrees). The demo starts with GitHub signed in on github.com, GitLab installed but signed out on
  gitlab.com, and Azure DevOps not installed, offering an install; the storefront's worktrees carry
  a draft, an open, a merged and a closed pull request. "Offered" boots with the forges offered;
  "Not offered" boots a backend without them, so the section is gone. The state actions (GitHub
  signed in with GitLab signed out, All signed in, All signed out, CLI missing, Token refused, Token
  refused with nothing to run, Several hosts) move the rows without a reboot. In the demo, Sign in and Install close Preferences and run in a terminal that plays the
  command, then flips the host to Signed in, or the forge to installed (Install lists the command
  first). The "CI failing", "CI running", "CI passed" and "No CI" actions set how an open pull
  request's checks stand (one is made open where there was none; a pull request that is done has none),
  with its four checks one by one to match; "Review approved", "Changes requested", "Review required"
  and "No review" set where its review stands ("No review" draws no review segment). Every demo pull
  request targets main (`base`); the
  storefront's open ones carry a request for changes (#814), a review still required (#816) and an
  approval (#818). The Worktrees row draws them as the bar under its "#812", a segment per check and
  one for the review.
  The "Pull request" actions (No pull request, draft, open, merged, closed) set the mark on
  the selected terminal's worktree, or the project's first (one is made if it has none): the row's
  name line ends in "#812" tinted by its state (its page opens from the row's actions under the
  pointer), and the work's changes item (in the showcase, select its row) has
  a "#812" chip in its row, which opens the page in the browser.
- **Shell for new terminals:** the App section's group for Preferences > Terminal > Shell
  (`frontend/demo/src/shells.ts`). The demo starts as a runner on Linux or macOS whose system shell
  is zsh, with bash, zsh, fish and PowerShell 7 installed. "Windows shells" lists Command Prompt,
  Windows PowerShell and PowerShell 7 with Command Prompt as the system's, "Only the system shell"
  leaves bash alone, and "Picked shell not installed" picks fish where it's gone, so the row reads
  "fish (not installed)" and says new terminals start the system shell. Specs use
  `onlySystemShell` of `support/backend.ts`.
- **Machines:** the App section's group for the machines a project's terminals run on
  (`frontend/core/src/machines.ts`), each by its runner's id. The demo lists none until it
  runs one of these. With Machines off, the app shows only this machine whatever is
  listed. "One other machine" and "Two other machines" list laptop (this computer) with vps (and
  gpu-box): "+ Terminal" gets a ⌄ beside it, whose menu opens a terminal on laptop or on one of
  them, the shortcut's keys on the row it opens on (the selected terminal's machine). A terminal
  there has a server cut into its icon's corner, in the tab and the window header, and "on vps"
  after its name. "gpu-box can't be reached" greys out its menu row with "can't reach" and dims its
  terminals' icons, their server and "on gpu-box" in the warning ink; "vps needs an update" greys
  vps's row with "needs an update", and its terminals' headers say to update Novadeck on vps. "No
  other machines" leaves "+ Terminal" alone. "Selected runs on vps" and "Selected runs on gpu-box"
  move the selected terminal there (listing the machine where it isn't), for the marks on a
  terminal the demo already has. "vps away, with its projects" has vps out of reach and lists its
  kept projects, api and web, greyed under the switcher's projects ("on vps · can't be reached");
  "vps back" connects it and takes them away. Specs list machines with `listMachines`, and a
  machine's kept projects with `awayProjects`, from `support/backend.ts`.
- **Linked machines > Browsers:** Preferences > Machines > Signed-in devices
  (`architecture/multi-runner-3b-ui.md`) lists every browser signed in, one list across machines,
  each tile lit while connected: "Browsers: two, one this one" (a phone connected now, marked
  "This browser", with its own "This browser" card above, whose Sign out signs the page out, and
  a browser last seen, both through vps), "one never seen" (adds "Not seen yet"), "still asking"
  ("Checking signed-in devices…") and "none" ("No devices signed in."). Sign out asks for confirmation.
  "Browsers: actions fail" simulates an unreachable runner for Sign out, Rename and Direct browser sign-in. Direct browser sign-in makes a made-up link and code
  through a machine's door: "Doors: through vps" (this computer is a desktop app), "Doors: two"
  (a "through" picker of vps or gpu-box), "Doors: still asking" and "Doors: none open" (Direct browser sign-in
  stays hidden until a machine has an address); "Sign-in codes: run out at once" makes the next code say it ran out.
- **Linked machines > Machines on after this window opened:** a window follows the other
  machines only where Machines was on as it started, so one it came on in after offers "Reload to
  see your machines" at the top of Preferences > Machines ("This window"); the reload keeps the
  runner and its terminals. Pressed again, the window follows them again.
- **Linked machines > This computer:** Preferences > Machines > Advanced > Direct access, the desktop's
  listener for other devices (architecture/runner-service.md, "Step 2"). Turning it on with an
  https address (or http on 127.0.0.1 at its port) shows "On. Others open …" and opens laptop's
  door, so Direct browser sign-in can go through it; turning it off shuts the door again. "This
  computer: reachable" and "off" set it so at once; "port taken" shows the failure under
  Direct access; "next turn-on fails" makes the next turn-on or Save end in that failure.
- **Servers:** a Novadeck server's update (`architecture/server-update.md`), on its own page
  (Preferences > Machines > This server, as if this app were served by one) and on vps's row among
  the linked machines. "This server: update available", "up to date", "check failed", "started
  by hand" (no Update now) and "downloading"; "not a server" takes the section away. "vps: update
  available", "prerelease, up to date" and "prerelease available" set vps's; "updating from
  another device" shows its steps with nothing pressed; "away, update available" greys Update
  now and says it works once vps is connected; "away while restarting" says "Not back yet" with
  the journalctl command after 3 minutes away. Update now walks the steps a second or so each,
  restarts the server ("Connecting" on vps's row) and says "Updated to 1.21.4". "Next update:
  fails its check" ends the next one in a failure with Try again, "fails before its version"
  ends it as "Couldn't update", "nothing newer after all" as that, "refused" rejects it at once
  with the server's words, and "never back" leaves vps away, so its row says after 3 minutes
  that it hasn't come back. On the server's own page that is the sign-in screen's Can't reach,
  which says the server is restarting for its update, then the journalctl command after 3
  minutes (`PageGate.test.ts`).
- **Sign-in page:** what a runner's page shows a browser before the app (`frontend/ui/src/page`),
  by its states: Needs sign-in, Signing in, Code refused, Signed out here, Can't reach, and
  Sign-in closed (Machines off there, or full), which offers Try again; and a phone's page over
  the tunnel ("Phone: …"): pair (Scan a QR code signs in), signed out while the computer couldn't be told,
  signed in (the app, whose Preferences > About has This phone with Sign out this phone, which pairs
  again), pairing, code refused, waiting for its computer, signed out,
  can't reach (with Sign out this phone, for a computer gone for good, which pairs again saying
  the computer wasn't told), full, "This relay needs an update" and "Your computer needs an update", whose
  Reloads sign in. In the
  previews the page's gate shows it in place of the demo and its panel: type any code to come
  back (one with "wrong" in it is refused), or reload.
- **Guides:** "Toggle icon guides" draws a dashed box over every icon (`svg.lucide`) and a
  dashed line through its middle, 20 px past each side, both 1 px and half see-through
  (`--icon-guide-color` changes them), for checking how icons line up with their text;
  it stays on through the demo's boots and reloads in this tab.
- **Pane turns:** "Hold panes' turns" keeps every companion pane coming into sight (a view
  switch, a pan, a terminal picked in Focus) on its stand-in, its icon and name, in place of what
  it holds, and every chat a view builds on its terminal's name, until pressed again; panes and
  chats otherwise build one a frame (`frontend/items/src/pane-turns.ts`, `frontend/ui/src/app/chat-turn.tsx`).
  "Sketch panes' pictures" has each pane or chat in sight a second pictured as a sketch of its layout,
  where the desktop app takes a picture of it (`frontend/items/src/pane-pictures.ts`): with turns
  held too, a pane coming back at the size it was pictured, or a chat its view shows again with
  nothing new in its conversation, shows that in place of its name.
- **Portable:** boot again as a portable copy, which never updates itself and is the way to
  install the app that does. Its corner card, the update bar's size and place, comes up by
  itself once per boot and then only from the footer chip, which Escape or × folds it back
  into. "No release known" shows the Portable copy card and the quiet Install Novadeck chip
  (Install when narrow); "Update available" adds a release, so the card reads "Novadeck
  0.0.80 is out" and the chip says Update available with a dot. Install takes four seconds
  here, a download climbing to 100% and then the install, and ends as installed: the card says
  it takes effect after a restart (after a quit and reopen on macOS), fades after a few seconds and leaves Installed on the chip;
  Novadeck never restarts itself. "Install never finishes" holds the Installing card and the
  chip's Installing…. "Newer install exists" and "Install fails" arm the other ends: a card
  saying a newer Novadeck is already installed, or one giving the reason with Try again.
  "Already installed" is a window opened again after installing: no card, the chip reads
  Installed. "Slow app" makes the app take four seconds to say it is portable, to check
  the No sandbox chip does not flash meanwhile. "Installed copy" boots as one. With "No
  sandbox" set under Sandbox, the No sandbox chip stays away on a portable and the card adds
  a line about it. For specs, `?portable=` opens any of these by key (`no-release`, `update`,
  `never`, `newer`, `failed`, `installed`, `slow-app`, `installed-copy`); `&installMs=` sets
  how long an install takes (none by default), and `&update=` adds an update scenario.
- **Uninstall:** boot as a desktop app that offers the About row's Uninstall…, and end the run as
  armed. "Not offered" has no row (a portable copy, or no desktop app); "Homebrew copy" shows the
  brew command with Copy and no button; "Ready, no data folder" has no Keep my projects checkbox, as when the app runs with its own data folder; "Removed" goes through Removing… to Novadeck is
  uninstalled with Quit, and "Removed, leftover" adds the command to copy (the Linux sandbox
  profile when no password prompt was available); "Removal fails" keeps the dialog open with
  the reason; "Fails after terminals ended" ends on a reason telling you to quit and open Novadeck
  again, which every retry repeats, and "Trash refused" fails once on macOS' App Management and
  then succeeds; "Windows uninstaller" reads Continue and ends on Novadeck closing for its
  uninstaller, and "Windows uninstaller fails" ends on the reason. Connect agents in
  Preferences first to see them named in the dialog; Agent connections' "Connect fails" makes a
  disconnect fail before the run. `?uninstall=` opens `unavailable`, `manual`, `removed`, `leftover`,
  `failed`, `stopped`, `trash`, `windows`, `windows-failed` or `no-data` for specs.
- **Updates:** Download counts the floating progress bar above the footer's right end up in
  steps, shows it ready for a few seconds, then fades it; Download, held stops it at 40% to
  look at. Download failed holds the bar at 40% for a moment (a held bar too), or fails one
  already running, and
  drops it with nothing in the footer, as the app tries again by itself (`retrying`). Release
  to fetch shows the Update available chip alone, which opens the release page (nothing opens
  in a browser). Release, needs an administrator shows the Allow updates chip instead
  (Allow when narrow), which stands in for the administrator's step: pressing it starts the
  download. Ready at
  launch offers an update downloaded before this run, which shows nothing, as at a launch.
  Finish restart reloads the demo, as the app comes back on the new version. Experimental on
  and off set the channel, kept across the demo's boots until the page reloads; Preferences' Experimental switch and the IS_EXPERIMENTAL flag
  follow once Preferences is reopened. The switch stays in About for the rest of the run once it
  has been on; at a boot that starts off, tap the version ten times to show it.
  What's new, after an update shows the card of three highlights until it is dismissed; What's
  new, text with markup shows highlights holding `<b>` and `**stars**` as typed; What's new,
  longest highlights fills four highlights to the app's limits, so the list scrolls; Updated,
  no highlights has the app answer after 1.5 s that it has nothing, and no card appears; each
  reboots the demo, as the card is asked for once at launch.
  For specs, `?update=` opens any of these by key (`download`, `held`, `failed`, `available`,
  `allow`, `ready`, `whatsNew`, `whatsNewMarkup`, `whatsNewLong`, `noHighlights`). Both panels and the spec keys come from one record, `frontend/demo-debug/src/desktop/scenarios.ts`.
  Specs also take `?channel=experimental`, an app on the experimental channel, so IS_EXPERIMENTAL is on;
  only specs read it, not `dev:web` or the try demo.

### Visitor build

A clickable, public version of the demo, for a website. `pnpm dev:try` serves its entry
(`apps/try/`) in vite mode `try` (http://127.0.0.1:5190); `pnpm build:try` writes static files to
`apps/try/dist` (the desktop app's own `apps/desktop/dist/` is what it packages), with relative
paths and a hash router, so any static host serves them from any path, and
`pnpm preview:try` serves them on http://127.0.0.1:5191. The [Try
workflow](../.github/workflows/try.yml) deploys a release's build to Cloudflare Pages at
https://try.novadeck.dev, beside the website, so the demo always shows a published
version. Promote to Stable runs it for the release it promotes, so the demo shows what
Download gives people and prereleases never reach it. Run workflow deploys a tag by hand. Quality builds it on every pull request. The
build carries a `_headers` file (`apps/try/src/deploy.ts`, written by `tools/build-kit`):
only novadeck.dev may frame it, nothing of it is indexed, hashed assets are kept for good,
and the posters for five minutes. It carries a `404.html` too, so a file the deploy no longer has
is a 404 rather than the page in its place, which would be kept as the file for good; a person
who mistypes an address is sent on to the demo.

The Try workflow also writes four posters into the build before it deploys it, and
`pnpm poster:try` does the same for a local build: `poster-light-1280.webp`,
`poster-light-2560.webp`, `poster-dark-1280.webp` and `poster-dark-2560.webp`. Each is a
screenshot of `?embed&still` (the desk held at its first frames, Claude Code just begun reading, so the live app picks up where the poster is and the plan arriving is the first thing to move), once the app has booted, in a 1280 × 640 window, captured
at its own pixel density (1280 × 640 and 2560 × 1280 pixels) rather than scaled down, from
`apps/try/scripts/poster.ts`. It needs Playwright's Chromium (`pnpm --filter
@novadeck/try exec playwright install chromium`). novadeck.dev's hero shows the one that
matches the visitor's color scheme and screen until the live demo is ready, so it always
pictures the deployed demo; the posters exist only in `apps/try/dist`. Quality's "Build (try)"
captures them too. Run workflow can deploy only releases made since the posters. The
poster run first boots the demo alone three times on a CPU four times slower and fails when
the median is above 8 seconds from the address to Claude Code's terminal drawn (about 2 s
now, as main's; the website gives up at 15). The build fails over its budgets
(`tools/build-kit/src/bundle-checks.ts`, with the numbers in `apps/try/vite.config.ts`): what the page loads first, its scripts and styles gzipped and
every woff2 font they declare, 1,300 kB, and the demo with its terminal emulator, which
loads with the connection, 195 kB.

The hero's terminals are real terminal cells, as the desktop app draws them: the theme's
ANSI palette, boxes in box-drawing characters, text wrapped at the column count. Where xterm
draws with the DOM (Canvas, and browsers without hardware WebGL 2) its box sides show a gap
between rows. A program running in front, as the dev server, draws no prompt under its
output: what is typed shows on a bare line, and it runs no command. The terminal with focus
anywhere in it keeps a screen reader's tree and live region (`screenReaderMode`), and only
that one, so the terminals that go on printing out of focus don't talk over it; a key typed
writes the key alone, which it takes as the key's echo.

Setting it up takes a Cloudflare Pages project named `novadeck-try`, made in the dashboard
(Workers & Pages, Create, Pages, Upload assets) with production branch `main`: wrangler's
`pages project create`, run by an agent, makes a Workers project instead. Add
try.novadeck.dev to it as a custom domain, with the `try` CNAME to `novadeck-try.pages.dev`
it asks for at the domain's DNS host; put an API token with Cloudflare Pages: Edit in the
repository secret `CLOUDFLARE_API_TOKEN` and the account ID in the repository variable
`CLOUDFLARE_ACCOUNT_ID`. Until both are set the workflow deploys nothing and says so; with
only one it fails. Only releases cut with this setup can be deployed, rolled back to
included.

It runs the agents demo's storefront and its other projects as fixtures, with no debug
panel, chat view, voice, murmur, agent connections, notices or updates, and no Welcome
dialog; `frontend/demo/src/visitor/` lists the backend's fields one by one, so nothing added to
the agents demo reaches the page unasked. The desk is never still: Claude Code reads for
five seconds before it asks for its plan to be reviewed (`visitor/story.ts`), the dev server
logs a hot update every 14 seconds and the tests rerun every 23, and Codex, reviewing, has
subagents look into something for a few seconds now and then (`visitor/ambient.ts`). None
of that asks for the visitor or marks a tab, it waits while the page is hidden, and where
the visitor asked for less motion there is none of it and the plan waits from the start. A strip above the header says the agents are
simulated and links to the download (`app/Visitor.tsx`); under 760 px wide a panel pointing
to a desktop browser replaces the app, whose UI unmounts behind it and comes back on
widening. Typing into a shell answers as a simulated one (`mockReply`). A page loaded
before a deploy reloads once when a view it loads later is gone from the host.

Another page frames it at `https://try.novadeck.dev/?embed` (the query string, before any
hash), as the website's hero does. Framed, the app shows neither the strip nor the narrow
window's panel, since the page around it says what it is and decides what a phone gets; it
lays out at the frame's own size, so a page scales a desktop-sized frame rather than
shrinking it; it keeps its address in memory, adding nothing to the framing page's Back
button; and it takes no focus until the person uses it. Its links then carry plain paths
the static host doesn't serve, so a link opened in a new tab from the frame finds nothing;
a click works as anywhere. Once the app is in view (the backend connected, the workspace
mounted and the boot splash lifted) it posts `{ type: "novadeck:ready" }` to its parent
window, once per page load, with target origin `*`: the frame's `load` event fires for an
error page too, so this is how the page tells a booted app from a failed load. The message
carries nothing sensitive; the page checks its origin and source. `?embed` means nothing
outside the visitor build.

A framed app takes no wheel until the visitor engages it: the wheel is kept from every part
of the app, so no canvas pans or zooms, but never cancelled, so the browser scrolls the page
around the frame with it, at the visitor's own pace (a terminal with history above can still
take an upward scroll first, as any scrollable box would). The app has the wheel for the rest
of the page load once the visitor presses in it, or the page posts `{ type:
"novadeck:engaged" }`, which the app accepts only from its parent window. The first click
that completes in the app is told to the page once, as `{ type: "novadeck:clicked" }`,
posted right after the app's own handlers have had it (a tap counts), so the page can
engage then without the click landing elsewhere; it is not sent once the page has engaged
the app. An app that is not framed has the wheel from the start and says nothing. `?still`
holds the desk at its first frames: nothing moves on its own and the plan never comes.

## Repository map

This is a TypeScript monorepo using pnpm workspaces and Turborepo. `apps/` holds what
ships or deploys: the desktop app, the visitor build, the content preview and the mobile app; `frontend/`
the UI, split into packages (the model, the two backend adapters, the terminal views, the
specs and the test kit); `backend/` the runner, the relay and the tour's runner side; `contract/` the protocol and
the runner client; `engines/` holds the native inference engines Novadeck downloads once
installed, and the build they share; `harnesses/` holds the agent harness adapters and the
contract they share; `libraries/` holds the mechanics that never import app code (see
[libraries/README.md](../libraries/README.md)); `tools/` holds the apps' build helpers and the
atlas.

| Package                   | Responsibility                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `frontend/ui`             | React frontend built with Vite, Tailwind CSS, and Lucide icons.                            |
| `frontend/core`           | The UI's model: types, reducer, stores, and the port to a backend.                         |
| `frontend/toolkit`        | The controls every feature draws with: Ark UI wrappers, shared recipes, the sidebar item.  |
| `frontend/items`          | The items package: kinds, store, taskbar, peek, plan editor, messages, bar drag and homes. |
| `frontend/chat`           | The chat view: transcript, requests and composer, with the chat's own store and commands.  |
| `frontend/requests`       | An agent's request drawn and answered: the card, one menu, pages, form and detail.         |
| `frontend/tour`           | The onboarding tour: consent, run, steps, and its own look over the workspace.             |
| `frontend/runner-adapter` | The UI's backend for a runner, over a WebSocket or the desktop app.                        |
| `frontend/terminal-views` | The xterm mount both backends draw terminals with.                                         |
| `frontend/demo`           | The demo backend: a scripted workspace and simulated terminals.                            |
| `frontend/demo-debug`     | The demo's debug panel and rehearsals.                                                     |
| `frontend/test-kit`       | The frontend's test helpers: a jsdom render, the port contract suite, test phase timing.   |
| `frontend/specs`          | Behaviour specs and integration tests: the whole app over the demo, in a browser or jsdom. |
| `frontend/chat-contract`  | The chat's contract test: recorded harness transcripts through to the rendered chat.       |
| `apps/desktop`            | Electron host that starts the runner and loads the packaged UI.                            |
| `apps/try`                | The visitor build of the demo, which the website embeds.                                   |
| `apps/previews`           | The content preview: the demo with its debug panel.                                        |
| `apps/mobile`             | The mobile shell pairs a phone with one pool and opens it on Android and iOS.              |
| `backend/runner`          | The runner: shells and metadata, served over WebSocket or port.                            |
| `backend/relay`           | Rust relay for agents' Novadeck MCP server and hooks.                                      |
| `backend/tour`            | The tour on the runner's side: its folder and repo, seed project, agents' launch, briefs.  |
| `contract/protocol`       | Shared Zod contracts the runner and its clients agree on.                                  |
| `contract/runner-client`  | The `connectRunner` client UIs reach a runner with.                                        |
| `engines/whisper`         | Voice engine: whisper.cpp built for download (`build:engine`).                             |
| `engines/murmur`          | Murmur engine: llama.cpp built for download (`build:engine`).                              |
| `engines/ggml-build`      | The engine build both of those share.                                                      |
| `harnesses/core`          | The harness adapters' contract and the helpers they share.                                 |
| `harnesses/claude`        | The Claude Code adapter: hooks, transcripts, dialogs, input box.                           |
| `harnesses/codex`         | The Codex adapter, same shape.                                                             |
| `harnesses/agy`           | The Antigravity adapter, same shape.                                                       |
| `harnesses/opencode`      | The opencode adapter: the plugin its shim loads per launch, transcripts, dialogs, box.     |
| `harnesses/pi`            | The pi adapter: the extension its shim loads per launch, session files, dialogs, box.      |
| `harnesses/nova`          | Nova on the pi adapter: its pin, launcher, `nova` word and free model.                     |
| `libraries/emulator`      | The terminal emulator: xterm.js pinned and patched, the character-width rule, helpers.     |
| `libraries/terminal`      | Hosting terminals: a pty, a headless screen, a resumable stream, the browser view.         |
| `libraries/tui-input`     | Typing into a full-screen program and checking that the text landed.                       |
| `libraries/viewers`       | Content viewers behind one contract: code, image, markdown and web pages.                  |
| `libraries/wire`          | RPC calls and streams between processes over a WebSocket or a MessagePort.                 |
| `libraries/sandbox`       | An isolated environment for tests and benchmarks that run real shells and programs.        |
| `libraries/log`           | Structured, privacy-first log files: the line, the rotating file, the redactor.            |
| `libraries/secrets`       | Finding secrets in terminal text by their shape, and masking them.                         |
| `libraries/forges`        | A branch's pull request on GitHub, GitLab or Azure DevOps, with the forge CLI's token.     |
| `tools/build-kit`         | The apps' Vite helpers: CSP sources, hosting headers, noindex, fonts, bundle checks.       |
| `tools/atlas`             | Dev-only code map: `pnpm atlas`; agent briefs: `pnpm -s atlas:brief`.                      |
| `scripts`                 | Repository checks and automation.                                                          |
| `docs`                    | Docs for people who use Novadeck: the guide and the reference, and the README's images.    |
| `dev-docs`                | Docs for contributors and their agents: setup, testing, releases and the designs.          |

Each package says in its `package.json` whether its tests can tell one system from another:

```json
"novadeck": { "platform": "system" }
```

`system` when its code or tests touch the operating system: processes, a PTY, signals,
native modules, Electron's main process, or shell and filesystem behavior that differs by
system; `neutral` when its tests can't come out differently on Linux, Windows and macOS,
including through what it depends on. CI runs a `neutral` package's tests on Linux alone, even
when a `system` package it depends on changed, and reads a missing or misspelled declaration as
`system`. The fence below sees only a package's own imports; the nightly full run on every
system covers what it can't see.
`scripts/workspace/platform.test.ts` fails on a package without one, and the lint fence
(`scripts/workspace/fence.ts`, an oxlint plugin) refuses in a `neutral` package what would
make it `system`: `child_process`, `os` (but for `tmpdir`), `net`, `tty`, Electron,
node-pty, koffi, the sandbox, a library's `/pty`, `/host`, `/shell`, `/electron` and
`/browser/host`, and `process.platform`, `arch` and `kill`. A type alone is erased, so it's
allowed. Some packages are `system` for what no import shows, and say why below; when
unsure, declare `system`. `pnpm new:library` starts a library as `system`.

| `system` without an import that says so | Why                                                                        |
| --------------------------------------- | -------------------------------------------------------------------------- |
| `engines/whisper`, `engines/murmur`     | Native engines, built for each system.                                     |
| `frontend/chat-contract`                | It runs the harnesses' decoders, whose code reads `process.platform`.      |
| `libraries/emulator`                    | It parses each system's own PTY output, which differs (Windows' ConPTY).   |
| `libraries/viewers`                     | Its host side drives Electron's main process, through objects it is given. |
| `frontend/terminal-views`               | Its specs draw with WebGL and the system's fonts in a real Chromium.       |
| `frontend/specs`                        | Its browser specs choose keyboard chords by `navigator.platform`.          |

CI runs a package's tests when the package, or one it depends on, changed. A test that reads
files by path past its own package can't be seen that way, so the lint rule `novadeck/reach`
(`scripts/workspace/reach.ts`) refuses a path a package builds from its own place that lands in
a package it doesn't depend on, in prose outside every package, or in a folder whose
`ci-scope.json` narrows it (below). Declare such a dependency, or list the path, relative to
the root, under `reads`, and CI runs the package's tests when anything there changes:

```json
"novadeck": { "platform": "neutral", "reads": ["backend/runner/src/terminals/handles.ts"] }
```

A test that finds what it reads as it runs (`readdirSync(join(root, folder))`) can't be
followed: its package lists the folders under `reads`, and the file turns the rule off with a
comment that says what it reads (`scripts/workspace/reach.test.ts` holds both to that).

A change outside every package runs everything, but for prose (`*.md`), which reaches only the
packages that read it, and a folder with a `ci-scope.json` of its own:

```json
{ "reaches": "repository", "why": "Only the ratchet's own test reads it." }
```

`repository` means a change there reaches only the repository's own tests, on Linux: the
folder runs in CI's Linux jobs or as a developer's tool. `scripts/workspace/scopes.test.ts`
refuses one where a workflow job off Linux names the folder, where an unscoped folder imports
it, and in `.github/`, `scripts/e2e`, `scripts/package`, `scripts/install`, `scripts/ci` and
`scripts/workspace`. The nightly full run covers every system for what a pull request skips.

Build an engine locally with `pnpm --filter @novadeck/whisper build:engine` or
`pnpm --filter @novadeck/murmur build:engine`; the archive and `engine.json` land in
the package's `dist/`.

The UI runs real shells through the runner. Projects, sessions and their terminals
live in the runner's SQLite metadata, and each session saves its terminals' order and
layouts there too; preferences (the light, dark or system mode among
them) and sidebar settings are stored locally. Unit tests
and behaviour specs run on the demo adapter's sample data instead.

See the [terminal backend plan](backend-plan.md) for the proposed runner
architecture and typed API.

The standalone backend now supports authenticated, real terminal processes and
persistent project/session metadata. The Electron host runs it in a utility process,
but the interface above is **not connected yet** and still uses mock data. See the
[backend API guide](backend-api.md) for configuration, client examples, and
backend-only tests.

### Working on the UI

The UI is split into packages: `frontend/core`, `frontend/ui`, `frontend/toolkit`,
`frontend/items`, `frontend/chat`, `frontend/requests`, `frontend/tour`, `frontend/runner-adapter`, `frontend/terminal-views`, `frontend/demo`, `frontend/demo-debug`, `frontend/test-kit`,
`frontend/specs` and `frontend/chat-contract`, and the apps `apps/desktop`, `apps/try` and `apps/previews`. `frontend/ui`
holds the page's layers, each a folder of its `src/`; the rest are packages of their own. In
the table a path that starts with `frontend/` or `apps/` is a package, and any other is a
folder of `frontend/ui/src/`:

| Location                                                        | What belongs here                                                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `app/`                                                          | Composition root: router, provider, backend selection, and the page sections.                                                  |
| `app/ui-store.ts`                                               | The UI store: route, preferences, shell, rename, move (`moving`, `moveAsk`, `moved`), switcher, and its subscriptions.         |
| `app/selectors.ts`                                              | Pure reads over the stores that sections, commands, and keys share.                                                            |
| `app/commands/`                                                 | Commands, key commands, and the navigator: plain functions over both stores.                                                   |
| `app/controller/`                                               | React glue: context, selector hook, route sync, keyboard dispatcher, effects.                                                  |
| `frontend/demo/src/`                                            | The demo adapter for the website, tests and specs: sample projects, the backend and its variants.                              |
| `frontend/demo/src/agents/`                                     | Its agents: turns, conversations, the requests they make, and their transcripts.                                               |
| `frontend/demo/src/terminals/`                                  | Its simulated terminals: the engine and the screens they draw through.                                                         |
| `frontend/demo/src/screen/`                                     | What a terminal's screen writes as terminal output, and the keys read back from it.                                            |
| `frontend/demo/src/inbox/`                                      | The Inbox's hardcoded rows and the transcripts behind the Inbox demo's sheets.                                                 |
| `frontend/demo/src/addons/`                                     | Pretend voice input and murmur addons.                                                                                         |
| `frontend/demo/src/showcase/`                                   | The showcase demo the content preview opens: sample agents' plans, artifacts, and their simulated work.                        |
| `frontend/demo/src/videos/`                                     | One-off demos for videos: Chirp, Babcia and Launch.                                                                            |
| `frontend/demo/src/visitor/`                                    | The try demo a visitor plays with on the website.                                                                              |
| `frontend/runner-adapter/src/`                                  | The runner adapter: connection, terminals, sessions, companions, agents, addons and the desktop app's bridge.                  |
| `frontend/terminal-views/src/`                                  | The xterm mount both adapters draw terminals with: theme, WebGL pool, links, styles.                                           |
| `frontend/core/src/`                                            | Pure domain: types, reducer, store, seed and the backend port, then its domain folders (below).                                |
| `frontend/core/src/items.ts`                                    | Items, their content, the `companions` port, and the plan note format.                                                         |
| `frontend/core/src/items/companion-bar.ts`                      | A bar as the person arranged it: order, hidden plans and Messages, the open tab.                                               |
| `frontend/core/src/messages.ts`                                 | The contract for agents' messages: threads, states, the pause, and a tab's count.                                              |
| `frontend/core/src/conversation.ts`                             | The contract for an agent's conversation: transcript items, requests, the port.                                                |
| `frontend/core/src/inbox.ts`                                    | The contract for the Inbox: rows by source, their type, how they ended, answers, the port.                                     |
| `frontend/core/src/files.ts`                                    | The contract for the Files panel: a project's folders, listed one at a time, and what its agents changed.                      |
| `frontend/core/src/conversation/picks.ts`                       | What the person has picked and written for a dialog's questions, and the answer it makes.                                      |
| `frontend/core/src/conversation/turns.ts`                       | A conversation grouped into blocks, the turn's status.                                                                         |
| `frontend/core/src/roster.ts`                                   | A session's terminals and undocked windows, laid out as tiles, their order and status.                                         |
| `frontend/core/src/layout/workspace-layout.ts`                  | Where each terminal sits and how big it is in each view.                                                                       |
| `terminals/`                                                    | Terminal frame, tabs, rename state, and the recent-terminal switcher.                                                          |
| `frontend/items/src/`                                           | Items: `store/`, `bar/` (taskbar, peek, drag), `registry.ts`, `kinds/<kind>/` (one folder per kind), `document/` and `homes/`. |
| `frontend/items/src/bar/drag-session.ts`                        | What's dragged off a taskbar, the views' drop spaces, and the windows it's over.                                               |
| `frontend/chat/src/`                                            | The agent's chat: its blocks, tool rows, requests and the composer, and the chat's own store (`state.ts`) and commands.        |
| `frontend/requests/src/`                                        | An agent's request drawn and answered (`RequestCard`, `RequestDialog`, `Menu`, `Detail`, forms), and `requests.css`.           |
| `frontend/tour/src/`                                            | The onboarding tour: consent, start, driver, steps and signals, `TourProvider` (handed a `TourHost`), and `tour.css`.          |
| `layouts/canvas/`, `grid/`, `focus/`                            | View adapters and colocated library styles.                                                                                    |
| `layouts/` (top level)                                          | Helpers shared by views: view transitions, background gestures, visibility.                                                    |
| `inbox/`                                                        | The Inbox: what agents ask of the person, its sidebar rows and the sheet that answers.                                         |
| `shell/`                                                        | Header, rail, panels, zen dock, sidebar, and shell state transitions.                                                          |
| `sidebar/`, `projects/`, `preferences/`, `search/`              | Feature components.                                                                                                            |
| `interaction/`                                                  | Shortcut records, the keymap, and shared DOM focus/overlay contracts.                                                          |
| `frontend/toolkit/src/`                                         | Reusable controls, direct Ark UI imports, their recipes, the sidebar item and `Markdown`.                                      |
| `frontend/toolkit/src/drag-pull.ts`                             | The pull-out drag (`PullOut`, a dnd-kit modifier): holds an item in its list until pulled free; a list may stiffen its feel.   |
| `test/`                                                         | The command harness: the real stores, navigator and commands, for tests.                                                       |
| `frontend/test-kit/src/`                                        | A jsdom render helper, the port contract suite, and test phase timing.                                                         |
| `assets/`                                                       | Static files referenced from CSS.                                                                                              |
| `theme/`                                                        | Tailwind's layout-only theme, token defaults, Coolant and Phosphor, `apply.ts`.                                                |
| `styles.css`                                                    | The cascade order, every recipe, theme and vendor sheet in its layer, Tailwind sources.                                        |
| `frontend/specs/src/`                                           | Behaviour specs for the whole UI in domain folders, and the spec backend over the demo.                                        |
| `entries/start.tsx`                                             | How every app starts: applies the theme, renders the app it is given.                                                          |
| `apps/try/src/`, `apps/previews/src/`, `apps/desktop/renderer/` | Each app's pages and entry: it picks its backend and renders `App` with `start`. The desktop app's `src/` is its main process. |

Imports point down the layers. The core, `frontend/core`, imports nothing else: no UI layer,
no React, and among packages only the protocol's data-only entries (`/harnesses`, `/pages`,
`/text`, `/sounds`, and `/release-notes` for its types alone), which
`frontend/core/src/architecture.test.ts` checks. Everything outside it reaches it as
`@novadeck/core/*`, the package's exports; inside it files import one another by relative
path. Its hubs sit at the top of `src/`; the rest is in domain folders: `agents/`, `inbox/`,
`conversation/`, `items/`, `terminals/`, `desktop/`, `addons/`, `feedback/` and `layout/`.
`theme/` imports nothing but itself and the core's types; every layer that
composes the page may use it, though no backend does (the entries hand them the page's
theme), and [dev-docs/theming.md](theming.md) is its contract with components.
Each backend adapter, `frontend/runner-adapter` and `frontend/demo`, builds only on the core
and `frontend/terminal-views`, never on the app's chrome; the package graph holds that, as a
package imports only what its `package.json` declares. The demo's debug panel is a package
of its own, `frontend/demo-debug`, the one with React and Lucide. `interaction/` builds on
the core and imports no packages;
features add `frontend/toolkit`; `layouts/` may use
`terminals/`; the items package, which holds the companion pane, is a package of its own, `frontend/items`, built on the
core, the toolkit and the viewers and never on the UI, which composes it, as it does the chat, another package, `frontend/chat`, built on the core and the toolkit and never on the UI or the items package, which draws its requests with `frontend/requests`, a package built on the core and the toolkit and never on the chat, the UI or the items package, whose card the Inbox's sheets draw too; no feature
(`inbox/`, `preferences/`, `projects/`,
`search/`, `sidebar/` or `voice/`) imports another, only the base and itself, and none reaches the
chat or the items package; `shell/` may use `layouts/`, `projects/`,
and `inbox/`. `app/` composes every feature layer, `inbox/` among them.
Only an app imports a backend adapter, each its own: `apps/desktop` takes the runner adapter,
`apps/try` the demo, and `apps/previews` the demo with its debug panel (tests and specs may
import the demo's spec entry). Each starts the UI through `entries/start.tsx`. `app/commands/`
has no direct React or package imports, though
routing still loads React Router at runtime: it builds on the core,
`interaction/keymap.ts`, the UI store, routing, selectors,
the Canvas handle type in `layouts/canvas/types.ts`, and the pure state modules
of `shell/` and `terminals/` (unread finishes among them), the item store and the chat's store among them. Vendor
libraries stay in their adapters: XYFlow in `layouts/canvas/`, Allotment in `shell/`, dnd kit
in `terminals/`, Grid's tiles (`layouts/grid/Grid.tsx`) and `frontend/toolkit`'s pull-out drag, Ark UI in
`frontend/toolkit`, React Router in `app/` and `shell/`, and React DOM in
`layouts/transition.ts` and `entries/start.tsx`; and the runner client and
the emulator's view in `frontend/runner-adapter/`, the demo's terminals
(`frontend/demo/src/terminals/`, `frontend/demo/src/screen/`) and `frontend/terminal-views/`,
which both adapters draw their
terminals with and which imports only the core and libraries; no
backend reads `theme/`, as the entries hand it the page's theme. Other packages are denied
unless the test lists them: React and Lucide are allowed in every layer above that takes
packages, and test code may use any package but one the test gives other
owners. `test/` may import
the core and what the command harness runs: `app/commands/`, the UI
store, routing, and the Canvas handle type. Hooks declare named contracts instead of
`ReturnType<typeof useHook>`. `frontend/ui/src/architecture.test.ts` enforces these rules and
fails for a source file that belongs to no layer.

Navigation uses React Router with hash URLs in both the browser and Electron,
so links work with the packaged `file://` UI and static hosting. For example:

```text
#/projects/storefront/sessions/initial/canvas?terminal=05&panel=sessions
```

The path selects a project, workspace session, and view. Query parameters select
the terminal, sidebar panel, and dialog (`dialog=search` or `dialog=preferences`);
Preferences also takes `section=` a page's id (`agents`, `appearance`, `terminal`,
`notifications`, `addons`, `machines`, `shortcuts`, `about`, `experimental`); the former `general` opens
Notifications, and an unknown name, or a page the backend has none of, opens Appearance. With no
`section=`, it opens Agents where the backend has that page, else Appearance. Back and Forward restore navigation
without discarding terminal drafts or output. Sidebar visibility, search text,
canvas gestures, and other temporary controls stay out of the URL.

Demo sessions use the stable ID `initial`; with the runner, projects, sessions,
and terminals use UUIDs the UI generates, so links survive a reload. A link to a
session that no longer exists falls back to that project's available session.
Unknown routes, missing terminals, and disabled views are replaced with a valid URL.

The page renders from two synchronous stores, and from a third where a backend has
companions; the backend also keeps small stores of its own, such as `telemetry`. The
workspace store in `frontend/core/src/store.ts` holds the model: every session's
roster of terminals and undocked windows, layout, navigation memory, its companion items
as the backend reports them, and how the person arranged each bar (`frontend/core/src/items/companion-bar.ts`),
changed through one pure reducer. The UI store in `app/ui-store.ts`
holds what the model does not own: the current route, preferences, the shell
state from `shell/shell-state.ts`, the rename in progress, the terminal being moved to another session (`moving`, while the person
picks where), a teammate's move waiting for an answer (`moveAsk`) and the last move told by a toast
(`moved`), the recent-terminal
switcher and each session's most-recent order, the new-terminal highlight, whether the
page has focus, and the terminals whose agent finished unseen (`terminals/unread-state.ts`,
kept by `watchFinishes`, which also asks the backend's `notices` for a notification; `watchMoving` drops
a pick or question that the session or terminal it was made in has left).
It starts over on reload apart from preferences, the collapsed sidebar and the
project arrangement (the switcher's order and pins, `novadeck.project-arrangement`),
which store subscriptions persist. Another subscription saves the active session's
windowed view from the workspace store, and a new App seeds sessions with it. The
item store in `frontend/items/src/store/item-store.ts` holds what it loads for the items,
by item: each plan as the person edits it, what each item last loaded, and the secret
files the person chose to see; it follows the backend's companions from an effect, and
`followMessages` (`frontend/items/src/homes/terminal/messages/messages.ts`) puts messages on their
terminal's bar from another. What an item loaded stays 30 seconds after nothing shows it, then goes, so a
large image doesn't stay in memory. What a taskbar shows is derived from it and the workspace in
`frontend/items/src/bar/bar.ts`, never stored.
`WorkspaceProvider` creates the backend, the stores, the drag session
(`frontend/items/src/bar/drag-session.ts`), the navigator, and the commands once per App, in a pure
initializer, and shares them through context; it receives the page as children, so a URL
change re-renders only the provider.

The URL owns current navigation; the workspace model remembers each session's
last selection. The navigator in `app/commands/navigator.ts` commits a
destination's workspace actions and route to the stores before it asks the
router to navigate, so a command's changes and its URL render together. The
route sync in `app/controller/useRouteSync.ts` is the one place the URL enters
the stores: in a layout effect it reconciles Back, Forward, typed URLs, and
preference changes against the latest model and replaces a URL that names
something unavailable. A session change starts the shell's presentation over in
the same commit, through a store subscription, and Back or Forward does the same
from route sync, so a view that mounts next already sees it.

Commands in `app/commands/` are the operations the pointer UI and the keyboard
share. They are plain functions that read the latest stores when they run, so
several in one event retain one another's changes; construct an action from
command-time state when it depends on a counter or the current selection. They
reach the page (focus, view transitions, timers, the clock, ids) only through the
`CommandEffects` that `app/controller/effects.ts` supplies, and tests pass their
own. Address updates by project and session IDs so delayed callbacks affect
their original session or become a no-op after it is removed: layout callbacks
take the target their view rendered with, so a view that reports after a session switch
changes the session it showed.

Keyboard shortcuts are data. `interaction/keymap.ts` lists every binding by
layer and routes a key from its input, the kind of element it was pressed on,
and the store state, without touching the DOM; `app/commands/keys.ts` maps each
command id onto the commands, and `app/controller/useKeyboard.ts` listens on
window in the capture and bubble phases of keydown, and for keyup and blur.
Preferences renders its shortcut table from `shortcutGroups`. Canvas keeps its
own zoom keys.

Sections in `app/` subscribe to just what they render with `useWorkspaceState`
and `useUiState`, built on `useStoreSelector`, and share selectors from
`app/selectors.ts`. Each terminal frame and sidebar tab selects by its own
terminal, so a rename keystroke re-renders only that tab and frame. Effects that
must follow a commit, such as saving a rename left behind, live in
`app/controller/useWorkspaceEffects.ts`.
Feature components outside `app/` take props.

Terminal metadata and saved layouts live in the workspace model. Everything
else about a terminal belongs to a backend behind the port in `frontend/core/src/port.ts`:
it supplies the starting workspace seed, allocates new terminals synchronously,
sees every store commit before listeners run, and mounts each terminal into the
element its frame gives it. A terminal's mount marks the element that takes typed input with
`data-terminal-input`, so shortcuts treat it as terminal input; from there the app's
shortcuts run in capture, ahead of the terminal's emulator, which takes the keys it reads
before they bubble. The demo adapter draws its terminals as the runner's are drawn, through
`frontend/terminal-views/` and `@novadeck/terminal/view`: each is a real xterm fed by a
stream the demo writes as terminal output (`frontend/demo/src/terminals/screens.ts`). Its screen
(`frontend/demo/src/screen/`) keeps an append-only transcript (the program's sample output or
the agent's opening, the commands typed and their replies, the agent's conversation) and
redraws a live tail in place (the dialog an agent waits on, its status, the prompt), as Claude
Code and Codex redraw their bottom; a resize draws it whole at the new width. Keys come back
through a line editor (`frontend/demo/src/screen/line-editor.ts`). The engine keeps each terminal's
command line and output with one subscription each, so output does not trigger
workspace-wide renders. A terminal's
presentation can unmount during view or session changes without losing that
state; closing the terminal removes it. `frontend/core/src/terminals/registry.ts` provides this
lifecycle for any adapter. An adapter opts into the port contract suite by
calling `describeBackendContract` from `@novadeck/test-kit/backend-contract` in a
colocated `contract.test.ts`, with a probe of what it holds and the I/O it
started, and a driver when it has `start`. `App` reads its backend once at mount: each
app's entry chooses its own, a runner connection for the desktop and web
apps, or the demo in the content preview and visitor builds. Tests and specs pass the demo's
spec backend (`frontend/specs/src/support/backend.ts`) themselves.

Each app is an entry of its own, named by its Vite mode, so a deploy carries only its own
chunks. The desktop and browser apps are in `apps/desktop`: the desktop page is
`renderer/index.html` (built to `dist/`, which the app packages and loads, and the dev server's
root page in development), and the browser page is `renderer/web/` (mode `web` for
`pnpm dev:web`, built to `dist-web/`). The visitor build and the content preview are apps of their own,
`apps/try` and `apps/previews` (modes `try` and `content-preview`), each with its page at the
package's root and built to its `dist/`. Every page is the same document but for the script it
starts, which `apps/try/src/deploy.test.ts` checks; an app's page starts its entry through
`src/main.tsx` (the desktop app's pages through the `main.tsx` beside each), as a dev server
serves only what's under its root. A backend that must connect first supplies a
`ConnectBackend`; `app/BackendGate.tsx` shows a splash until it resolves with the
seed loaded, or a card saying what failed with a Retry button, and closes it on unmount.

A backend reports changes of its own, such as a process exiting or failing to
start, through the optional `start`. It runs from an effect after mount and
receives a sink that commits each call as one store transaction, like a UI
command; the sink ignores stale targets and anything sent after stop. It reports
status and the foreground process, which picks the terminal's icon and counts it as
running, and closes a terminal whose shell exited cleanly. What an agent's status line
says of its context, limits, model and effort goes to the backend's `telemetry` store
instead, by session and terminal, so a report every few seconds re-renders only what
shows it, never the roster. The frame labels an exited, killed, or failed terminal.
Closing a terminal a program runs in asks first:
the `close` command records the pending close in the UI store, and the dialog in
`terminals/CloseTerminalDialog.tsx` answers with `confirmClose` or `cancelClose`. So does closing one whose
worktrees hold work that lives only there: `close` asks the backend (`works.leaving`) for at most 3 s, and
the dialog lists them, to stay or be trashed too; without any, it closes unasked. Where the backend
can't tell in time the dialog says so, and a question already up can't be confirmed until it has told.
Questions come one at a time, and what a close loses is read again once the backend has told.
Deleting a session lists its worktrees the same way. Moving a terminal to another
session is the same shape: the `moveTerminal` command asks a teammate first (`moveAsk`, answered in
`terminals/MoveTeammateDialog.tsx` with `confirmMove` or `cancelMove`), the backend reports a
`terminal/move` that the reducer applies, and a toast (`moved`) offers Undo and Go there. A backend may also
expose its connection state, which the footer shows, and a folder picker, which
enables "Open folder…".

The runner adapter creates projects, sessions, and terminals on the runner as their
commits arrive, and saves each changed session after a short pause and on
`pagehide`. On load it restores saved sessions, most recently visited first, and adds
running terminals the save did not know. A terminal the runner no longer has, after
a runner restart or a relaunch, gets a fresh shell in place with the same id, name
and layout once its session is on screen, or at once when it has an agent to resume;
more than three runner restarts in a minute stop that, and each terminal then waits
for Enter. An exited, killed, or
failed terminal shows "Press Enter to restart", which starts a fresh shell in the
same tile. While the runner is away, terminals dim and refuse input.

XYFlow owns live Canvas gestures; Canvas arranges its windows itself
(`layouts/canvas/stay.ts`, `core/layout/canvas-arrangement.ts`) and saves nothing of
them or of its camera. Grid, Canvas, Preferences, and search load on demand.
Keep vendor-specific types and CSS inside their adapters, and use
application-owned types for saved layouts.

Keep direct Ark UI imports in `frontend/toolkit`; features own their content and state.
Use Tailwind utilities in TSX only to arrange elements: layout, spacing, sizes, and
the size and flow of type. How a component looks comes from its recipe, a stylesheet
beside it that reads theme tokens; see [dev-docs/theming.md](theming.md), which
`theme/contract.test.ts` enforces. See [CODING.md](../CODING.md) for broader
conventions.

### App scale

Preferences > Appearance > Scale (80% to 200%, `appScale` in the preferences) sets how large
the whole desktop app is. The page tells its window (`showScale` on the bridge, as
`showAppearance` does); the main process (`apps/desktop/src/main/window/scale.ts`) clamps it,
keeps it in `scale.json` in the data folder, and sets every app window's zoom factor, those
opened later at their `zoomFactor` and again at `dom-ready`. Electron gives every `<webview>` a page hosts the page's zoom whenever it changes, so `rezoomPages` (viewers' `browser/host.ts`) puts each view back at the factor its viewer last asked (`zoomPage`) right after; a Canvas node's box keeps its CSS size, so its viewer would never ask again. Terminals refit through their container's resize, as for
any window resize; the browser pane's views keep their own zoom. Nothing else zooms the page: the View menu carries no zoom role (so no Ctrl+- or
Ctrl+0 is taken from a terminal on Linux or Windows), and Electron applies no pinch or Ctrl+wheel zoom. A browser has no `showScale`, so the row is hidden there and the
browser's own zoom does it; the previews demo scales by CSS `zoom` instead.

### Keeping the computer awake

Preferences > Agents > Running > "Keep awake while agents work" (`stayAwake` in the
preferences, this device's own; off by default) has the desktop app keep the computer from
sleeping on its own as long as an agent is at work. It was `keepAwake` behind an Experimental
row (`keepAwakeOffered`); since that switch defaulted on, a page saved before reads as on only
where the row was on too. While it is on, a coffee cup in the footer, before the Feedback button
(`shell/FooterAwake.tsx`), offers For 1 hour, For 3 hours, or Until you turn it off. Agents at
work need no choice, so none is checked by default, and picking the checked one again clears it.
A choice keeps the computer awake whatever agents do, like Caffeine, until the time runs out,
and then there is none again. The cup is as quiet as Feedback and Help with no choice, and in
the page's ink with its steam breathing while one holds. The choice is
`stayAwakeFor` in the preferences, `null` or `{ until, hours? }` (`until` in ms since the epoch, or
`null` for no end; `hours` is the 1 or 3 the menu checks). It is read as `null` once `until` has
passed, and with `stayAwake` off, and turning the switch off or on clears it.

The runner decides what counts
(`agentAtWork` in `backend/runner/src/terminals/working.ts`: a turn not held on the person's
answer, subagents running on after a turn, or jobs or a wake-up the agent waits on) and tells
the main process over its own connection to the runner (`host.working`, "Host" in
backend-api.md);
the page tells it what the person wishes, a `KeepAwakeWish` (`{ on, always, until }`, in
`@novadeck/protocol/bridge`) through `keepAwakeFor` on the bridge, and hears whether a hold is
taken right now through `onKeepAwake`, which the cup's tooltip says. The main
process (`apps/desktop/src/main/awake/`) holds while `on` and an agent is at work, or while
`always` and `until` has not passed. `until` ends only `always`: agents still at work keep the
computer awake after it, as with no choice. Main keeps that end itself with a timer, so
it lets go on time with every window closed (macOS) and when the runner exits. It sends the
state to every app window on each change, and answers a page's request for it, as for
`onWindowFocus`. An app that came before the wish has only
`keepAwake(on)`, which the page uses then and which main takes as no choice, and the
footer has no cup there. The bridge isn't part of the wire contract (`contract.json`), so these
members need no `revision`. Its hold is Electron's
`powerSaveBlocker` `prevent-app-suspension` on every OS, and on Linux also
`gnome-session-inhibit --inhibit suspend`, as GNOME takes no hold from Electron's: it runs `cat`
on a pipe from the app, so a crashed app leaves no hold behind. The screen still dims, turns off
and locks; a laptop's lid still sleeps it. A browser has no `keepAwake`, so the rows are hidden
there; the previews demo stands in for the app (`demo-debug/src/desktop/keep-awake.ts`, the debug
panel's "Keep awake" group) and marks what it would tell the app on the page's root, as
`data-keep-awake`, `data-keep-awake-always`, `data-keep-awake-until` and `data-keep-awake-holding`.

### Observing a terminal another client controls

Two UI clients on one runner (two windows, or the desktop app and a browser) may show the same
terminal, and only one of them controls it: writes and resizes are its alone. Where the runner supports
`terminals.controls` (contract revision 8), no setting is involved: the adapter attaches with
`control-else-observe` (control where it is free, else observing, also after a reconnection), and
`@novadeck/runner-client` follows `terminals.controls` once per connection to keep each attachment's
`mode` current (`onMode` tells a change; `take({ ifIdleMs })` moves control here). Runners without it
keep the old behaviour: a refused attach is polled every 300 ms in the desktop app, and after 4 s
the terminal reads "Open in another window".

An observing screen (`libraries/terminal/src/view`, shared by Focus, Grid and Canvas) is sized to the
pty from `snapshot` and `resized`, never refits to its frame and never sends a size. It is drawn
scaled down to fit the frame, never above 1:1, anchored top left (`scale.ts`; the layout size is
measured, so Canvas's zoom doesn't change it), and the 120-column cap doesn't apply. A slim strip
above it (`TerminalControlStrip`) reads "Typing in another window" with a Take over button. Becoming
the controller fits the frame and sends the size as before.

Using a terminal takes control with no click, so a phone or another window the person comes to is
typed in at once. `MountedTerminal` tells its mount `used`: the terminal Focus displays, or Grid and
Canvas have selected, with its screen showing (not behind its chat, nor a phone's sidebar) in the window that has the
person's focus. As that starts, `follow.ts` claims control with `ifIdleMs: 2000`, shows the strip
only where it is refused, and asks once more 2 s later; a controller still typing then keeps it.
Control lost afterwards is never claimed back by a client left open, so two of them don't pull it to
and fro: the person's next use is what counts (the window or page gaining focus, the terminal shown
again, a click on its screen, or typing). A client whose link drops while it controls the terminal
in use claims it again once back.

Dragging a selection and scrolling (arrow keys the emulator makes of the wheel included) never take
control; input does, by its class
(`takeover.ts`, applied in `follow.ts`): typed text and a paste take control (`take` with
`ifIdleMs: 2000`) and are delivered, while Enter, Esc, Tab, Backspace, arrows and Ctrl or Alt chords take
control but aren't delivered, and the screen says "You have the keyboard now". Ctrl+C with a selection
still copies. A take refused with `CONTROL_BUSY` delivers nothing and keeps the strip.

### Project windows

The desktop app can open several windows, each showing one project, and a project may show in
several windows at once; all windows are equal. A browser can't, and there is no setting (earlier
builds kept it behind Preferences > Experimental; their `projectWindows` preference is read past).
Everything lives in the runner, so
a window is another UI client of it. The main process keeps which window shows what
(`apps/desktop/src/main/window/project-windows.ts`, pure over the window type, with its IPC in
`project-windows-ipc.ts`); each page reports its project (`showProjectWindow`) and hears the
projects the other windows show and whether it is the voice window (`onProjectWindows`, kept in
the UI store's `windows`); the page decides at once what an action does:

- **Open in new window** (a project's right-click menu in the switcher and the pins bar, for any
  project, this window's own too) always opens a new window on it (`openProjectWindow`: its route is
  `#/projects/<id>/sessions/_/_`, so the page takes the project's own session and view), whether or
  not a window shows it already. The app opens only on a project a page has told it knows
  (`showProjectWindow`'s `known`) and at most 16 windows. There is no other way to open one.
- **Picking a project.** Picking, in the switcher, a pin or its shortcut, a project shows it in this
  window, even when another window shows it too; that window is never changed or brought forward. Once
  another window has shown a project since this page loaded (`UiState.windowsShared`; from the start in a
  window that isn't the app's first), this window first reads the project from the runner (`Backend.syncProject`, then the
  core's `project/sync`), for the sessions another window made or removed, and then switches. What each
  window changes in a session reaches the others live through the runner's session feed (`sessions.watch`
  in [Backend API](backend-api.md)), so nothing waits for another window's saves. The latest pick wins when
  readings finish out of order. A project this window shows is never read over: its copy is the live one. A
  read lets this window's own saves and creates land first, and one that can't be read or built is logged and
  the window carries on with what it has. A project the window never heard of, made in another window after it
  loaded, is learned the same way: no page reload. The switcher's mark for a project another window shows
  is only a hint: it neither redirects nor blocks.
- **Saves.** Every window saves its changes to any session, as one client of the runner among others: the runner
  merges the windows' changes a record at a time and feeds them to each, so two windows never overwrite each
  other's layouts.
- **Routing.** What is about a project goes to one window that shows it, which comes forward and goes there
  (`handOffToProjectWindow`): `reveal` (an Inbox entry's "Go to terminal", a message link, a toast),
  an Inbox entry's sheet (`InboxProvider`'s `routeAway`), and a notification's click. The target is the
  window acted in when it shows the project, else the window showing it that the person used last, else, with
  none showing it, the window acted in, which switches to it. While no other window shows a project, the
  window acted in does it all itself, as a browser does. A notification's click always brings some window
  forward: with one window open, that one at once; else the project's, else the one that raised it, else
  the voice's (`clickNotice` in `window/voice.ts`). What isn't about a project (Preferences, search, dialogs) stays in the window acted in;
  nothing changes a window on its own.
- **Agents.** What an agent asks of the person goes to the window that shows the project of the terminal
  that asked: while another window shows a project, the page tells the runner which project it shows
  (`terminals.showing`, lapsing with its connection; `null` once it is alone again, so a lone window
  says nothing, as a browser doesn't) and an approval, a look at a page and `open_agent` go to that client,
  else the one used last (its `terminals.active` or `showing` report came last), else the newest
  (`ClientWindows`, `Followers.newest`), which is also what a client that says nothing gets. What an agent
  does never raises a window: an `open_agent` with focus for a project another window shows is handed
  over `quiet`, so that window goes there without coming forward or taking the system's focus. Only
  the person's own actions (an Inbox entry, a notification click, Open in new window) bring a window
  forward. A request from a session the receiving window doesn't know (made after it loaded) is
  answered "The terminal that asked isn't open in Novadeck."; with routing by project this mostly goes
  away.
- **One-time things** (the welcome, the Agent Chat offer, voice and Murmur offers, what's new) are left to
  the app's first window: later ones get `DesktopApp.extraWindow` and `Backend.projectWindows.extra`.
- **Noise.** Only the window used last (the voice) plays the ding (`createDing`'s `on`), raises
  notifications and sets the badge (the main process drops the others' notices and badges and shows
  the new voice's last count when the voice moves; a closing voice's notifications go with it). The
  rules are pure in `window/voice.ts`, tested there.
- **Restore.** The main process keeps each window's project and bounds in
  `windows.json` of the data folder (`window/saved-windows.ts`) and reopens them at the next launch; a
  window closed while others remain leaves the list, a quit keeps the windows open at its start, and
  the last window closing keeps the list as it stood before. Two windows on one project are two entries, so
  both reopen. On macOS, where the app lives on with no window, the Dock or a second launch reopens the
  kept windows the same way. A file from before (with its `on`) is read past that switch: with it off it
  listed none.
- **Window keys.** Each window has a key, a UUID kept in `windows.json` beside its project and bounds (an
  older entry gets one at load, written back at once), the same across relaunches; a new window gets a new
  one. The main process passes it to the page's preload (`--novadeck-window-key=`), which exposes it as
  `DesktopApp.windowKey`; a browser has none. The page keeps what is one window's own under it in
  `localStorage`: the view of a session (`novadeck:session-view:<key>:<sessionId>`, read before the device's
  `novadeck:session-view:<sessionId>`, and written to both so a new window starts from the view used last;
  `sessions/views.ts`) and the session the window shows in each project
  (`novadeck:window-session:<key>:<projectId>`, which the seed opens the project on before the session visited
  last, so two windows on one project each reopen their own; `ProjectSeed.openSessionId`). Without a key only
  the device's view is kept.
- **Use.** The page tells the runner which terminal the window uses (`terminals.active`, which counts as the
  window used last) as the terminal changes, and again, at most once a second, when the window gains focus and
  on keys and pointer presses (`watchActiveTerminal`).
- **Known limit.** "The window used last" (what a request with no window for its project goes to) follows
  the window the person focuses or types in (its `active` report, re-sent on focus and input), or last
  showed a project (`showing`); a null `active` is not use. A client that never reports (a `dev:web` tab)
  is never chosen.
- **Title.** The document's title names the project the window shows.

Preferences are one `localStorage` shared by the windows, which follow each other's changes through
the `storage` event (`followSavedPreferences`).

### UI behaviour specs

`frontend/specs/src/` describes the UI the way a person uses it and guards the UX while
the implementation changes. Each spec renders the whole app in headless Chromium
with real CSS, layout, pointer, and keyboard input. The main behaviour project
enables reduced motion; the smaller motion project exercises ordinary transitions.
A spec whose chords or words differ on a Mac branches on `isMac()`, and its file is listed in
`eachPlatform` (`frontend/specs/vitest.config.ts`): the `behaviour-mac` project runs those
files again with the app taking the browser for a Mac (`support/platform.ts` sets
`navigator.platform` and the user agent before the app loads), on every system, so Linux's run
covers both. A file that calls `isMac()` without being listed fails. Only the app's side changes: the browser's own editing keys and rendering stay
those of the system it runs on.
Specs find elements by accessible role, name, or text, and assert only what a
person can observe: what is visible, focused, selected, or where it sits on
screen. They never import components, mock app modules, or select by CSS class,
so a refactor that keeps the UI intact keeps them green. `frontend/specs/src/support/` holds
the shared vocabulary (for example `openWorkspace`, `terminal`, `chooseView`);
when markup changes on purpose, update it there. If a behaviour can't be reached
through accessible markup, improve the markup rather than adding test IDs.

Install the browser once with `pnpm --filter @novadeck/specs exec playwright install chromium`.
Run a single spec with `pnpm --filter @novadeck/specs exec vitest run --project behaviour src/views/canvas.spec.tsx`,
or `--project integration` for the tests that render the whole workspace in jsdom over the
spec backend (render scope, the terminal and overlay wiring; they are `*.test.ts` files here,
as `support/backend.ts` is the one file that may import the demo), and `--project motion` for
transition behavior. The specs package has no `unit` project: reducer invariants, terminal
lifecycle, layout rules, stores, commands, keymap routing and architecture rules are
colocated `*.test.ts` files in the package that owns them, run with `pnpm --filter
@novadeck/<package> test`. The desktop app's build
checks, which validate both entry assets and deferred chunks with relative packaged paths,
are `apps/desktop/src/build.test.ts`.

### UI counter run

`frontend/specs/src/counters/` measures what busy agents cost the UI. It isn't a behaviour spec. It
boots the real app, its runner adapter and the real runner client over a scripted runner
(`frontend/runner-adapter/src/testing/scripted-server.ts`): the whole contract served by oRPC over an
in-memory port, so a procedure the contract adds is a type error there. It is the one spec that may
reach that adapter. A warm-up on the real clock loads the views' code first, then closes
and waits out the timers that act (a screen parks 5 s after it was last shown). The run
itself is on a fake clock: timers, animation frames, `Date` and `performance` move only
when the script moves them, React works inside `act`, and a frame that changed the page
waits real frames until it is still. The fixed script plays 13 Claude terminals'
status-line ticks and output in Grid, then in Focus once the terminals Focus doesn't show
have parked, then switches between them in Focus. It counts store listeners woken (through
`countListenersWoken` in `frontend/core/src/store.ts`, test instrumentation that does nothing
otherwise) and DOM mutation records per tick, output bytes the runner sends the UI, and
terminals streaming at once. React commits and component renders per tick are counted
beside them, through a stand-in for React DevTools' hook. Every run gives the same counts,
and a probe that hears nothing in a phase fails the run. Run it with `pnpm --filter
@novadeck/specs exec vitest run --project counters`; it leaves its reading in
`frontend/specs/test-results/counters.json`. It runs in `pnpm test` on every platform:
its own checks hold on each.

The Benchmark workflow runs it on Linux for every pull request whose change can move a
count (the UI, the runner, their contract, `libraries/`, the lockfile or the checker), and
on main for the trend. It warns when a count goes past its budget in
`frontend/specs/src/counters/budgets.json` and fails when one goes past twice it
(`failsAt` in `scripts/benchmark/counters.ts`: loose by choice while the product is early),
or when a phase's script plays another number of ticks than its budgets record. Commits and component renders are reported in the
job summary, never gated, and each run's reading is kept as an artifact. Locally, after
the counter run, `node scripts/benchmark/main.ts` checks the reading the same way, and
`node scripts/benchmark/main.ts <base budgets.json>` checks budget changes too, as CI does
against the base branch.

A count past its budget is a regression, never noise: fix it, or, for work that really
costs more, raise the budget in the same pull request (past twice it, one of the two must
happen before it merges), written `{ "budget": n, "reason":
"why", "from": "#PR" }`, where `from` names that pull request (on main, any source but the
raise it replaces). A count under its budget asks for the budget to come down, so the gain
stays. The job summary shows every budget a change moves, old to new, and a raise without
its reason and its own pull request fails.

The base branch's budgets are read only as far as the comparison needs, so a change to the
file's form lands in one pull request. A budget the base lacks shows as new, and needs a
reason as a raise does when its phase is one the base has; one the base has and the change
drops shows as no longer budgeted; a base that has none of the phases only warns. The
check always reports, so it can be required.

The timing run, the real app in the sandbox (`pnpm bench:timing`), is too heavy and too
noisy for every pull request: the Benchmark Timing workflow runs it nightly on main and on
pull requests labelled `bench`. It reports switch p90, each layout's main-thread share and
slow frames (over 33 ms, read from a trace of the window, not counted in the page) in the job summary and in one comment on the pull request, beside main's
last nightly run, and keeps each report as an artifact. It never fails on its numbers, only
when the sandbox leaked or couldn't be made, which the report then leads with.

## Configuration

For standalone UI/runner configuration, copy the environment templates:

```sh
cp frontend/ui/example.env frontend/ui/.env
cp backend/runner/example.env backend/runner/.env
```

- Browser UI: `VITE_NOVADECK_RUNNER_URL` (a `ws:` or `wss:` URL ending in `/api/rpc`)
  and `VITE_NOVADECK_RUNNER_TOKEN` name the runner a browser build (the web entry,
  `--mode web`) connects to; the CSP permits that origin. The desktop app ignores them and
  uses its own runner.

  > **Warning:** a browser build made with `VITE_NOVADECK_RUNNER_TOKEN` embeds the
  > token in its JavaScript. Anyone who can load that bundle can run shells on the
  > runner as its user. Keep such builds private: never deploy or share them.

- Desktop tunnel (dev and tests only): `NOVADECK_TUNNEL_URL` gives the desktop's runner a relay
  to use where the person names none (a local one, so a dev build never touches Novadeck's), and
  `NOVADECK_LINK_CLIENT` another built copy of the channel library, as the server reads them.
  A released app sets neither. The runner depends on `@novadeck/link-client` as novadeck-link's
  release tarball (a `client-v<version>` asset, its integrity pinned in the lockfile), and the
  app's and the server's bundles carry it, so a released build has the library: the tunnel's
  status says `library: present`, which both packaged smoke tests check.
- Runner: `HOST`, `PORT`, and `CORS_ORIGINS` control the listener and allowed frontend origins; a `HOST` that isn't loopback is refused unless `NOVADECK_ALLOW_REMOTE_HOST=1`.
- Terminal API: `NOVADECK_TOKEN` enables authenticated WebSocket RPC;
  `NOVADECK_DATABASE` optionally selects the SQLite metadata file. Without a token,
  only the existing HTTP status API is available.
- Electron: the host runs the runner in a utility process and hands each window a
  MessagePort through a sandboxed preload bridge. It also serves the status endpoint
  on a local, OS-selected port. Package `.env` files are not used.

Local `.env` files are ignored by git; never commit credentials.

## Validation

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Use package filters for focused checks, for example `pnpm exec turbo run test --filter=@novadeck/ui`,
which builds what the tests need first. `pnpm test` runs the packages' tests in parallel,
but the frontend packages' and apps' tests (the browser specs among them), the runner's real-PTY
tests and the host's run one at a time, after the rest: they are timing-sensitive, and the UI's
and the runner's, run together, starved the
smaller CI runners enough to time out. What each task waits for, and why, is in [dev-docs/build-graph.md](build-graph.md).
Tests use Vitest: UI behaviour specs run in Vitest Browser Mode on Chromium, and
MSW covers HTTP behavior. The PR workflows run formatting, lint, typechecking,
builds, and PR metadata checks on Linux. The test jobs that run the runner's tests (Linux and
Windows's third parts, macOS's first, the `system` rows) and the E2E jobs run on the runner's
Node (`backend/runner/node.json`), every other job on the repository's. Linux runs every package and repository test on
every pull request, in three parts. Windows and macOS run only when the change affects a
package that declares `"novadeck": { "platform": "system" }`, or a file outside every package
(`scripts/quality/plan`): Windows runs every test, and macOS, once every Linux job has passed,
the system packages' tests, one package at a time (`npm run test:system`). The nightly
Quality run runs every test on all three, and so does a whole-suite run of Quality (a change
to CI or a root file): on macOS in three jobs, every test but the UI specs' (`test:macos1`) and the specs in two
halves (`test:macos2`, `test:macos3`), each on one worker, as two workers starved each other on
its 3-vCPU runners. The UI tests run in Chromium alongside backend API,
real PTY, and built-CLI tests. The required `Test` check passes only when every job the plan
chose has. A draft PR runs no macOS job, in Quality or E2E, and its `Test` and `E2E` checks
fail ("draft: macOS not run") while its change needs macOS: open a PR as a draft while you
iterate, and mark it ready once Linux is green, which runs both workflows again with macOS.
Once `Test` passes on a PR that isn't a draft, Quality
packages and smoke-tests the app on Linux, macOS, and Windows, through the
[Package](../.github/workflows/package.yml) workflow releases use too, which Quality calls: no
runner waits for the checks. It does so only when the change
can affect the packaged app (`scripts/package/plan`: the host and every package it's built from,
apart from their tests and prose, the dependency pins and patches, and the workflows that
package). PR checks never create tags or publish releases.
Quality checks run on PR opening, reopening, commits, and marking a draft ready. A PR reads only its own and
its base branch's caches, so the [Warm Caches](../.github/workflows/warm.yml) workflow fills main's test
browser and Rust build caches on each push to main, under Quality's keys, and runs no tests. Release preparation, tagging, and publishing are
disabled for PR runs.

### Known flakes

Tests that sometimes fail for reasons outside the change under test are registered in
`scripts/flakes/register.json`: each by the jobs it fails, its test, a signature its
failure's log matches, what is known of its cause and where it was seen. One with no test
matches an error Vitest caught outside any test by that error's own lines, or, where nothing
failed that names a test, the job's whole log. When a Quality
(a pull request's packaging included), E2E or Package run fails, the Known Flakes workflow reads its failed jobs'
logs with main's register. If every failure is a known flake, it reruns the failed jobs
once, unless the run was rerun meanwhile or its pull request has moved on, and records why
in the job summary and on the pull request. A failure it can't explain or read, a known
flake failing again on the rerun, or a flake registered as fixed coming back is left
failed, to triage; the pull request hears of it only when a registered flake is involved,
and a rerun's own failure may go unjudged, as GitHub starts no workflow from one. A
packaging run that failed because the Quality checks it waits for failed isn't rerun with
them: rerun it by hand once they pass. A merge group's run is never triaged: its failure has
already taken the pull request out of the queue, and a rerun doesn't put it back. Prefer fixing a flake at its cause over registering
it; when it is fixed, mark it `fixed` rather than removing it, so its return is noticed.
`node scripts/flakes/main.ts <logs dir> <verdict> <comment>` judges logs downloaded from a
run the same way.

### Retried tests

On CI, and only there (`GITHUB_ACTIONS`), a failed test runs again where a loaded runner can
decide its outcome: up to twice in a browser project or in a package whose `novadeck.platform`
is `system` (or missing), once in the end-to-end suite, and never in a probe or in a
`neutral` package's other tests, whose failure is a bug. Every package's Vitest config ends in
`export default retryOnCi(config)` ([scripts/flakes/retry](../scripts/flakes/retry/vitest.ts)),
and a test keeps it that way: its plugin sets each project's retries and adds a reporter that
works whatever `--reporter` flags a script passes. Each test that passed only on a retry is
appended with its first failure to `test-results/retried/`, named at the end of its package's
log, and uploaded by its job as a `retried-*` artifact (an E2E job's with its traces).

A run that passed with retries is green, so that record is where its flakes show. After each
Quality or E2E run that retried a test, Known Flakes keeps one comment on its pull request, edited
in place: the tests its runs passed only on a retry, those in packages it changes first, as a
race a change brings would show there. A merge group's run counts for the pull request named in
its branch (`gh-readonly-queue/<base>/pr-<number>-<sha>`), marked "(queue)". Each morning its Tally job counts each test's retries over
the last week's runs, reruns' included, against the budget: a test retried in three or more runs,
or a flake registered as fixed retried at all, is over it. A retried test is a registered flake
only where its recorded error matches that flake's signature, as Triage reads a log. The count
doesn't know of a fix: a test fixed since stays over until its retried runs age out of the week.
Tally keeps one issue, "Tests over the retry budget", open while any test is, edited each day,
with a comment when a test joins it, and closed once none is; and it publishes the count as the `flake-tally` artifact, one `tally.json`:

```text
{ "since": "<ISO time>", "until": "<ISO time>", "days": 7, "budget": { "runs": 3, "days": 7 },
  "runs": 12,
  "tests": [{ "test": "src/x.test.ts > a group > a case", "package": "@novadeck/x", "runs": 3,
              "retries": 4, "last": "<ISO time>", "over": "<why>" or null, "flake": "<register id>" or null }] }
```

`tests` is most retried first (`TallyReport` in scripts/flakes/retries.ts; change both together).
Locally a flaky test fails as before; set `GITHUB_ACTIONS=true` to run as CI does, or
`NOVADECK_RETRY=0` on CI for a run that counts failures itself, as the flaky-capture grid does. A
config can exempt a project by name, as the specs' counter run is.

## Packaging and releases

```sh
pnpm package:linux
pnpm package:mac
pnpm package:win
```

Artifacts go to `apps/desktop/release/`:

- Linux x64: `novadeck-linux-x86_64.AppImage`, built on the static type2 runtime so it
  mounts with FUSE 3. Releases also carry `install.sh`, the installer in
  [scripts/install](../scripts/install) with the repository and the version filled in.
- macOS universal: `novadeck-mac-universal.dmg`, the disk image to drag the app to
  Applications from, and `novadeck-mac-universal.zip`, which updates install from.
- Windows x64: `novadeck-win-x64-setup.exe`, a one-click installer that installs for the
  current user without an administrator prompt.
- The headless server for Linux, x64 and arm64: `novadeck-server-<version>-linux-<arch>.tar.gz`,
  built by `pnpm package:server` into `dist/server`, with `install-server.sh` beside it in
  releases; see [server.md](server.md).
- Android: `novadeck-android.apk`, the phone app, signed, once the Release workflow's Android
  job is on; see [release-signing.md](release-signing.md#the-android-app).

None of the names carries a version, so `releases/latest/download/<name>` is always the
newest stable build. The ZIP and the AppImage are not advertised: `install.sh` installs
the AppImage, which replaces itself in place once installed, and the app from the ZIP.

Local builds are unsigned, so Gatekeeper or SmartScreen may warn. The application ID is `dev.mzpk.novadeck`.
Releases are signed and notarized once the signing credentials are set up; see
[dev-docs/release-signing.md](release-signing.md).

Builds also write `latest*.yml` update metadata and `.blockmap` files beside the packages,
which releases upload so installed apps can update themselves; see
[dev-docs/auto-update.md](auto-update.md).

Each package ships the page the runner serves to phones and browsers, and the files that say
what a phone may load of it over the tunnel (`build.manifest`, the files by path with their
hashes and headers, and `build.statement`, the version, the commit and the manifest's hash,
whose SHA-256 is the build's id; the runner's `tunnel/build.ts` writes and reads them), and,
from a release that signs it, `build.sig` ([release-signing.md](release-signing.md), "The page's
build"). CI
builds it once for a commit, in Web Build (`web-build.yml`), and Package and Server take that
artifact as it is (`NOVADECK_WEB_BUILD`, read by
[scripts/build-server/web.ts](../scripts/build-server/web.ts)), so every system's package
carries the same build; each then extracts what it packaged and holds the page to the
artifact byte for byte (`scripts/build-server/check.ts`), and serves it from there both ways at
once, as this network's page and as the tunnel's build, each fetch its own bytes and headers
(the runner's `tunnel/probe.ts`, which drives the page server and the tunnel's reader, not a
channel through a relay). A build on your computer makes its own, in
`apps/desktop/dist-served` (`web/` and the two files beside it) or, for the server, the
runner's `dist`.

The build's format is shared with novadeck-link, whose service worker verifies it. The runner's
tests read a copy of novadeck-link's signed-build vector (`backend/runner/src/tunnel/vector`,
its files kept byte for byte, at the commit `source.json` pins), and Web Build holds the copy to
that commit on each pull request it runs for (`scripts/signed-vector/check.ts`). To move the pin, set
`commit` there, copy that commit's `loader/test/signed/vector` in (without the files
`source.json` leaves out), and run the check.

Each package also ships the relay agents start for Novadeck's MCP server and hooks, built
from source with the rest of the app; the Windows packages also ship `novadeck-cmd.exe`, the
`cmd.exe` pass-through Antigravity's hooks run through where cmd's AutoRun prints (see
[agent messaging](agent-messaging.md)), and `novadeck-pwsh.exe`, the PowerShell pass-through
Codex's commands capture their output through, beside it in `relay`. Its build writes the
licences of what they link beside them: `THIRD_PARTY_NOTICES.txt`, the crates each target links
(`cargo metadata`, without build dependencies or procedural macros) and musl where Linux links
it statically, and `RUST_LIBRARY_NOTICES.html`, the Rust standard library's own notices from
the toolchain. Every bundle the app carries has its `THIRD_PARTY_NOTICES.txt` too (build-kit's
`thirdPartyNotices`), and the smoke test checks each names packages it must carry.

The [release workflow](../.github/workflows/release.yml) publishes immutable GitHub
prereleases from qualifying changes on `main`, with notes, checksums, and native
packages. It smoke-tests each packaged application before upload, installs the AppImage and
the macOS app through `install.sh` served from a local copy of the release, and fails when
the installed AppImage runs without Electron's sandbox. The packaged binary's Electron fuses
(`electronFuses` in `apps/desktop/electron-builder.yml`) turn off running it as Node,
`NODE_OPTIONS` and the inspect arguments, and turn on the asar integrity check and loading the app only
from `app.asar` (the UI in `resources/ui` is outside that check); the smoke test reads them back. The smoke test drives the shipped binary itself over Chromium's
remote debugging port (no fuse covers it) and quits it as a person does. What needs the app to
run as Node or under Playwright's inspector (the smoke test's worker and koffi checks,
`scripts/bench/profile`) uses `openedCopy` from `apps/desktop/scripts/fuses.mjs`: a copy of the
app with only those three turned on (beside the executable on Linux and Windows; on macOS the
whole bundle, copied to a scratch folder and signed ad hoc there). The workflow feeds
its own repository into the update feed baked into each app and into `install.sh`, so
moving the repository needs no edit, and the version into `install.sh`, whose banner names it. Conventional
Commits determine release eligibility; versions are currently limited to patch
increments. Documentation-only changes do not trigger a release. See
[.release-it.json](../.release-it.json) for the release configuration.
A merge supersedes the release of an earlier one whose macOS package is still waiting for a
runner: [Supersede Release](../.github/workflows/release-supersede.yml) cancels that run, so
the scarce macOS runners build only main's newest commit, whose release then carries both
merges' changes (unless the newer commit's own run fails, which then holds both). A run whose
macOS package is building, one that publishes, and one started by hand always finish.

Bump `engineInterface` in `engines/whisper/scripts/build.ts` (voice) or
`engines/murmur/scripts/build.ts` (murmur) with any change to the server flags the
runner passes, the requests it makes of the server, the patched HTTP surface or, for
murmur, the `--list-devices` output: during an update the runner uses an older engine only
if it speaks the same interface. Both engines are built by the shared
`engines/ggml-build`.

There are two channels. Every release from `main` is a prerelease, the experimental channel. The
stable channel is GitHub's latest release that is not a prerelease, which installs, the
`releases/latest/download/` links and, by default, installed apps follow. Promote a tested
prerelease by running the [Promote to Stable](../.github/workflows/promote.yml) workflow from
the Actions tab, with a version such as `1.2.3` or none for the newest prerelease. It
checks that the release is published, is a prerelease, carries every package, `latest*.yml`
and `install.sh`, and is newer than the current stable release, then clears **Set as a
pre-release** and sets it as the latest. No rebuild happens, and GitHub still lets those
two flags, and the notes, change on an immutable release.

A promotion also needs the nights green at or after the release's commit
([scripts/nightly/promotion](../scripts/nightly/promotion)): Nightly Quality, every check and
test on all three systems, and the E2E run on the pinned harnesses it starts once its tests
are done. The nights are started by hand on `main`, when no pull request waits for the Macs,
as before a promotion: `gh workflow run quality-nightly.yml --ref main`. E2E's own night,
against each harness's latest release, is `gh workflow run e2e.yml --ref main -f harness=latest
-f probes=true`; it catches a harness's drift and doesn't count for a promotion. A failed night
opens or updates its issue (Nightly Report, [scripts/nightly](../scripts/nightly)), and the
first green one closes it. They had crons until 2026-12-04, which GitHub started 12 to 25 hours
late, in the day, beside the pull requests waiting for the same three Macs.

Release notes are written by a model through OpenRouter
([scripts/release-notes](../scripts/release-notes)). After each prerelease is published, its
commits become short lines grouped by area, led by up to two highlights of new features, each
a short title and line for the what's-new card with an icon the model picks from a fixed set,
its change kept in full under its area; when a prerelease is promoted, its notes are rewritten
with up to four highlights picked from everything since the last stable release: the changes
that make the biggest difference to people who already use the app, by how many meet them,
how often and how much, whether new features, speedups, fixes or reworks. The model names
the app's parts as [GLOSSARY.md](../GLOSSARY.md) does, which the prompt includes. The app
shows a release's highlights after updating to it until the person dismisses them. The
`OPENROUTER_API_KEY` repository secret enables it, and the `RELEASE_NOTES_PRERELEASE_MODEL`
and `RELEASE_NOTES_PROMOTE_MODEL` repository variables pick the models (by default
`anthropic/claude-haiku-5.5`, and `anthropic/claude-opus-5.5` at high effort; a different model a
variable names thinks at its own default). Without the key, when the key is
out of credit, or when a run fails, a prerelease keeps the notes it has and the run page shows a
warning, but a promotion fails and the release stays a prerelease: a stable release without
notes shows the app no card, so run Promote to Stable again once the cause is fixed. A promotion
costs about $0.10 to $0.30, and a prerelease about a tenth of a cent. OpenRouter holds a
promotion's whole output limit up front, about $0.70 on Opus plus its input, so the key's daily
limit needs that much free after the day's prereleases ($3 since 2026-11-20; $1 refused v1.8.2's
and v1.9.53's notes with 402). The latest stable release can get its notes written again by
rerunning its promotion's Write Release Notes job: they start from the stable release before
it, and Promote, which reruns with it, refuses to mark an older tag latest. With `OPENROUTER_API_KEY` and a `gh` login,
`node scripts/release-notes/main.ts promote v1.2.3 --dry-run` prints what a promotion would
write without changing any release; it asks the model, so it spends credit.

Features behind Preferences > Experimental stay out of the notes until they leave it.
[scripts/release-notes/experimental.json](../scripts/release-notes/experimental.json) lists
each Experimental row by its id (a test keeps it equal to the tab's rows), with the commit
scopes and the code paths that are only about it. A commit in one of those scopes, or whose
pull request body has a line `Experimental: <id>`, is left out of the notes while the
release's tag lists its feature, unless its body says `Experimental: none` (a change people
without the feature see too); the run's summary names what it left out. Verify fails a
`feat`, `fix` or `perf` pull request that changes a listed feature's paths under another
scope until its body has one of those lines, so the agent writing it says which it is. The
pull request that takes a feature out of Experimental is a `feat`, removes its entry, and says
in its What what the feature does: the next notes tell it as new, with every change to it
since the last stable release, and the ones before that stable release are known only from
that pull request.

For an interrupted release, inspect the latest
workflow first. An unpublished draft or orphaned version tag must be cleaned up before
rerunning the latest release workflow; published immutable releases must remain intact.

## Contributing

Start with [AGENTS.md](../AGENTS.md) for the required reading,
[CONTRIBUTING.md](../CONTRIBUTING.md) for the issue and PR workflow, and
[CODING.md](../CODING.md) for code and test conventions. Follow
[SECURITY.md](../SECURITY.md) for credentials and vulnerability reports.
