# Harness adapters

Proposed architecture for Novadeck's Claude Code, Codex, and Antigravity
integrations. This document designs the boundary; it does not change runtime
behavior. The first implementation should preserve resume behavior, followed by
agent activity reporting.

Novadeck presents **one normalized agent model** for Claude, Codex and AGY:
sessions, activity, permissions, questions, subagents, transcripts, plans and
usage. Per-harness adapters report facts into that model. Differences between
harnesses are not hidden as silent gaps; they surface as explicit per-feature
coverage and availability, so every client renders every harness the same way
and can still say "unknown for this harness".

Use one internal adapter per harness: a plain `Harness` table of data and small
functions, in the style of today's `shell/agents.ts`.
A shared harness service owns their lifecycle and turns their facts into the
agent model. The adapters own provider knowledge; the service owns Novadeck
policy. The UI and Novadeck's local MCP consume only the agent model.

In the first version, permissions and questions are **observed, not answered**.
Novadeck shows that an agent needs attention and what it is asking; the user
answers in the terminal. Responding from Novadeck is a later capability module
(see [Growing the interface](#growing-the-interface)).

This proposal establishes interfaces, not a claim that all three harnesses
already expose every required native signal. Contracts for observation,
transcripts and telemetry are fixed only after per-harness coverage probes
(see [Implementation sequence](#implementation-sequence)).

## Existing seams

| Current code                                                                                      | Responsibility to preserve                                                    | Destination                                                              |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `backend/runner/src/shell/agents.ts`                                                              | Detect config, inspect plugin connection, plan install/remove commands        | `home`, `connected`, `connect`/`disconnect`; shared inspection and setup |
| `backend/runner/src/shell/resume.ts`                                                              | Build the exact resume command for an identified session                      | `resume` field                                                           |
| `backend/runner/src/shell/scripts.ts`                                                             | Provider manifests, hook configuration, Codex launch shim                     | `files` and `shims`; shared artifact writer                              |
| `backend/runner/src/shell/hook.ts`                                                                | Native payload interpretation, nested-session filtering, hook response format | Per-harness `decode.ts` in its package; one shared hook script           |
| `backend/runner/src/shell/reports.ts`                                                             | Authenticate and accept session reports                                       | Shared ingress and binding policy                                        |
| `backend/runner/src/terminals/manager.ts`, `resumes.ts`, `saving.ts`                              | PTY lifetime, resume claims, persistence, foreground ownership                | Terminal manager, using the harness service                              |
| `frontend/core/src/terminals/process.ts` and `frontend/runner-adapter/src/terminals/resumable.ts` | Provider recognition and resume eligibility                                   | `programs` and shared recognition; UI keeps generic program presentation |

`shell/agents.ts` and `shell/resume.ts` are named as this proposal found them: their work
went into each adapter's `src/index.ts` when the adapters were extracted (#35). In particular,
`acceptReport` currently interprets native `source` values and treats a missing source specially for AGY.
That interpretation belongs in an adapter. Normalized activity reports must never
acquire or replace a terminal's session merely by supplying a different session ID.

## Boundaries

```mermaid
flowchart LR
    CLI[Harness CLI] --> Sources[Hooks / native streams / readers]
    Sources --> Adapter[Adapter run source]
    Adapter --> Service[Harness service]
    Service --> Model[Agent model]
    Service <--> Terminals[Terminal manager]
    UI[UI client] <--> API[Typed runner API]
    MCP[Local MCP] <--> App[Application services]
    API <--> App
    App --> Model
    App <--> Terminals
    App <--> Workspace[Messaging / artifacts / presentations]
```

The registry is a typed map of built-in adapters. Keep the existing finite
`AgentName` union at the protocol boundary. Internally, “harness” means the CLI
product; “agent” remains the existing wire name. A workspace session is still a
group of terminals, distinct from a harness session.

Adapters are trusted application code shipped with Novadeck. Dynamically loading
third-party code, a public plugin ABI, and compatibility with arbitrary adapter
versions are outside this proposal. Novadeck's plugins installed into the
harnesses remain delivery mechanisms for the adapters' hooks.

| Adapter owns                                                    | Shared service/terminal manager owns                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Native CLI arguments, config locations and interpretation       | Process execution, deadlines, cancellation and sanitized errors                      |
| Plugin manifests, event registration, hook completion format    | Atomic artifact installation and runtime paths                                       |
| Native session IDs, launch quirks, supported feature semantics  | Terminal/run binding, foreground policy and exclusive resume claims                  |
| Native payload validation and normalization                     | Envelope validation, authentication, resource bounds and publication                 |
| Joining hooks, streams and readers within one run into one feed | Session acquisition, continuity across runs, accepted state, revisions and snapshots |
| Provider-specific read/action implementations                   | Authorization and revalidation before actions                                        |

An adapter does not receive the terminal manager, workspace store, UI, or raw
runner RPC router. It receives the values and limited I/O facilities needed by
its feature. Shared code does not inspect Claude/Codex/AGY names to decide behavior.

The contract and the helpers every adapter shares live in their own package,
`@novadeck/harness-core` (`harnesses/core/`), and each adapter is a package of its own
beside it; the registry and the services that use them live in
`backend/runner/src/harnesses/`:

```text
harnesses/core/src/          # @novadeck/harness-core
  harness.ts       # The Harness type, its messaging profile and what they take
  events.ts        # Dependency-light normalized facts
  decode.ts        # What every decoder shares: payload checks, plain text, derived ids
  fields.ts        # A JSON object's fields, whatever holds them
  prompts.ts       # The doorbell line, hook continuations, and the turn a prompt starts
  plugin.ts        # Novadeck's plugin manifest and its marketplace
  dialogs.ts       # DialogAdapter, for answering a harness's dialogs
  hook-command.ts  # The hook command line, per shell dialect, and how long a hook may take
  follow.ts        # The shared JSONL follower
  items.ts         # Transcript items, bounded as the protocol takes them
  tools.ts         # What a tool call was, in one line, and Novadeck's own MCP tools (worktree tools included)
  report.ts, header.ts
  testing/         # Test helpers: probes.ts (`loadProbe`), screens.ts, dialogs.ts, reports.ts
harnesses/<id>/src/          # @novadeck/harness-<id>, one per harness, all shaped alike:
  index.ts         # <id>: Harness, and its messaging profile
  plugin.ts        # Its plugin's id, hook events and files; connected, connect, disconnect
  home.ts          # Its own folders (`claudeHome`…), wherever its environment moves them
  decode.ts        # Its hook reports, as normalized events
  tools.ts         # What its tool calls were, and what each counts as to messaging
  models.ts        # The models it starts with, and their efforts
  box.ts           # Its input box, as it reads off the screen (`box: BoxProfile`)
  transcripts.ts   # Its transcripts, as the chat's items
  dialogs.ts       # Its DialogAdapter, which hands each request to the dialog that reads it
  *-dialog.ts      # One file per dialog: permission-dialog, question-dialog, plan-dialog…
  dialog-screen.ts # What its dialogs share on screen: keys, rules, numbered options, waits
  *.test-support.ts # Test helpers: dialogs.test-support.ts, report.test-support.ts
  fixtures/        # Its probes, read by the tests beside them
backend/runner/src/harnesses/
  registry.ts      # harnesses: Record<AgentName, Harness>
  eligibility.ts   # Availability of features such as resume, with typed reasons
  service.ts       # createHarnesses: inspection, setup and lifecycle
  bindings.ts      # Pure ownership and observation transitions
  activity.ts      # Accepted state → agent activity
```

Beside that common set, each keeps what only it has:

- Claude Code (`harnesses/claude`): `status-line.ts` (its status line's report: context,
  rate limits, model), `transcript-watch.ts` (what its transcript says beside its hooks,
  followed live as its `watch`, a subagent's own as its `watchActor`, and read back for
  plans), `form-dialog.ts` (an MCP
  server's elicitation form), `diffs.ts` (the diff an Edit or Write permission draws) and
  `shim.ts` (the program its shells run, which adds Novadeck's status line).
- Codex (`harnesses/codex`): `rollout.ts` (its rollout, followed as its `watch` and
  `watchActor`, and read back for plans), `async-question.ts` and
  `async-question-dialog.ts` (the question it asks without waiting), `patch.ts` (the
  files a patch names), `title.ts` (the terminal title its shim sets, and the thread lock
  that confirms a new session), `trust.ts` (whether it runs Novadeck's hooks in a folder)
  and `shim.ts`.
- Antigravity (`harnesses/agy`): `status-line.ts` (its status line's report, and the
  prompt it says shows), `call-memory.ts` (what its decoder holds of each conversation's
  calls from one hook to the next), `listing.ts` (the work a Stop left that its status
  line doesn't list yet, its `watch` telling when that wait runs out) and `settings.ts`
  (its user settings: the status line it takes only from them, put in place once
  connected, and the folders it trusts). Its transcripts are read only for the chat.

An adapter imports only `@novadeck/harness-core`, `@novadeck/protocol`,
`@novadeck/emulator`, `@novadeck/tui-input`, Node and its own files, never the runner's
modules or another adapter, and harness-core depends on neither; `.oxlintrc.json` enforces
both. A test that needs the runner's internals (the activity machine, say) stays in the
runner and reads the adapter's fixtures from its package.

Each of these packages builds to `dist`, which builds, packaging and `tsc` use. Their
exports also name their sources under the `development` condition, which vitest, the
runner's `pnpm dev` (`tsx --conditions=development`) and the desktop app's `pnpm dev` (Vite's
own `development` condition in electron-vite's dev build) resolve, so an edit to one
reaches them without a build. `tsc` and the editor still read the built types: rebuild
a package (`pnpm --filter @novadeck/harness-core build`) after changing its contract.

What every harness is, as data, is one row of `contract/protocol/src/harnesses.ts`:
its id (also its program's name), its names, the script a Node CLI runs, the variables
its sessions set on their children, the login it keeps under a plain name with what
tells its home (`logins`), and whether its
conversation records a `!` shell command (`recordsShell`; Antigravity's doesn't, see
[harness-coverage.md](harness-coverage.md)). The protocol's
`agentName` comes from it, and so do the lists and labels the UI and the runner show, so
the UI reads it without loading any adapter.

Adding a harness:

1. Its row in `contract/protocol/src/harnesses.ts`.
2. Its package, `harnesses/<id>` (`@novadeck/harness-<id>`), shaped like the others, with
   its probes in `src/fixtures/`.
3. Its line in `backend/runner/src/harnesses/registry.ts` (a compile error until
   then) and the runner's dependency on its package.
4. Its lint fence: an override for its folder in `.oxlintrc.json`, and its name in the
   other adapters' and harness-core's (`scripts/harnesses/fence.test.ts` fails until
   then).
5. Its end-to-end setup, its pin, and its cache steps in the E2E workflow (see
   `dev-docs/e2e-testing.md`, "Adding a harness").
6. What stays by hand: its icon in the UI's welcome dialog (a type error until then) and
   its process profile (`frontend/ui/src/terminals/processes/profiles.ts`), its coverage in
   `dev-docs/harness-coverage.md`, and any variable of its hooks' environment the runner's
   `shell/hook.ts` tells nested agents apart by.

A concept every harness has goes in the common set's file of that name; one only a
harness has gets a file of its own, named for it. Sources sit flat in `src/`
(`.oxlintrc.json` refuses `../` imports there). `shell/` keeps shell-specific
startup/quoting; it no longer assembles harness manifests. Public data types live in
`contract/protocol`, with no imports back into provider implementations.

## Agent model

This is the one interface Novadeck's clients see. It lives in
`contract/protocol` as Zod schemas and derived types. It contains no provider
names beyond the finite `AgentName`, and no native identifiers other than the
opaque resumable session ID.

It has three tiers, split by volume so that slow transcript or telemetry traffic
never delays status or attention:

| Tier    | Carried by                                   | Contents                                                                       |
| ------- | -------------------------------------------- | ------------------------------------------------------------------------------ |
| Summary | `TerminalSummary.agent` in `terminals.watch` | Recognized agent, resumable session, root activity, attention count, plan mode |
| Detail  | Per-terminal agent subscription              | Actor tree, pending attention requests, plans, coverage, telemetry badges      |
| Streams | Feature-specific bounded subscriptions       | Transcripts per actor; usage, limits and context per scope                     |

```ts
type AgentSummary = {
  agent: AgentName
  recognizedBy: "launch-intent" | "executable" | "launcher" | "hook"
  session: { ref: SessionRef | null; resume: Availability }
  activity: "working" | "idle" | "unknown"
  planning: "planning" | "execution" | "unknown"
  attention: { pending: number; kinds: readonly AttentionKind[]; precise: boolean }
  revision: number
}

type AgentDetail = {
  summary: AgentSummary
  actors: readonly ActorView[] // root first; children carry parent edges
  attention: readonly AttentionView[]
  plans: readonly PlanView[]
  coverage: FeatureCoverage
  telemetry: TelemetryBadges // small derived values only
}

type ActorView = {
  ref: ActorRef
  role: "root" | "child"
  parent: ActorRef | null // null for root or unresolved parentage
  label: string | null // native description when exposed
  activity: "working" | "idle" | "unknown"
  state: "live" | "ended" | "unknown"
  outcome: "completed" | "failed" | "cancelled" | null
}

type AttentionView = {
  id: AttentionRef
  actor: ActorRef | null // null when attribution is unresolved
  audience: "terminal-user" | "agent" | "unknown"
  respond: Availability // always unavailable in v1
} & (
  | { kind: "permission"; summary: string; resources: readonly string[] }
  | { kind: "question"; prompt: string; choices: readonly Choice[]; freeText: boolean }
)

type FeatureCoverage = Record<
  | "session"
  | "activity"
  | "attention"
  | "actors"
  | "transcripts"
  | "planning"
  | "usage"
  | "limits"
  | "context",
  { level: "unsupported" | "partial" | "complete"; reason: CoverageReason | null }
>

type CoverageReason =
  | "no-native-source" // the harness exposes nothing for it
  | "not-connected" // Novadeck's plugin is not installed
  | "untrusted" // installed, but the harness has not trusted Novadeck's hooks
  | "source-lost" // a source it relies on failed or went quiet
  | "unverified" // this harness version was never probed
```

`ActorRef`, `AttentionRef` and plan IDs are runner-issued opaque identifiers.
Native IDs never reach clients, so provider ID formats cannot leak into client
logic or reconnect semantics.

`attention.precise` is false when the adapter can only report that some request
is showing, without correlation. The UI then shows a qualified hint rather than
a list of requests.

The internal read-only facade that application services use is:

```ts
type AgentObservation = {
  summary(terminalId: string): AgentSummary | null
  detail(terminalId: string, signal: AbortSignal): AsyncIterable<AgentDetailChange>
  transcript(
    actor: ActorRef,
    from: TranscriptCursor | null,
    signal: AbortSignal,
  ): AsyncIterable<TranscriptChange>
  telemetry(scope: TelemetryScope, signal: AbortSignal): AsyncIterable<TelemetrySnapshot>
}
```

Application services authorize the caller before calling it. UI and MCP both use
the same facade. `AgentDetailChange` is a snapshot followed by revisioned
changes; a stale or expired revision forces a fresh snapshot rather than a
replay of hook events. Plans are listed in the detail tier. Their content,
revisions and presentation belong to the shared plan and presentation services
in [Agent operations in Novadeck](agent-workspace.md).

The terminal indicator derives from the summary through one shared resolver:

| Condition                                       | Visible state                                       |
| ----------------------------------------------- | --------------------------------------------------- |
| PTY starting or ended/failed                    | Terminal lifecycle                                  |
| Accepted live agent has pending user attention  | Needs attention (permission/question and count)     |
| Accepted live agent has known turn activity     | Working, idle, or done while its reply waits unread |
| Agent detected, but no usable activity evidence | Not reporting                                       |
| Ordinary shell/program                          | Existing shell/process activity                     |

Working spans the agent's turn, a Stop Novadeck continued included, and, after it, the
subagents it started that run on and will wake it once done;
`TerminalSummary.activity.background` counts what the turn left running, a command too,
which shows but keeps nothing working (see
[Harness coverage](harness-coverage.md#working-past-a-turns-end)). A recognized agent
(Claude Code, Codex or Antigravity in the foreground) with disabled or untrusted
hooks is Not reporting: a muted "○" in its tab and a muted dashed line on its window,
said in words to assistive technology, not process-derived running.
An agent that reported its task done through the MCP `done` tool is done for as long as
that report stands: a green "✓" in its tab and a solid green line on its window, whether
or not the person looks, until they write to it or a message is delivered to it. The
runner decides this (`TerminalSummary.reported`, the same rule as the agents listing's
"reported done"). After a runner restart it comes back for every harness from the session
the runner resumed in the terminal, before Codex or Antigravity bind it again at their
first prompt, and ends with the first binding that ends there. An error turn's mark, and a bare reply's brightened program,
are the client's own, from `TerminalSummary.activity.lastTurn` (see
[Harness coverage](harness-coverage.md#a-finished-turn-and-its-last-reply)) until the
person looks; the runner keeps no unread state.
Codex and Antigravity at their own prompt before their first, their hooks running,
are idle there: `TerminalSummary.ready` names them, until the person presses Enter there, and again should that Enter start nothing within moments (a command such as `/status`). Silence never means idle, and no timeout turns a long
turn idle. Loss of the runner connection is reported separately; clients never
present an old snapshot as current.

The UI uses runner-supplied resume eligibility and agent classification instead
of maintaining an independent resumable-agent list. UI process profiles still
select icons/bodies by stable agent ID; they cannot decide lifecycle semantics.
The runner and the UI ship and update together (while the desktop app is the only
backend; a remote runner will need versioned compatibility), so a change to the
protocol between them updates strict schemas, client types, demo backend and fixtures
together, without compatibility shapes. That covers only the wire between them;
what either keeps on a person's computer carries forward (see
[AGENTS.md](../AGENTS.md#novadeck-has-users)).

## Adapter contract

An adapter is a table of what Novadeck knows about one harness, in the style of
the `describe()` table that used to live in `shell/agents.ts`: static facts are data, behavior is a
few small functions, and optional features are optional fields. A harness
without a field does not have that feature; there is no separate flag.

```ts
/** Where a harness lives on this machine, passed to the fields that need it. */
type Install = {
  readonly env: NodeJS.ProcessEnv // the login environment
  readonly home: string
  readonly platform: NodeJS.Platform
  /** Novadeck's directory for this harness's plugin files. */
  readonly plugin: string
}

/** One harness, as its own files and commands describe it. */
type Harness = {
  readonly id: AgentName
  /** Where Novadeck keeps its plugin, under the plugins directory. */
  readonly plugin: string
  /** Program names that identify it in the foreground or behind a launcher. */
  readonly programs: readonly string[]
  /** Where its installers put the program when it is not on PATH, the one found first used. */
  readonly fallbacks?: (install: Install) => readonly string[]
  /** The one-line command that installs it on a platform, which works in any shell Novadeck starts. */
  readonly installer: (platform: NodeJS.Platform) => string
  /** Its own home, whose presence says it has run here; its program found says it is installed. */
  readonly home: (install: Install) => string
  /** Whether its configuration lists Novadeck's plugin as installed. */
  readonly connected: (install: Install) => Promise<boolean>
  /** Its plugin commands, run in order; a failing one marked `optional` is skipped. */
  readonly connect: (install: Install) => readonly Command[]
  readonly disconnect: readonly Command[]
  /** The shell it runs hook commands in: `sh`, `powershell` or `cmd`. */
  readonly hookDialect: (platform: NodeJS.Platform) => Dialect
  /** The command its plugin runs for a hook event, `hookCommand`'s in that shell. */
  readonly hook: (platform: NodeJS.Platform, event: string) => string
  /** Plugin manifests and hook registrations, relative to its plugin directory. */
  readonly files: (platform: NodeJS.Platform) => readonly File[]
  /** Programs Novadeck's shells put first on PATH while it is connected, as Codex's shim. */
  readonly shims?: (platform: NodeJS.Platform, machine?: Machine) => readonly File[]
  /** The hook environment variable naming its own process, as Claude Code's `CLAUDE_PID`. */
  readonly pidVariable?: string
  /** What a hook report's native `source` says of the session it names. */
  readonly continuity: (source: string | undefined) => Continuity
  /** The launch that starts a fresh session with a task. */
  readonly start?: (task: Task) => Launch
  /** Joins its sources for one terminal run into one stream of facts. */
  readonly watch?: (run: Run, signal: AbortSignal) => AsyncIterable<HarnessEvent>
  readonly transcripts?: {
    readonly read?: (
      actor: ActorLocator,
      from: NativeHistoryCursor | null,
      signal: AbortSignal,
    ) => Promise<TranscriptPage>
    readonly follow?: (
      actor: ActorLocator,
      from: NativeLiveBoundary | null,
      signal: AbortSignal,
    ) => AsyncIterable<TranscriptChange>
  }
  /** The plans one line of its transcript or rollout records, by its own decoders. */
  readonly plans?: (line: string) => readonly { source: PlanSource; at: number | null }[]
  readonly telemetry?: {
    readonly usage?: Reader<Usage>
    readonly limits?: Reader<Limits>
    readonly context?: Reader<Context>
  }
  /** What it observes on this installation, feature by feature. */
  readonly coverage: (found: Found) => FeatureCoverage
  /** How it starts: plain, on a first prompt, or continuing a session (see below). */
  readonly launch: LaunchProfile
  /** How its hooks take agents' messages (see below). */
  readonly messaging: MessagingProfile
  /** How its input box reads off its screen (see "Screen readers"). */
  readonly box: BoxProfile
  /** How its dialogs for requests waiting on the person read and take an answer. */
  readonly dialogs?: DialogAdapter
}

type Command = { readonly argv: readonly string[]; readonly optional?: boolean }
type Launch = { readonly argv: readonly string[]; readonly input?: string }
type Reader<T> = {
  read(scope: TelemetryScope, signal: AbortSignal): Promise<T>
  watch?(scope: TelemetryScope, signal: AbortSignal): AsyncIterable<T>
}
```

Each harness module exports a static table, and only the fields that depend on
this machine take `Install`. That keeps static consumers (resume, plugin files,
hook commands) free of setup state. The registry collects them:

```ts
export const claude = { id: "claude", … } satisfies Harness

export const harnesses: { readonly [agent in AgentName]: Harness } = { claude, codex, agy }
```

Step 1 implements `plugin`, `fallbacks`, `installer`, `home`, `connected`, `connect`, `disconnect`,
`hook`, `files`, `shims`, `resume` and `continuity`. The other fields arrive with
the features that need them.

Two more fields serve the History pane. `conversation(install, session)` says whether a
conversation can still be found, as `found`, `gone` or `unknown`, by `stat` and `readdir`
alone: `gone` only when its file is missing from a real folder that holds such files, and
any other error, an empty store or a link to nowhere is `unknown`. The transcript path the
session reported names its home when a wrapper moved it, and is checked first; `conversations(install)`
gives a scan that reads each folder once for a whole list. Codex reads the day folder its UUIDv7 id names, plus its
neighbours, and `archived_sessions` (an archived thread is found); an id with no date is looked for newest day first, within a budget of folders.
`launch.resumed(claim, seen)` says whether a resume worked from the bound session and
whether the prompt shows (`worked`, `waiting` or `failed`), so the runner never asks which
harness it is. Both are measured in the E2E suite (`resume.e2e.ts`), which fails when a
harness release moves its files.

Use plain objects and functions: no classes, no per-feature `*Adapter` types,
and no generic `execute(capabilityName, unknownPayload)` entry point.

Shared code does everything that is the same for every harness:

- **Inspection.** The service checks `home`, locates `programs` on the login
  PATH (with today's fallbacks), calls `connected`, and records the observed
  version when known. The result is `Found`: config directory, executable,
  version (possibly unknown) and plugin connection. A config directory alone
  does not prove that a CLI or feature is usable. Inspection has no side effects.
- **Setup.** The service runs `connect`/`disconnect` in order with deadlines and
  cancellation, then inspects again, as `createAgents` does today. Failed setup
  is reported, not rolled back. It writes `files` and `shims` atomically under
  Novadeck's directories and rejects paths that escape them.
- **Recognition.** A shared matcher compares the foreground process's
  executable or launcher position with each harness's `programs`, never
  arbitrary arguments. Ambiguous matches stay unclassified. Novadeck's own launch
  intent for the run also counts. On Windows, a manually started agent may stay
  unclassified until a hook reports it, because there is no foreground sample.
- **Availability.** The service derives it from whether the field exists, `Found`,
  `coverage` and live binding state (see
  [Capability support and availability](#capability-support-and-availability)).
  Harnesses do not implement availability functions.

`resume` receives only a session ID that already passed the restricted token
check, and the service picks the harness from `SessionRef.agent`, so a harness
cannot build a command for another harness's session. Resume words are
space-joined only because they are restricted. `start` stays unavailable on a
platform until a launch executor keeps task text as data through that shell (a
verified argument serializer, or `Launch.input` delivered through a
non-interpolating path the harness supports). Task text never goes through the
space-join path.

`shims` replace `codexShim: boolean`: the shell receives every enabled
harness's shims generically. Conflicting program names fail explicitly rather
than depending on registry order.

`SessionRef` is `{ agent, sessionId }`, scoped to the current runner's storage.

### Hook decoders

Hooks do not decode anything. The one hook script, shared by every harness
(`shell/hook.ts`), forwards to the runner:

- the hook event,
- a bounded copy of the harness's payload: long text cut to 4,096 characters but for the
  commands its `commandFields` name, deep or wide values dropped, and the whole report under
  60,000 characters, those commands aside,
- the harness process that ran it,
- the few environment facts that tell nested agents apart.

The harness's `decode` turns that `Report` into normalized events inside the
runner:

```ts
readonly decode: (report: Report) => readonly HarnessEvent[]
```

Decoding in the runner's process keeps decoders ordinary, tested TypeScript beside their
harness, checked against the captured fixtures, with no separate build for the
hook process. The payload travels only over Novadeck's local report socket to
the runner, which already sees the terminal's output. `decode` performs no I/O,
and ignores events it does not use by returning none.

The hook names the harness process through the variable its adapter's `pidVariable`
names, where it sets one (`CLAUDE_PID` for Claude Code; `NOVADECK_PI_PID`, which Nova
extension gives its hooks, as pi runs as `node.exe` on Windows), and otherwise through the
nearest ancestor process with the harness's own name (`/proc` on Linux, `ps` on macOS). It reports `null` where the platform hides it.

The hook answers each harness the way it needs. It prints nothing for Claude
Code and Codex. For Antigravity it prints `{}`, or `{"decision": "ask"}` for
`PreToolUse`, which Antigravity would otherwise read as a denial.

Besides the facts shared with the agent model, decoders give
[Agent messaging](agent-messaging.md) what it needs of a turn:

- `turn-started` has a `cause`: `prompt`, a prompt submitted at the root, with its text
  as `prompt` where the hook names it (any doorbell line left in it removed); `harness`,
  a turn the harness started by itself, as a background task's result (Claude Code's
  `<task-notification>`), a hook's continuation (Codex's `<hook_prompt>`) or a delivery
  of messages, and every Antigravity turn, whose hooks name no prompt; `doorbell`, a
  prompt that is exactly the doorbell's line, with its `nonce`; or `call`, a later model
  call of a turn already running (Antigravity's `PreInvocation` past its first). Where
  hooks name no prompt, `typed-prompts.ts` tells the root's harness-started turn from
  the transcript: a new typed entry makes it `promptStart` of that entry's text, so
  Antigravity's turns go through the same doorbell, continuation and prompt classifier
  as the others'. Whether a turn is the person's submission is messaging's own
  reckoning, in `messaging/delivery.ts`: a `prompt` after their bare Enter within about
  2 s, nothing typed since; a `doorbell` prompt confirms a ring only with its nonce.
- `turn-ended` with `outcome: "completed"` is a root Stop; `background` says work the
  turn started still runs and may start another turn by itself (Claude Code's
  `background_tasks` still running, Antigravity's Stop without `fullyIdle`).
- `turn-idle` is Antigravity's status line showing idle, however its turn ended, with
  `background` while a subagent still runs; without a Stop since the turn began, the
  turn ended abnormally (an Esc or a denial).
- `turn-working` is Antigravity's status line showing work. Within a running turn its
  `running` counts the subagents still running, which shows as the activity's
  `background` while the turn runs; after a Stop it is ignored.
- `telemetry-observed` may name the session's `model` and `effort`: Claude Code's status
  line, Antigravity's hooks' `modelName` (a trailing reasoning level split off as the
  effort), and Codex's `turn_context`. A named model without a level clears the last
  one's; a record of the model alone keeps a clock of its own, apart from the tokens and
  quotas (`telemetry.ts`).
- `file-touched` names a file an actor wrote or edited, from its write and edit tools,
  for the folders a session works in.
- `words-written` says the root agent wrote words (an assistant text, no thinking or tool
  call) at `startedAt`. No hook says it: a harness's `watch` follows its transcript or
  rollout and tells it with `wordsIn`, which reads the line through the harness's own
  `transcripts.items`, so the chat and this agree on what the agent said. It fills
  `activity.wordsAt` while a turn runs.
- `attention-requested` has `writes` where its harness can tell from the call which files
  a permission asks to write: Codex's `apply_patch`, its patch's files from the directory
  it asked in. A `file-touched` that `settles` (Codex's rollout) settles the latest
  permission asked before it whose `writes` name the file, as no hook does for a patch
  Codex ran through its shell. The runner's reducer compares the paths and never reads a
  call's input itself.
- `session-observed` has `compacted` when the harness says it compacted the session's
  context: Claude Code's and Codex's `SessionStart` with source `compact`. Antigravity
  reports no compaction. It nudges the agent to describe its terminal again (see
  [Nudges](agent-messaging.md#nudges)); murmur retitles it only when that summary
  arrives (see [Naming](agent-messaging.md#when-murmur-titles-a-terminal)).
- `session-observed` has `atPrompt` when the harness announced the session as its own
  input prompt came up, past any trust, onboarding or login screen: Claude Code's
  `SessionStart` with source `startup`, `clear`, `resume` or `fork`, and Antigravity's
  status line naming a conversation idle (probed 2026-10-01). Such a session is Ready,
  and may be rung before its first turn (see [States](agent-messaging.md#states)).
- A `prompt-shown` fact says the harness's own prompt shows before any session it names
  in full has bound: Antigravity's status line idle with no conversation yet (its
  adapter's `shown`, read from the status line report), and Codex's terminal title
  holding the run state Ready, and the start of its thread's id (its adapter's `title`,
  read from the title the terminal's screen keeps; Novadeck's Codex shim names the
  title's items, and a title of the person's own with `status` and `thread-id` reads the
  same). It is not a `HarnessEvent`, as it names no session: the terminal manager takes
  it apart. A title counts only while a process of the harness's name runs in the
  terminal's foreground group, which the doorbell checks again as it rings; a stale one,
  as the shell's prompt came after it, is dropped, as is one a later title overtook. For
  a harness with `hooksTrusted` (Codex), it counts only once Novadeck's hooks are trusted
  there, as its app-server's `hooks/list` says, asked with the program and environment
  of the Codex in the terminal where the platform tells (Linux), kept until Codex's
  `config.toml` or Novadeck's hook definitions in its plugin cache change, a failure kept
  a minute. A Codex that can't answer gets nothing before its first prompt. A title
  naming another thread than the bound one ends that binding only when the adapter's
  `startedSession` confirms a new root (Codex's writer lock for that thread, made around
  the title, its id's start at least 23 characters, and held in the terminal's
  foreground group where the platform tells, as Linux and macOS do; elsewhere the lock's
  time and the prefix's length alone tell), with no root turn running as the title came;
  else the session's own `SessionStart` tells at its first prompt.

### Messaging profile

Each harness's `messaging` profile is the data and encoders messaging needs, so no
shared code names a harness:

```ts
type MessagingProfile = {
  /**
   * The hook events that ask, and when each fires: as a turn ends, as a prompt starts it,
   * or as a tool call of the turn finishes (`tool`, which delivers only the lead's messages).
   */
  readonly asks: { readonly [event: string]: "stop" | "prompt" | "tool" }
  /** What a hook prints with nothing to deliver, by event and for any other (`*`). */
  readonly silent: { readonly "*": string; readonly [event: string]: string }
  /** A Stop's answer that continues the turn with a delivery. */
  readonly stop: (delivery: string) => string
  /** A prompt's answer that adds a delivery to what the model sees, apart from the prompt. */
  readonly prompt: (delivery: string) => string
  /**
   * A tool call's answer, for the hook `event` that asked, that adds a delivery to what the
   * model reads next, beside the tool's result. Present exactly where `asks` has a `tool`
   * event; Antigravity's PreInvocation asks before every model call already.
   */
  readonly call?: (delivery: string, event: string) => string
  /** Whether a prompt-time delivery lasts one model call, so each later call gets it again. */
  readonly reinjectPerCall: boolean
  /** Which session its messages are for: the one bound, or the one its status line names. */
  readonly root: "binding" | "status-line"
  /** The key that queues the person's prompt for after the turn, as Codex's Tab. */
  readonly queueKey?: string
  /** Whether a failed turn fires nothing, so its turn may only end with its next prompt. */
  readonly silentOnFailure: boolean
  /**
   * What an Escape in its question dialog does: ends the turn (`interrupts`), or skips the
   * question on screen, the turn going on (`skips`), which ends no turn for delivery or the
   * agent's activity. An Escape in a confirmation ends the turn in all three.
   */
  readonly questionEscape: "interrupts" | "skips"
  /**
   * Whether its box takes a prompt while only work a stopped turn left running runs: the
   * doorbell may ring it then, once its screen shows the box empty.
   */
  readonly promptsInBackground: boolean
  /**
   * Whether it takes its MCP servers' tools only as a turn starts: the doorbell rings it
   * only once Novadeck's server has listed them, and a task never starts it.
   */
  readonly toolsAtTurnStart: boolean
  /**
   * Where its hooks name no prompt (Antigravity's), what a line of its transcript
   * records as typed into its box, with its time and step: from it `typed-prompts.ts`
   * tells a root turn's prompt.
   */
  readonly typedEntry?: (line: string) => UserEntry | undefined
}
```

| Harness     | `asks`                                                                                    | `call` | `reinjectPerCall` | `root`        | `queueKey` | `silentOnFailure` | `questionEscape` | `promptsInBackground` | `toolsAtTurnStart` | `typedEntry`             |
| ----------- | ----------------------------------------------------------------------------------------- | ------ | ----------------- | ------------- | ---------- | ----------------- | ---------------- | --------------------- | ------------------ | ------------------------ |
| Claude Code | `Stop` (stop), `UserPromptSubmit` (prompt), `PostToolUse` and `PostToolUseFailure` (tool) | yes    | no                | `binding`     | none       | no                | interrupts       | yes                   | no                 | none: hooks name prompts |
| Codex       | `Stop` (stop), `UserPromptSubmit` (prompt), `PostToolUse` (tool)                          | yes    | no                | `binding`     | Tab        | yes               | interrupts       | yes                   | no                 | none: hooks name prompts |
| Antigravity | `Stop` (stop), `PreInvocation` (prompt)                                                   | none   | yes               | `status-line` | none       | no                | skips            | yes                   | yes                | `USER_INPUT` steps       |

`call` exists exactly when `asks` has a `tool` entry. A `tool` event fires as a root tool
call finishes, and delivers only the lead's messages, beside the tool's result (see
[agent-messaging.md](agent-messaging.md#the-leads-messages-mid-turn)); `call` encodes
that answer, given the hook's own event name, as both Claude Code's tool events and
Codex's `PostToolUse` take `{"hookSpecificOutput":{"hookEventName":…,"additionalContext":…}}`.
Antigravity has none: its `PreInvocation` asks before every model call, so its
`reinjectPerCall` delivery already carries a lead's message mid-turn. Only `Stop` and
`prompt` events wait the long limit; the relay's `relay.json` lists just those, and a
`tool` event keeps the short one.

The terminal manager follows each terminal's root session as its profile's `root`
says (`backend/runner/src/harnesses/roots.ts`): the bound session; or, for `status-line`, a guess (the
session that bound, then that of the first model call after it bound, or of one
messages wait for) until the status line names the root conversation, which alone
names another. Messaging reads the root from there. The doorbell knows nothing of how a
harness draws its screen, so the profile holds no screen pattern; it adds only whether its
hooks see a prompt's text (see [Agent messaging](agent-messaging.md#the-doorbell)).

### Launch profile

Each harness's `launch` profile is how a terminal starts it, as the words a shell runs:
the program first, then the model and effort `choose` puts right after it. A task's first
prompt and a resumed session start the same way, so no shared code names a program:

```ts
type LaunchProfile = {
  /** How it starts without a prompt. */
  readonly start: readonly string[]
  /** How it starts with `line` as its first prompt; undefined where it may not here. */
  readonly initialPrompt: (
    line: string,
    place: { readonly install: Install | undefined; readonly cwd: string },
  ) => Promise<readonly string[] | undefined>
  /** The words that continue its session by id, with the model and effort chosen. */
  readonly resume?: (session: string, choice?: Choice) => readonly string[]
  /** The model and effort the kept words of a launch set, for an agent opened by its own kind. */
  readonly chosen?: (kept: readonly string[]) => Choice
  /** The models it can start with on this machine, each with the efforts it takes. */
  readonly models: (install: Install) => Promise<readonly Model[]>
  /** The words that go right after its program to start it with this model and effort. */
  readonly choose: (choice: Choice) => readonly string[]
}
```

| Harness     | `start`  | `initialPrompt`                    | `resume`                  | `choose`                                    |
| ----------- | -------- | ---------------------------------- | ------------------------- | ------------------------------------------- |
| Claude Code | `claude` | `claude "<line>"`                  | `claude --resume <id>`    | `--model <m> --effort <e>`                  |
| Codex       | `codex`  | `codex "<line>"`                   | `codex resume <id>`       | `--model <m> -c model_reasoning_effort=<e>` |
| Antigravity | `agy`    | none: started plain, the task rung | `agy --conversation <id>` | `--model <m> --effort <e>`                  |

### Shims and the worktrees folder

Every connected harness has a shim on every platform (`harnesses/*/src/shim.ts`; `claude`,
`codex` and `agy` on Linux and macOS, `.cmd` files on Windows). Besides its own job (Claude
Code's status line, Codex's `--no-daemon` and title), each gives a session the folder where
Novadeck's agent worktrees live (`~/.novadeck/worktrees`, from
`backend/runner/src/worktrees/root.ts`, handed to the shims as `machine.worktreesRoot`), as
`--add-dir=<folder>` (Claude Code: in its settings; Codex: as its writable roots; both below),
but only while that folder exists
as a directory when the harness launches. Agents' worktrees are
outside their starting folder, where all three block writes by default; with the flag the
folder behaves like the project's, under the person's own permission mode or sandbox, and
Novadeck writes nothing to a harness's config. The `=` form matters: Claude Code's
`--add-dir <directories...>` would take a prompt after it as another folder.

- **Claude Code** gets it in its settings instead: while the folder exists, its shim passes
  `--settings <plugins>/claude/worktrees.json`, the status line's settings plus
  `permissions.additionalDirectories: [<folder>]`, in place of `statusline.json`, and never
  `--add-dir`. From 2.1.326 `--add-dir` of a folder it hasn't trusted holds every start and
  resume at "Adding a new directory … Is this a directory you created or one you trust?",
  whose default, "No, exit", ends the session; a folder from its settings asks nothing, and
  merges with the person's own folders and rules. Its changelog says 2.1.326 asks before a read-only git command in a repository that isn't
  the project's or one trusted, and that only `--add-dir` names one; but in the default mode a
  `git -C` asks however the folder is given, on 2.1.325 and 2.1.326 alike, even into the
  project itself, and only a plain `git status` runs unasked (probed 2026-11-17, 2.1.325 and
  2.1.326, `e2e/probes/add-dir.e2e.ts`, `e2e/probes/add-dir-git.e2e.ts`;
  `e2e/worktrees-folder.e2e.ts`). Without either settings file
  it passes neither; it never passes a second `--settings`, which would replace the first.
  Its commands (`mcp`, `plugin`, ...) run unchanged.
- **Codex** gets it as its writable roots instead, ahead of any command (the interactive
  session, `resume` and `exec` take it): `-c sandbox_workspace_write.writable_roots=[<folder>,
  …the person's own]`, the setting Novadeck writes to `<plugins>/codex/writable-roots.txt`, and
  never `--add-dir`. Codex 0.163.0 and later (to at least 0.169.0) exit at `--add-dir` under a
  read-only sandbox, as with `-s read-only`, `sandbox_mode = "read-only"`, or its default in a
  folder not yet trusted ("Ignoring --add-dir … because the effective permissions do not allow
  additional writable roots"), where the setting is only unused; 0.160.0 to 0.162.0 went on
  (probed 2026-11-17, `e2e/probes/codex-roots.e2e.ts`; `e2e/codex-worktrees.e2e.ts`). A `-c`
  replaces the config's list rather than adding to it, so the runner reads the person's own
  roots from `config.toml` (`CODEX_HOME`, else `~/.codex`; read, never written), again as it
  changes, and puts them in too. A profile replaces the base config's roots with its own and
  the setting would replace a profile's, so with `-p`/`--profile` the shim passes none. Not
  merged: roots from a project's `.codex/config.toml`, from the person's own `-c`, or from a
  `CODEX_HOME` set only in their shell, not the app's. `codex agents` and `--remote` run
  unchanged.

  From 0.178.0 a thread keeps its own permissions and folders, which a `resume`'s or a `fork`'s
  roots would replace or have refused: a fork given any (`-c sandbox_workspace_write…`,
  `--add-dir`) exits "Cannot verify custom rules or additional directories when forking a saved
  thread.", and a resume that gives `--add-dir` beside roots or permissions of its own exits
  "Cannot confirm --add-dir in the current workspace before resuming." So for a `resume` or a
  `fork`, its subcommand as Codex reads one (the first word that is neither an option nor an
  option's value, by `takesValue` in `options.ts`: `codex -C resume` is a fresh session; cmd's
  shim reads back the words cmd split at `=`), the shim asks the real codex its version first (`codex --version`, `keepsFrom` in
  `shim.ts`), and gives 0.178.0 or later no roots. There a resume has the roots and sandbox its
  thread was saved with, a thread of 0.177.3 too, and a fork has its parent's sandbox and approval
  policy but none of its writable roots: neither the worktrees folder and the person's own nor
  `--add-dir`'s (probed 2026-12-17, 0.178.0 and 0.177.3, `e2e/probes/codex-resume-keeps.e2e.ts`,
  `e2e/probes/codex-fork-roots.e2e.ts`). Novadeck's own resume puts the flags it gives back that
  such a thread keeps (`threadKeeps` in `index.ts`: `--add-dir`, `--sandbox`, the full bypass, a
  `-c` of a permission key) last, after its `-c tui.resume_cwd=session`, and for 0.178.0 or later
  the shim leaves out every word between that mark and the session, the last word; an older Codex,
  which forgets them, is still given them. It goes by the Codex the shell runs rather than the
  version the session was bound with: a session saved on 0.177 and resumed after an update would
  otherwise be given flags its Codex refuses. Once resumed so, its process tells none of them, and
  its saved row drops them (`mergeLaunch`), so a later downgrade resumes it without them.

- **Antigravity** leaves its own subcommands (`agy mcp`, `agy update`) unchanged on Linux and macOS. On
  Windows its cmd shim adds it with or without the cmd.exe pass-through's folder on PATH, and
  passes every command the flag. It gets the flag only where the folder sorts after the one it
  starts in, see below.

An added folder must sort after the session's own. Antigravity orders its workspaces, its own
folder and those added, by path, byte for byte and case and all, and tells the model the first
is the "Command Working Directory" its commands run in, which `run_command` takes as its `Cwd`.
So an added folder that sorts first takes the session's place: `~/.novadeck/worktrees` ahead of
a project in the home (`.` sorts before letters, and `C:\Users\…` before most of a Windows
machine), and ahead of a worktree in it whatever the platform, as a folder sorts before what it
holds; there agents were told to work in the worktrees folder itself (probed 2026-11-23, 1.5.13,
`e2e/probes/agy-worktrees-folder.e2e.ts`). Its shims pass the flag only where the folder sorts
after the folder they start Antigravity in, and never from inside it (`posixAdd` and `cmdAdd`
in harness-core's `shim-root.ts`): the POSIX shim compares `$PWD`, which Go reads as the
working directory, with `LC_ALL=C sort`; cmd orders strings by the locale's rules, so the cmd
shim asks the relay (`novadeck-relay after <folder> <cwd>`, `backend/relay/src/order.rs`), and
gives none where the relay can't answer. Where the flag isn't given, writing in a worktree from
the project asks, with Antigravity's "outside workspace" reason, as before the flag. Nothing
else stands in for it: `--settings` takes `permissions.additionalDirectories` and does nothing
with it, refuses a top-level `additionalDirectories`, and a `write_file(<folder>)` rule lets
every write there run unasked in every mode; and the folder can't go in with another case (a
lower-case drive letter would sort it last on Windows), as whether a file lies in a workspace
heeds case too, so the folder would hold none of the paths an agent is given.

An added folder isn't where a session runs. Antigravity lists it in each hook's
`workspacePaths` beside its own folder, in order of path (probed 2026-11-17, 1.5.9:
`~/.novadeck/worktrees` ahead of a project in the home, as `.` sorts before letters), so its decoder (`workspaceOf` in
`harnesses/agy/src/decode.ts`) leaves out every folder the process's own words gave with
`--add-dir` (`Report.launch`, read by `addedFolders` in harness-core's `decode.ts`) and takes
what remains only when it is one folder. With more, as in the person's own several workspaces,
or none, as where it works inside the added folder, its hooks name none, and its status line's
`cwd` and the terminal's tell it. Taking the first had moved the terminal, and so the folder `open_agent`
opens a teammate in and a resume runs in, to the worktrees folder. A session saved so keeps
that folder, which no agent works in (worktrees are below it): read back, as History resumes it
or the session reports again, it gives way to the terminal's (`sessionFolder` in
`backend/runner/src/worktrees/root.ts`), and no saved row is rewritten. Claude Code and Codex
report their process's own folder (`cwd`), which the flag doesn't change.

The shims also let a session run Novadeck's own MCP tools without asking, for that launch
alone, writing none of the person's files. Every way a session starts goes through them: typed, `open_agent`'s
line (`taskCommand`), the app's own launches and every resume are command lines run in a
Novadeck shell. So the allow is added afresh at each start and resume, and is none of the flags
`LaunchProfile.kept` carries over (each harness's `launch.test.ts` pins that), so no resume
depends on its harness remembering it. Each is probed in `e2e/probes/tools-unasked.e2e.ts`,
which runs the harnesses past the shims, and the e2e seeds allow nothing, so every scenario's
Novadeck call goes through the shim.

- **Claude Code** gets `--allowed-tools=mcp__plugin_novadeck_novadeck` (`allowNovadeck`),
  which names the plugin's server and so covers each of its tools. It adds to the person's own
  `--allowed-tools`, and in the `=` form it takes one value, so a prompt after it stays the
  prompt. Plan mode asks all the same, as it does for a rule in settings.json.
- **Codex** gets `-c plugins.novadeck@novadeck.mcp_servers.novadeck.default_tools_approval_mode=approve`
  (`approveNovadeck`), beside its title's `-c`. The key's plugin goes bare: in TOML's quotes it
  still asked.
- **Antigravity** gets `--settings <file>` holding `permissions.allow`: the person's own rules
  from `~/.gemini/antigravity-cli/settings.json` (`%USERPROFILE%` on Windows) with
  `mcp(novadeck_novadeck/*)` (`allowNovadeck`) added. A list given there replaces theirs for the
  session instead of adding to it, so it must carry theirs; their `deny` and the rest stay theirs.
  At each launch the shim runs `novadeck-relay allow <settings.json> <rule> <file>`, which reads
  their file, never writing it, and writes `allow/<terminal id>.json` in the shell files (emptied
  as the runner starts, before any shell), exiting non-zero where it can't read their rules (a
  file that isn't a JSON object, a `permissions` or `allow` of another kind) or write its own:
  then nothing is passed, and Novadeck's tools ask as before. Without a home, nothing is passed
  either. A rule they persist mid-session
  reaches the next launch; a `--settings` they pass themselves replaces Novadeck's. Neither a
  PreToolUse answer of "allow" nor its `permissionOverrides` keeps the dialog away. For it, the
  Windows shim is there whenever Antigravity is connected, no longer only beside the worktrees
  folder.

### Launch marks

Each shim says when it starts a session: just before it runs the real program, on the session
path only, it sends the terminal a private OSC naming the terminal and the agent,
`ESC ] 6973 ; launch ; <NOVADECK_TERMINAL_ID> ; <agent> ESC \` (`posixLaunch` and `cmdLaunch`
in `harnesses/core/src/launch-mark.ts`). The terminal's host reads it (`launchOf` in
`libraries/terminal/src/shell/osc.ts`) and tells the runner (`launched`), whose startup watch
takes it as the typed agent until the shell's prompt shows again, where the foreground program
names no other (see
[Agent messaging](agent-messaging.md#startup-screens)). It names an agent where nothing else
does: on Windows ConPTY names only the shell as a terminal's foreground program, macOS names
an installed Claude Code by its version, and anywhere a script of the person's own that
starts one is named after itself.

- A harness's other commands send nothing (Claude Code's `mcp`, Codex's `agents` and
  `--remote`, Antigravity's `plugin`), nor does a harness that isn't connected, as its shim then
  runs it as it is: with no hooks of Novadeck's, there is nothing for the mark to report.
- The POSIX shims write it to `/dev/tty`, never to stdout, which a pipe may be reading, and only
  while stdin is a terminal, as an agent's own tool shell mostly has none. Where it has one, as
  Codex gives its commands a terminal of its own, the mark goes there, into that command's
  output, never to Novadeck's terminal. The cmd shims write it to `con` with `set /p`, which
  adds no line break; cmd can't tell whose input it has, so the runner takes only the first mark
  after a prompt, as an agent may start another in its tool shell, unless the foreground program
  names another agent, as one started after the last ended in a nested shell.
- The runner takes a mark only for its own terminal's id, from the terminal's current run, with
  no session bound. A program that prints one in the terminal does no more than a program named
  after that agent would: the watch reads that terminal's screen and may ask its harness, reading
  settings only, whether Novadeck's hooks run. Printed ahead of an agent's own mark, it stands in
  for that agent until the prompt, where the foreground program doesn't name it.
- In tmux the shim runs, but tmux keeps the mark to itself, so an agent there is found once its
  session binds.
- `backend/runner/src/shell/launch-mark.test.ts` runs each shim in a real pty, through the
  ConPTY Novadeck ships on Windows; `e2e/startup.e2e.ts` starts each agent opened, typed and from
  a script of the person's own.

## Screen readers

Two adapter fields read a harness's TUI off the screen, and shared code knows no marker,
rule, footer or placeholder of any harness: `box` and `dialogs`.

`box` is where the harness's input box is read, for what a prompt needs: whether it is
empty, what it holds, and whether it is in its shell mode (`!`). A `BoxProfile`
(`@novadeck/tui-input/box`, `libraries/tui-input/`, which also holds the shared readers
`ruledBox` and `markedBox`) has `read(screen)`, which finds the box on a `ScreenText`
(rows, the rows with dim cells blanked, the cursor, the columns) and says its `mode`, told
by the marker leading its first row and checked against the harness's footer;
`collapsed(box)`, which tells the placeholder a long paste shows as; `collapses(text)` and
`room(rows)`, which say before a paste whether it will collapse and whether it fits;
`shell`, whether a command shown as a placeholder runs as the text it stands for, and the
footer reading; `queued(screen)`, which tells messages the person queued behind a turn;
and for a harness that puts text back in its box (an interrupted prompt, queued messages),
`clear(box)`, the keys that clear it. The terminal manager's prompts and interrupt use it.

`dialogs` (`DialogAdapter`) reads the dialogs of requests waiting on the person, and says
what keys answer them. Its answers go through the terminal manager's answer driver, which
also knows no harness.

Both fail closed under one rule: a reader recognises what it reads in full, or returns
`undefined` (or nothing). It never guesses from a screen it only half knows (a dialog, a
picker, a shell's prompt after the agent exited, a box whose first row has scrolled off, a
box whose footer says shell mode over a prompt marker), because what follows from a read is a keystroke,
Enter included, that runs what the box holds or answers a dialog. A prompt or an answer
that can't read what it needs writes nothing and is refused (`CONFLICT`), and the chat
falls back to the terminal, where the person sees what the agent shows. The thresholds and
drawings each reader rests on are probed, with fixtures from real screens
(`harnesses/*/src/fixtures/input-box.probe.json`, `shell-mode.probe.json`, `ask.probe.json`;
`e2e/probes/`); see [Harness coverage](harness-coverage.md).

### Why a read refuses

A reader's rejection is `return refuse("<dialog>.<step>.<n>")` (`@novadeck/harness-core/dialogs`),
not a bare `return undefined`: the call returns `undefined`, and notes its code in the trace that
`explain(fn)` opened, if one is. `explain(() => adapter.read(rows, facts))` gives `{ result,
refusals }`, the codes in the order the readers that looked at the screen stopped at. Read
them as a path, not by the last: a reader that tries several dialogs notes each one's, and a
wrapper adds its own after (Codex's `dialogs.read.1`, Claude's `permission.permission.5`), so
the one that decided is usually the first specific to the dialog the request asks. Nothing
changes in the hot path: with no trace open `refuse` is a null check. A code is a static string
literal, `question.questionScreen.3` (the dialog's file, the function, the nth rejection in it),
never built from the screen or the request, so the runner may log it; keep it that way, and add a
new rejection as the next number in its function. Answer-time rejections (`keys`, `prompt` and
what they call) stay bare: the answer driver logs why an answer failed. Each harness's
`refusals.test.ts` has the guard (`refusalProblems` in `@novadeck/harness-core/testing/refusal-guard`:
static codes, none twice, no bare `return undefined` in a read), and replays a saved dialog.

The runner runs the read once more under `explain` only when a request's dialog turns raw, and logs
the codes once (`dialogs.unread`, see `libraries/log/README.md`); a saved dialog (`agents.saveDialog`)
carries them too, with the screen, to become a fixture.

### Answer driver

The answer driver (`terminals/answers.ts`) answers a request through its `DialogAdapter`
(see `agents.answer` in [Backend API](backend-api.md) for the contract), and knows no
harness.

- **Reading the dialog.** It holds the person's keys and waits for the screen to hold still
  on two reads 100 ms apart. It reads the screen, again for up to 3 s before refusing a
  dialog that may be half drawn, and has the adapter recognise the dialog in full as the
  request's: its question and options, and its command or file against what the hook said.
- **Pressing keys.** It presses the keys the adapter gives for the answer: digits as the
  screen numbers them, and text as one bracketed paste where the screen takes it. Between
  moves it waits on the adapter's own `until` checks of the screen. Every `type` step is
  followed by one that checks the words showed in the adapter's field; an adapter whose
  steps would type without one is an internal error, and nothing is pressed. Each key goes through the person's key
  bookkeeping, as `agents.prompt`'s do, inside `Messaging.pressing`, so messaging takes the
  keys as Novadeck's and they leave no draft, unless the answer then fails
  (dev-docs/agent-messaging.md, "What counts").
- **Confirming.** It waits up to 5 s, on a screen that held still on two reads, for the
  adapter to see the dialog go as the answer should have it go, or for the request to be
  gone (its hook said it was answered). An answer also counts as taken where the screen no
  longer reads as the request's dialog and reads as another waiting request's (queued
  permissions).
- **The person's keys.** What the person typed meanwhile is dropped, not replayed after, and
  counted as theirs only if delivered. The terminal's own replies (cursor-position and
  device-attribute answers, focus reports) are never held. The mouse's wheel and motion
  reports, which Claude Code and Codex turn tracking on for while a dialog shows, are
  dropped while the answer holds the keys. The hold, and the window's resizes with it, last
  as long as the answer's waits need (up to 10 minutes), not the doorbell's and prompts'
  short caps.
- **Twins.** Requests of the same agent (root, or the same subagent) that ask the very same
  thing (kind, tool, input, and the directory their hook said, else the terminal's) and
  read the same dialog are interchangeable. The dialog shows on each, an answer goes
  through either, and the hook of either resolving counts as taken. The request the answer
  went through is left waiting where the same dialog shows again at once: a harness folds
  identical calls into one request, as Codex's queue of two identical commands does, so the
  second is answered through it again. Requests that differ in any of those, a subagent's
  and the root's among them, stay unanswerable while one screen reads for both. A twin's
  vanishing counts as taken only where the screen moved on from the dialog read before the
  keys.
- **Limits and raw dialogs.** What an adapter reads is cut to the protocol's limits before
  it shows (a long question or description). Novadeck never cuts a `choices` `detail`: one
  past 64 KiB reads as nothing and shows raw, as does a dialog whose ids or counts exceed
  the limits. A harness may cut its own form: Codex's cuts any long value, and for its
  task tools alone the `detail` tells that form as it is, `...` and all.
- **Short chat tiles.** While chat shows, the terminal behind it keeps extra vertical room
  at the pane's actual width, without enlarging the tile. Claude can otherwise discard a
  question's header from its alternate screen in Grid: the captured question reads at
  60 columns by 40 rows but not at 60 by 20, and neither buffer keeps the missing header.
  Showing the terminal restores its normal fit. Dialog recognition stays strict, and a
  question that still doesn't fit keeps the raw fallback.
- **Commands taller than the screen.** A dialog shows only part of one: Claude Code's end
  (its header scrolled away), Codex's and Antigravity's start, up to a mark that says more is
  hidden. That part must be the request's own command, whitespace aside, and the `detail` is
  then the whole command as the request tells it, for the screen never can: a hook's report
  keeps the fields its harness names in `commandFields` whole, where all its other text is cut. Codex's options
  may be pushed off the screen too: the last it has room for is dropped where it is cut, and
  its no, where none shows, is the key its footer names, and with neither it reads as nothing.
  Antigravity's status line names no call, so unless the turn's rows above the dialog show and
  name no other call going on, its `detail` is the screen's own cut words. A request raw for good (locked) still keeps another's
  identical-looking dialog from being answerable; an answered one doesn't. An answer to a
  request whose dialog shows `raw` without a lock (the screen reads as nothing now) is a
  `CONFLICT` that locks nothing. Request dialogs only show raw, for want of one the adapter
  reads, once the screen has been still for 1.5 s and the request pending for 2 s, or once it
  has gone 6 s without reading one whatever it does, as a dialog may tick (Claude Code counts
  down), and it then takes new text only every 6 s until the screen is still: a harness
  may run its hooks (ours included) before it draws a dialog.
- **Follow-up words.** Where the answer's words go on as the agent's next prompt, they are
  given in the same input-queue entry once the dialog took its key and the screen settled.
  For up to 10 s it tries again while the agent can't take a prompt for a reason that
  clears by itself (a request still pending). It gives up at once on one that won't (a
  draft in the box, no box, too tall, shell mode), and then the call is `WORDS_NOT_SENT`.
- **Forms and directories.** A form's keys come from the adapter with the whole answer, and
  a harness that raises no request for a form (Codex) shows none. Adapters get the
  session's working directory (`cwd`) with each request, to resolve the paths a dialog
  shows.

## Where sources merge

Each harness can offer several native sources for the same run: hook
invocations, a structured event stream, transcript/session files. They must be
joined in exactly one place.

**The harness's `watch` is the only place where native sources are joined.** It
runs per terminal run, starting from a provisional launch identity before any
native session ID is known. Its `Run` holds that identity, the run's `Install`,
bounded read ports, the `capturePlan` port, and the bounded feed of
authenticated hook records for that run, decoded by its harness. It merges that feed with any
native streams or readers it owns and emits a single normalized fact stream. A
hook-only harness forwards the feed.

Within that stream the harness owns everything that needs native knowledge:

- Deduplicating the same fact reported by a hook and by a file reader.
- Ordering by native turn/event/request IDs where they exist.
- Giving each actor a stable `actorKey` for the run, so a hook's subagent ID and
  a transcript file's sidechain name the same actor.
- Emitting an `ActorLocator` that its `transcripts` and `telemetry` fields accept
  later. The service passes it back opaquely; it never interprets it.

Stateful reconstruction lives in a source-local reducer with a service-owned
lifetime, never in mutable module globals. When the harness cannot order or
correlate two reports, it emits unknown or partial observation instead of
choosing one.

The service does not merge sources. It owns only what spans runs or needs
Novadeck policy:

- Authenticating hook records before they enter a run's feed.
- Session acquisition and replacement, and binding invalidation.
- Mapping run-scoped `actorKey`s to durable `ActorRef`s, including joining a
  resumed session's history to the same native conversation.
- Rejecting late output after the run, binding or integration generation it
  belongs to has been invalidated.
- Serializing accepted state per terminal and publishing revisions.

Accepted hook records reach state only through the run's feed. There is no
second direct path. Source failure invalidates only the coverage that source
declared.

## Events, identity and live state

Normalized events express facts with an explicit subject. Timestamps and run
authentication belong to the envelope, not provider payloads.

```ts
type Subject =
  | { scope: "root"; actorKey: string; sessionId: string | null; instanceId: string | null }
  | {
      scope: "child"
      actorKey: string
      parentActorKey: string | null
      locator: ActorLocator | null
      sessionId: string | null
    }
  | { scope: "unattributed"; actorKey: string; sessionId: string | null }

type SwitchEvidence =
  | { kind: "native-switch"; previousSessionId: string | null }
  | { kind: "same-root-instance"; instanceId: string }
  | { kind: "conversation-observed" }

type SessionEvent =
  | { type: "session-observed"; subject: Subject; cwd?: string }
  | {
      type: "session-switch-candidate"
      subject: Subject & { scope: "root" }
      evidence: SwitchEvidence
    }
  | { type: "session-ended"; subject: Subject & { scope: "root" } }
  | { type: "actor-discovered"; subject: Subject; label?: string }
  | { type: "actor-ended"; subject: Subject; outcome: "completed" | "failed" | "cancelled" }

type ActivityEvent = { subject: Subject; turnId: string | null } & (
  | { type: "turn-started" }
  | { type: "turn-ended"; outcome: "completed" | "interrupted" | "failed" }
  | { type: "attention-requested"; request: Attention }
  | {
      type: "attention-resolved"
      requestId: string
      outcome: "allowed" | "denied" | "answered" | "cancelled" | "expired" | "unknown"
    }
  | { type: "attention-observed"; kind: AttentionKind; audience: "terminal-user" | "unknown" }
  | { type: "observation-lost" }
)

type PlanEvent = { subject: Subject } & (
  | { type: "planning-changed"; mode: "planning" | "execution" | "unknown" }
  | { type: "plan-observed"; planKey: string; source: PlanSource; sourceRevision: string | null }
  | { type: "plan-review-requested"; planKey: string; sourceRevision: string | null }
  | { type: "plan-ended"; planKey: string; reason: "completed" | "abandoned" }
)

type HarnessEvent = SessionEvent | ActivityEvent | PlanEvent
```

[Harness coverage](harness-coverage.md) measured these shapes against the
installed harnesses. Native `source` values, tool names and event names never
reach the shared reducer. `null` means missing evidence. `attention-observed`
has no correlation, so it produces an imprecise attention hint and never a
response target.

No harness gives a permission request its own id. Claude Code and Codex fire
`PermissionRequest` right after the `PreToolUse` of the same call, but it carries
no `tool_use_id`, so the `requestId` is derived from the actor, the tool and a
hash of the call's input (`callId`), as the call's `PostToolUse` derives it too.
Two identical calls asked at once share one id and count as one request, which
the first one's result settles. Antigravity shows one confirmation at a
time, and its status line's `tool_confirmation_pending` names no step, so its
request is the fixed `confirmation`, resolved when a later snapshot shows the
agent working without it. A matching tool result resolves the request as
`allowed`.

Codex 0.167.2 can omit `PostToolUse` for a code-mode `exec_command` that yields a running
session, even after an automatic approval and the command's exit. Its rollout's completed
`CommandExecution` item then settles the exact actor's `Bash` request by command, with the
same timestamp fence as a hook. A failed execution also settles it; a user shell command,
an unfinished command or a declined request does not. This fallback waits for completion:
it cannot infer approval while a yielded command is still running.

With `approvals_reviewer = "auto_review"`, Codex fires `PermissionRequest` for every
escalated command or patch its reviewer judges, though the person is never asked (probed
2026-12-13, 0.177.3, `e2e/probes/codex-ask.e2e.ts`'s "auto-reviewed … denial" probes,
fixtures/rejected.probe.json). One the reviewer rejects fires no `PostToolUse` and writes no
completed item, and the rollout reader (`rejections.ts`) settles its request as `denied` from
what the rollout does say, for the root in its rollout and for a subagent in the subagent's own:

- A command's call output says `exec_command failed: CreateProcess { message:
  "Rejected(\"…\")" }`, as a `PermissionRequest` hook's deny writes too. A plain
  `exec_command` (or `shell_command`, assumed alike, not probed) names its call id, whose
  arguments name the command, so its request is settled exactly.
- A code-mode `exec` script's output names only the script, and a script may yield (`Script
  running with cell ID N`) and run on, its later output that of the model's `wait` on that
  cell. Once the script has ended, no command it asked about still waits on the person, so
  if its outputs told of a rejection, every command its JavaScript writes as a string literal
  (a whole `cmd:` value) is settled exactly (one the reviewer allowed settles with its item
  too). Each rejection beyond those, for a command the script builds as it runs (a template
  string with `${…}`), settles the actor's oldest `Bash` request asked since the script's
  call (`since`, a second early for the two clocks), which may be another script's where two
  run side by side.
- A patch writes a `FileChange` item `declined`, named by its call id. A shell's heredoc or an
  `apply_patch` call names the patch its request does, so it is settled exactly; a script's
  is named by an id of its own, and settles the actor's oldest `apply_patch` request.

While the reviewer decides, which takes seconds (6–7 s on the owner's machine), its request
waits on no one the person can answer, so it asks nothing of them: the agent shows working,
with no `!`, ping, Inbox entry or unreadable dialog. Every `PermissionRequest` is
`reviewable`, as the reviewer was seen to decide a command (`Bash`), a patch (`apply_patch`),
input to a running command (`write_stdin`) and an MCP server's tool, and so is
`request_permissions`, asked from its `PreToolUse` (probed 2026-12-15, 0.177.3, "auto-reviewed
… mode …: allow|deny" in the same probes, fixtures/reviewed-calls.probe.json); a question
stays the person's. The rollout says who
decides from each turn on: `turn_context`'s
`approvals_reviewer` under a policy the reviewer decides (`approval_policy` is `untrusted` in a
project marked so, where Codex names the reviewer but asks the person), or the
`thread_settings_applied` a mid-session `/permissions` change
writes (`reviewer-observed`, `auto_review` or `user`). The runner's activity marks a
reviewable request asked under `auto_review` as `reviewing`, even when its hook arrives
before the rollout's record is read, and leaves it out of the attention count, the requests
clients see, what blocks a prompt or a message, and the dialogs it reads raw. It settles as
any request does: allowed by its `PostToolUse` or completed item, denied as above. A request
keeps the reviewer it was asked under when `/permissions` changes it later. Codex never hands
the person a request its reviewer fails on: an answer it can't read, a refused call and no
answer before its deadline (about 90 s) all reject the command, whose output says "automatic
approval review could not be completed" or "did not finish before its deadline", settled as a
denial (probed 2026-12-13, 0.177.3, `codex-ask.e2e.ts`'s "auto-reviewed slow exec approval"
and "auto-reviewed exec with a … review" probes, `fixtures/reviewer.probe.json`). Should a
reviewing request's own approval dialog show all the same, the dialog tracker reads it there
(`dialog-shown`) and it waits on the person from then on, as any other, unless another
request reads the same dialog, which is then that one's. An approval the adapter knows by its
title or options but can't read (`DialogAdapter.shows`), as `write_stdin`'s or a long MCP
form, is handed over too, and shown raw: a connector's own `approvals_reviewer` may send its
tools to the person whatever the session's says. One a Codex release words anew hands nothing
over: the request stays the reviewer's until it settles or its turn ends.

Input to a running command fires no `PostToolUse` and writes no item once decided, whoever
decides it (same fixture). Its call's output settles its request, by the session and the input
it names. A code-mode script's output names neither, so a script's end settles every
`write_stdin` request its actor asked since the script was called (`every`), where the script
names the tool or runs a stored helper (`load(…)`), which may. Of several such scripts side by
side, the last to end settles them all, and of the same input sent twice side by side, which asks
as one request, the last call's output does.

A call Claude Code's auto mode classifier blocks leaves no request waiting, its turn still
running (`e2e/probes/auto-mode-denial.e2e.ts`, 2.1.346). Antigravity raises a request only
from a status line showing a confirmation waiting on the person (`tool_confirmation_pending`),
so what its auto-mode judge decides alone raises none (by code reading, not probed). opencode
and pi have no reviewer.

Denials differ by harness:

- Codex fires `Interrupt` for the turn.
- Claude Code fires nothing, but its transcript records the denied tool result and the turn's end.
- Antigravity fires nothing.

Codex's `Interrupt` resolves such a request as `cancelled`. Claude Code's
transcript ends it as `unknown`: a denial and an approved call interrupted with
Esc leave the same records. Approval itself is seen only when the tool
finishes, so the attention view uses `claude agents --json` (`busy` versus
`waiting`) for Claude Code and `tool_confirmation_pending` for Antigravity to
stop showing a request once the person has answered it. Without such evidence, the
actor moving on resolves the request as `unknown`: the root's next turn start or end,
or a subagent's stop or its turn's abort. Neither a subagent's next request nor its
result for another call counts: its parallel calls may show several dialogs at once,
and that call may have run alongside the one asked about. A request answered with no
report otherwise waits until its subagent stops, as the person missing a ring is safe
and a ring onto a live dialog is not. A subagent's row means a subagent with a turn
running, and it ends with what ends that turn on each harness, not only its stop hook
(probed 2026-11-20 on Claude Code 2.1.328, Codex 0.170.0 and Antigravity 1.5.12,
`fixtures/subagent-ends.probe.json` of each and Antigravity's
`subagent-ends-status.probe.json`):

- Claude Code: `SubagentStop`; the root's `TaskStop` of an agent (its result's `task_type`
  is `local_agent`), which fires no `SubagentStop`; and its `Stop` and `StopFailure`, whose
  `background_tasks` list every running subagent, nested ones too, so one started before
  that list and left out of it ended unseen, as one the person stopped from Claude Code's
  task list and the children that died with it do (`subagents-listed`), and one listed that
  Novadeck doesn't hold runs, with the `agent_type` the list gives, unless its end came after
  the list was made. A hook that lists no tasks, as an older release's, tells nothing. A
  `SendMessage` that resumes a stopped one fires `SubagentStart` again, under the id it
  kept. The root's Escape leaves the subagents its turn started running, as 2.1.328
  launches every `Agent` call in the background (`keepsSubagents` on the transcript's
  interruption record); each ends with its own `SubagentStop`.
- Codex: `SubagentStop`; the root's `close_agent` (its input's `target`), which fires no
  `SubagentStop`; and its own rollout recording `turn_aborted`, as Esc on its request and
  the close do, with no hook. Its thread stays open, and a later turn of it (`send_input`
  after a close, an abort or a stop) fires no `SubagentStart`, only its `UserPromptSubmit`
  with its `agent_id`, which starts it again. The root's `Interrupt` leaves the subagents
  it spawned running (`keepsSubagents`). The adapter's `watchActor` follows each running
  subagent's own rollout (found beside the root's by its id) from its start, as its
  harness `watchesRunning`, and stops once it ends or the binding does.
- Antigravity: no hook names a subagent; its status line lists them with a `status`, and
  one killed (`manage_subagents` kill or kill_all) or whose model call failed shows as
  `completed`, which counts as ended, as `killed`, `stopped` and `cancelled` would.

A stop settles that subagent's requests asked by then, at the stop's time; one that comes
twice (Codex's close and its rollout's abort) settles nothing more. A late hook of a turn
already ended (its start older than the end) doesn't bring the subagent back; a later turn
does. A Claude Code background subagent's denied request, or one whose prompt timed out,
fires no hook either, and it runs on to its `SubagentStop`; while its request waits, its
own transcript (`<session>/subagents/agent-<id>.jsonl`) records the call's result, which
settles that request at the result's time, as the root's transcript does the root's.
A subagent asking that Novadeck never saw start, as its start came before the binding or its harness reported its
stop at a turn's end, counts as running from that request on, unless a stop after the
request says it is over. At most 32 subagents are listed; with that many running a further
one isn't, and its request settles at the root's next turn start or end.
Claude Code's `AskUserQuestion` goes through
`PermissionRequest` too, so the attention kind comes from the tool name.

Novadeck's Antigravity hook must answer `PreToolUse` with
`{"decision": "ask"}`: Antigravity reads an answer without a decision as a
denial.

`same-root-instance` needs a process identity from the hook. Every harness
provides one through the hook's process ancestry: Claude Code sets
`CLAUDE_PID`, a Codex hook's parent is `codex`, an Antigravity hook's
grandparent is `agy`, and pi's extension gives its hooks `NOVADECK_PI_PID` (on
Windows its process is `node.exe`). The hook host reports the nearest ancestor whose
executable is the harness. Environment variables alone never prove it, since
a hook inherits every ancestor harness's variables; pi's extension gives its variable
only to its own hook commands, never to pi's tools, so nothing below pi inherits it.

Interruption reaches Novadeck differently per harness: Codex fires `Interrupt`,
Claude Code's transcript records the interruption, and Antigravity reports it
only through its status line's `agent_state` returning to `idle`. Without such a source, a turn
stays `working` until its next event, and activity coverage is `partial`. A turn's end
whose hook never reported comes from the same records: Claude Code's transcript records
each time a turn's Stop hooks ran, and Codex's rollout each turn's end, a failed one
too, by the turn's id.

Keep a durable resume reference separate from an ephemeral live binding. A
binding is runner lifetime, terminal ID, run, a service-issued binding ID, the
accepted session and its observation state. Returning to the shell, restarting,
exiting, switching sessions or disabling the integration invalidates it. Persist
session identity and resume metadata, never `working` or pending attention.

Session acquisition is service policy:

- `session-observed` establishes an owner only for an identified root when
  terminal facts permit it. Ordinary activity updates only the accepted owner.
- Replacement requires the same harness, valid run/foreground evidence, and a
  matching previous session, verified root-instance continuity or a native
  switch tied to the accepted root. A missing predecessor proves nothing.
- `conversation-observed` (AGY's current payload) may replace only its own
  harness's binding, which keeps today's AGY conversation switching. It never
  replaces another harness's binding. The coverage probe found root-instance
  evidence for AGY (the hook's `agy` ancestor), so once the hook host reports
  it, tighten this to `same-root-instance` and treat an observation without it
  as an unbound candidate.
- Integration disablement ends the harness's bindings and gates acceptance:
  a still-running hook of a disconnected harness changes nothing.
- Unknown or contradictory ownership stays unknown.

The report envelope carries its schema version, terminal/run scope, per-shell
token and hook-start time. The token ties a report to a shell run; it does not
distinguish descendants that inherited it, so foreground checks and
provider-specific nested-session filters stay. Integration disablement also
gates acceptance.

Attention is separate from turn activity. A correlated request clears on its
resolution; a verified turn end clears remaining requests of that actor and
turn. A child's stop does not end the root turn, and a background child's
requests survive its parent's turn ending, even one whose hook started before that
end and reported after it; the root's own such request is dropped. A child's request raises the
terminal's indicator only when the adapter establishes that it is shown to that
terminal's user.

## Actors and transcripts

An actor is a root or native subagent incarnation, not a terminal. The service
maps run-scoped `actorKey`s to `ActorRef`s. A durable native conversation can
join historical records across resumes, but separate live incarnations never
merge and never inherit control authority. When evidence cannot establish
parentage, it stays unresolved; it never implies root ownership. Nested children
keep their immediate parent edges.

| Reference            | Lifetime and scope                                                           |
| -------------------- | ---------------------------------------------------------------------------- |
| Native session       | Durable conversation; runner + harness + native ID                           |
| Actor                | An identified root/subagent incarnation; it may reference a native session   |
| Binding              | Current root/session association with a terminal run; revoked on prompt/exit |
| Turn                 | Work submitted to one actor; native identity when exposed                    |
| Attention request    | Question or permission belonging to an actor and possibly a turn             |
| Transcript stream    | Recorded conversation/item sequence for one actor                            |
| Creator relationship | Which Novadeck caller requested an independent terminal                      |

Native subagent parentage and Novadeck creator relationships are separate edges.
A Codex terminal started by Claude through MCP is its own root, not a Claude child.

The transcript service reads through the adapter using the actor's
`ActorLocator` and owns reconciliation, retention and client cursors. There are
three position types, never interchangeable:

- `NativeHistoryCursor`: opaque pagination accepted only by `transcripts.history.read`.
- `NativeLiveBoundary`: a source's snapshot/live watermark, consumed by `transcripts.live.follow`.
- `TranscriptCursor`: the shared retained-log position exposed to clients. Adapters never see it.

If a source offers a common snapshot boundary, use it. Otherwise follow and
buffer before reading history, then reconcile the overlap by native item
identity. If that cannot be done losslessly, coverage is partial and any gap is
an explicit gap record. Changes are item upserts with revisions, append deltas
with a base revision, or gap/reset records. Items represent exposed user and
assistant text and tool calls/results; never invent private reasoning (what a harness's
own terminal shows the person of its thinking is an item marked `thinking`), and
never manufacture IDs, timestamps or coverage from PTY text.

Each stream declares whether it supports incremental content, historical replay
and resume after disconnect. Transcript buffers and retention are separate from
raw terminal scrollback, and slow viewers resync without delaying status.

## Planning

Planning is a workflow mode, separate from working/idle and attention.
Adapters normalize reliable native planning signals and explicit plan-content
associations; coverage for mode, content and review readiness is independent.
No adapter treats a file named `plan.md`, an arbitrary Markdown write or a
transcript phrase as the current plan. Authenticated MCP `plans.report`, proposed and
not built, is the alternative when native evidence is absent, labeled as
agent-reported.

`planKey` is a source alias; the shared plan service resolves it to a canonical
plan. `PlanSource` is untrusted and resolved through the artifact service:

```ts
type PlanSource =
  | { kind: "workspace-file"; path: string }
  | { kind: "text"; text: string }
  | { kind: "artifact"; artifactId: string; revision: string }
```

Native plans may live in harness storage outside the project. The adapter
supplies the native document association and its permitted storage roots; the
shared source service validates the current actor/plan binding before a bounded
read. The source emits bounded `text`, or stores content through its run
context's `capturePlan(content, signal)` port and emits the resulting artifact
reference. That port takes content plus provenance, never a path. A hook that
names a native plan can schedule only this authorized read, and the MCP
`workspace-file` route keeps its workspace boundary.

The adapter emits facts and never calls a UI operation. Plan identity, revisions,
presentation and dismissal follow
[Agent operations in Novadeck](agent-workspace.md#automatic-planning-and-live-previews).

As built, each agent session's latest plan per actor is a companion item on its
terminal's bar ([the runner's items](agent-workspace.md#the-runners-items)), a pointer
like any other. A plan file is read directly. A plan presented as text, which no file
holds (Codex's Plan item, Claude Code's `ExitPlanMode` without a file), points at the
actor's transcript or rollout, which `transcripts.locate` finds, and is read back from
it with the adapter's `plans`: the same decoders its hooks and rollout follower use,
applied to each recorded line, the latest text plan winning. Codex's reads its rollout
with `rolloutEvents`, Claude Code's reads `ExitPlanMode` calls from the transcript with
the hook decoder's own `presented`; Antigravity's plans are always files, so it has
none. The runner decodes only the lines appended since its last read, so the plan
outlives its terminal and a restart without Novadeck copying its text.

## Native sources

[Harness coverage](harness-coverage.md) records, per harness and feature, which
native sources exist and how complete they are, with sanitized payload fixtures
beside each adapter. Three kinds of source feed a harness's `watch`:

- **Hooks:** the plugin's hook events, one short process per event.
- **Files:** transcripts and rollouts the harness writes, followed by the adapter.
- **Status line:** Claude Code and Antigravity pipe a JSON state snapshot to a
  status line command on every state change. It is the only live source of
  Claude Code's rate limits and context occupancy, and of Antigravity's agent
  state, confirmations, usage, quota and context.

The status line is one user-level setting. Novadeck aims for feature parity
across harnesses, so it installs a bridge command that forwards each snapshot
to Novadeck and then runs the person's own status line command, whose output it
passes through. For Claude Code, Novadeck's shells pass `--settings` at launch,
the way the Codex shim adds its flag, so the bridge applies only to Novadeck's
terminals. Antigravity takes a status line only from its user settings, so
connecting it writes Novadeck's there and disconnecting restores the person's
own; outside Novadeck's shells the bridge only runs the person's command. The
snapshot can carry the account's email, which no decoder reads.

Codex's plugin hooks run only once the person trusts them in `/hooks`, and no
hook reports that they are untrusted. A connected Codex whose hooks are
untrusted has `unsupported` coverage with an `untrusted` reason until the
app-server's `hooks/list` confirms trust. Claude Code's and Antigravity's run
unreviewed, but the person's own settings can turn them off (Claude Code's
`disableAllHooks` or `enabledPlugins`, Antigravity's disabled plugin), which
`Harness.hooksTrusted` reads for them too, never writing. Either way the
terminal's `TerminalSummary.startup` reads `hooks` (see
[Agent messaging](agent-messaging.md#novadecks-hooks-off)).

## Usage, quota resets and context

The adapter owns native reads and parsing; the shared telemetry service owns
scoped measurements, reconciliation, freshness and subscriptions.

| Domain  | Required data and semantics                                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Usage   | Actor/session/turn scope; available input/output/cache/reasoning counters; delta versus cumulative; period/epoch; reported versus estimated; cost with currency          |
| Limits  | Opaque account/provider/model scope as supported; independently identified windows; used fraction; window length where known; reported reset instant or explicit unknown |
| Context | Actor/session/model scope; occupied and capacity values with units; reported versus estimated; revision and compaction state                                             |

Every snapshot carries source identity, measurement time (nullable), receipt
time and freshness. Known zero, unavailable and not-yet-observed differ.
Estimates are labeled as estimates, and cost estimates state their pricing
basis. Usage records say whether totals include descendants, so parent and
child are never double-counted.

Every harness reports a limit window as a used or remaining percentage with a
reset instant, never the limit itself: Claude Code's five-hour and seven-day
windows, Codex's primary and secondary windows with `window_minutes`, and
Antigravity's per-model quota. Store the used fraction and never derive token
amounts from it.

Limits can span terminals; deduplicate by verified account scope and never merge
installations with unknown accounts. A reset time is an absolute reported
instant or explicitly unknown, never derived from an assumed window, and a
countdown reaching zero means "refresh", not "replenished". Context occupancy is
not billed usage; compaction lowers one and not the other.

Account access stays inside adapters using the harness's supported path; clients
receive normalized values, never credentials. Session-scoped MCP callers do not
automatically receive account-wide limits or billing. A failed account probe
never breaks activity or resume.

## Capability support and availability

There are three different questions:

1. Does this harness implement the feature? Derive it from the field
   (`harness.launch.resume`), never from a separate flag.
2. Can that implementation work with this installation? Inspect platform,
   executable/version evidence, plugin connection and known restrictions. Report
   unknown when evidence is absent; do not invent a version matrix.
3. Can this live session use it now? Check its binding, observation health,
   current request/turn and control authority. Recheck when executing.

```ts
type Availability =
  | { readonly state: "ready" }
  | { readonly state: "unavailable"; readonly reason: UnavailableReason }
  | { readonly state: "unknown"; readonly reason: UnknownReason }
```

Reasons are a small typed vocabulary such as `not-installed`, `not-connected`,
`unsupported`, `no-session`, `unverified` and `observation-lost`. User-facing
text is separate. Feature results are independent: losing usage observation
does not disable resume.

The service computes availability for every feature the same way: the field
exists, `Found` satisfies it, `coverage` supports it, and shared gates such as a
disabled integration or stale target pass. Callers use only that result. Expensive probes are cached with their evidence and
invalidated on setup changes; inspection never installs or upgrades anything.

Coverage (observation) and availability (actions) are different. `complete`
coverage means the harness handles entering and leaving a state, including
interruption and failure paths, for a documented scope; installation evidence
can narrow it. Tests substantiate each declaration; a hook registration alone
does not. Observing a permission request never implies being able to answer it.

## Lifecycle and effects

`createHarnesses` replaces `createAgents` and follows the runner client's
naming (`agents.list`, `agents.set`). The terminal manager and ingress use it;
clients never reach it and use `AgentObservation` through application services.

```ts
export type Harnesses = {
  list(signal: AbortSignal): Promise<AgentIntegration[]>
  set(agent: AgentName, connected: boolean, signal: AbortSignal): Promise<AgentIntegration>
  /** Every enabled harness's shims, for a shell about to start. */
  shell(): Promise<PreparedShell>
  /** The start or resume command for a terminal, with the setup revision it assumes. */
  launch(request: LaunchRequest): Planned
  /** Whether a planned launch is still valid; synchronous, so no await precedes spawn. */
  check(shell: PreparedShell, planned: Planned | null): Checked
  /** Run start, prompt, exit and removal facts from the terminal manager. */
  changed(fact: TerminalFact): void
  /** An untrusted report from the hook transport. */
  accept(report: unknown): Promise<void>
  readonly observe: AgentObservation
  close(): Promise<void>
}
```

`changed` receives typed run-start, prompt, exit and removal facts. Run-start
carries the private report token, retained only for that run. `accept` is the
ingress-only authentication boundary; if foreground checks await OS work, it
rechecks the run, prompt boundary and integration generation before applying
anything. `shell` merges enabled harnesses' shims without starting a process.
`launch` returns a start or resume command together with the setup revision;
planning reserves nothing.

`check` is synchronous and checks both revisions, current eligibility
and whether setup is changing. The terminal manager then reserves the exclusive
resume claim and spawns the PTY with **no await** between validation, claim and
spawn, releasing the claim on failure. The service marks setup as changing and
advances its revision before its first asynchronous mutation, so a pending
disconnect cannot race a prepared command. After spawn, the manager publishes
`run-start` with the token before yielding, so even the first hook is accepted.

One service change callback feeds agent summaries into terminal summaries. The
service never calls back into terminal mutation while applying an event. Its
state is the source of truth for agent activity; PTY state stays in the terminal
manager.

Create the registry and service once per runner. Setup changes run through a
serialized queue. External operations take small injected I/O ports, are
bounded and accept cancellation. A harness failure is isolated to the affected
feature. UI subscriptions never control observation sources; the service owns
their cancellation, buffering and reconnection.

On shutdown, stop accepting work, cancel live sources, preserve resume metadata,
then close transports. Terminal cleanup and integration disconnect invalidate
outstanding operations before their late results can change state.

## Hook distribution

The hook runs in a short-lived process, Novadeck's relay (`backend/relay`), through
a launcher in Novadeck's integration directory, so it needs no install inside the
person's project. It is one program for every harness, copied in on each start.
Each plugin's hook command passes the harness and the event. Every harness writes it
through one module, `harnesses/core/src/hook-command.ts`: `hookCommand(dialect, { agent, event,
fallback })` in the shell the harness declares (`hookDialect(platform)`): `sh` on Linux
and macOS, PowerShell for Claude Code and Codex on Windows, and cmd for Antigravity
there. The quoting, the launcher check, and what a command prints without Novadeck (its
`fallback`, or nothing, exiting 0) live there, and `hook-command.test.ts` runs each form
in its real shell, on Windows CI for PowerShell and cmd. Codex's text is pinned by hash
(`codex/hooks.test.ts`), as Codex asks people to review its hooks again whenever it
changes.

The relay does the following:

- bounds stdin,
- keeps each hook's deadline: two seconds to report, which the runner answers at once,
  four to ask, as the launcher names the asking events, and five for Claude Code's
  status line,
- checks it runs in a Novadeck terminal,
- sends the payload unread, with its start time and the processes it runs under,
- for Claude Code's status line, runs the person's own, as their settings name it,
  beside the report, so it shows even when the runner can't be reached,
- prints the runner's answer, or what the harness needs without Novadeck.

The runner prunes the payload, finds the agent process and decides whether the hook asks
(`shell/hook.ts`). Without the relay, as when Novadeck couldn't put it in place, the
launcher still prints what Antigravity needs.

Everything harness-specific happens in the runner (see
[Hook decoders](#hook-decoders)).

People have connected these hooks, so change a hook definition only when the
integration needs it, and say so in the change. Codex and AGY trust a hook by its
definition, so a changed definition or a new event registration asks everyone who
connected them to review the hook again; installation and hook trust are distinct
states.

## Local MCP

The application boundary, caller identity, messaging, spawning and plan
presentation are specified in [Agent operations in Novadeck](agent-workspace.md).
MCP is another client of the same application services as the UI. It reads the
agent model through `AgentObservation` and never reaches a `Harness` directly.

Harnesses contribute to it in three ways: `start` for
spawning a harness terminal, MCP configuration provisioned through the
harness's supported mechanism (with caller credentials supplied at launch, never
saved into a global manifest), and, for [Agent messaging](agent-messaging.md), the
encoding of messages into their Stop and prompt-time hook answers. Installed MCP
configuration and a live authenticated connection are separate readiness facts.

An agent's plugin is installed once per user, by whichever Novadeck connected it last,
while several Novadeck builds (an installed app and a development build, say) may run
side by side. The MCP server it starts is the relay, which carries the agent's messages
to the runner of the terminal it runs in, so the tools are always that runner's. On
Linux and macOS the relay is also that Novadeck's own: as hooks run the launcher the
terminal names in `NOVADECK_HOOK`, the MCP server starts from the launcher the terminal
names in `NOVADECK_MCP`, so it speaks its runner's relay protocol and is there for as
long as that Novadeck is. Only where the variable names no runnable file, as when it is
unset for an agent started outside Novadeck or names a build since removed, does the
command fall back to the connecting build's launcher by its absolute path (`mcpStart` in
`shell/scripts.ts`). A runner whose relay failed to install leaves the variable unset
in its terminals, so their agents fall back too instead of starting a launcher with no
relay behind it. Agents start the command without a shell, so it is one:
`/bin/sh -c 'if [ -x "$NOVADECK_MCP" ]; then exec "$NOVADECK_MCP"; fi; exec "$0" "$@"' <launcher>`,
which takes the launcher as `$0` and any arguments as `$@` and never parses them, and
holds no `${...}`, which Claude Code would expand itself. sh and the launcher each
`exec`, so the relay alone keeps running. On Windows the plugin starts the connecting
build's relay itself, by its absolute path: a command there that read the variable
would need cmd, which stays running beside the relay for as long as the agent does, so
the variable is unset there. Codex passes an MCP server only the variables its
`env_vars` lists, which name `NOVADECK_MCP` too. A plugin installed by a Novadeck before
this names only its own launcher; connecting the agent again installs the new command.

## Growing the interface

Add optional `Harness` fields when a concrete product feature needs them:

| Capability                | Natural extension                   | Boundary to retain                                                           |
| ------------------------- | ----------------------------------- | ---------------------------------------------------------------------------- |
| Approval response         | `respond`                           | Target a still-pending, correlated native request; observation is not enough |
| Question answer           | `answer`                            | Typed choice IDs or free text; reject stale requests                         |
| Session discovery/history | `sessions: { list, history }`       | A discoverable session is not necessarily attached or resumable              |
| Model/settings inspection | `models` / `settings` fields        | Read and change are separate operations with separate availability           |
| Send/interrupt            | `conversation: { send, interrupt }` | Target an exact live binding and recheck control ownership                   |

A new field lights up `AttentionView.respond` or a new named protocol
procedure; the agent model's shape does not change per harness. Group related
functions under one field rather than adding many top-level ones. Avoid a public
`Record<string, unknown>` escape hatch.

Mutating commands carry the live binding and native request ID, revalidate
immediately before dispatch, and use the same control authorization as terminal
input. Cancellation, unsupported, stale binding and unknown-after-transport-loss
are distinct results. Never blindly retry after reconnect, and never synthesize
an action by typing guessed keys into a terminal. Agent messaging's doorbell is the
one exception, and a narrow one: a fixed line, typed only into an idle agent whose
prompt is untouched, onto a quiet screen where a test paste shows it landed and changed
nothing else, confirmed by its hook, never retried; see
[Agent messaging](agent-messaging.md#the-doorbell).

## Implementation sequence

1. **Extract.** Today each concern keeps its own `Record<AgentName, …>` table
   (`describe()` in `agents.ts`, `resumers` in `resume.ts`, the manifests in
   `scripts.ts`, the decoding in `hook.ts`). Merge them into one `Harness`
   module per harness, in the same style, and move `acceptReport`'s `source`
   interpretation into the decoders. Preserve public behavior and existing tests.
2. **Normalize sessions.** Replace native report semantics with normalized
   session events, binding invalidation and shared eligibility checks. Preserve
   saved session records and resume claims; document any deliberate behavior
   change separately.
3. **Probe coverage.** For each harness and supported version, record which
   native sources exist for each `FeatureCoverage` key: hook events, streams,
   files, their identifiers and their entering/leaving/failure paths. Commit the
   matrix beside the adapters with payload fixtures. Then fix the event,
   transcript and telemetry shapes against it. Done for all three harnesses
   (see [Harness coverage](harness-coverage.md)); interactive-only paths are
   listed there as still to probe.
4. **Observe.** Implement each adapter's `watch`, transcripts and telemetry
   readers to the probed coverage, plus the agent model summary, detail and
   stream tiers in the protocol. In parts:
   1. The hook foundation: reports with process identity, decoding in the
      runner, and a clean shell environment.
   2. Activity and attention: turns and permission or question requests from
      hooks. `TerminalSummary.activity` carries working or idle and the pending
      requests, and the UI marks a terminal waiting on the person. Nothing
      reports a denial or an Esc in Claude Code and Antigravity, so a request or
      turn stays open until the next turn starts. Later sources (Claude Code's
      transcript, the status line) close that gap.
   3. Subagents and transcripts. It starts with a shared JSONL follower
      (`harnesses/core/src/follow.ts`) and a harness `watch` the manager runs for each
      binding: Claude Code's watch follows the session transcript, whose
      interruption record ends the turn and settles its requests after an Esc
      or a denial. Claude Code's and Codex's `SubagentStart` and
      `SubagentStop` hooks then give each binding's running subagents, by
      their `agent_id` and `agent_type`, in `TerminalSummary.activity`; a
      focused window's header counts them and names their kinds on hover.
      Subagents outlive turns, as a background one does, so no turn fences
      them. An interrupted turn ends the subagents it started, since an
      interrupted subagent reports no stop, and a background one from an
      earlier turn runs on, but for Claude Code's and Codex's, which run on
      through the root's interrupt (`keepsSubagents`); a start that arrives
      after its stop, or within an interrupted turn that ended its subagents,
      is not taken for a new subagent. What ends a subagent
      that no stop hook reports is in "Events, identity and live state" above.
      Antigravity's hooks report no subagents. Subagent transcripts follow.
   4. Telemetry, then the status line bridge. It starts from the sources
      already followed: Codex's rollout gives the context against the model's
      window and its rate-limit windows, and Claude Code's transcript gives the
      context held. `TerminalSummary.telemetry` carries them, and each window's
      header shows the context and busiest limit. The status line bridge adds
      Claude Code's limits and context capacity, and Antigravity's telemetry.
      For Claude Code, Novadeck's shells run `claude` through a shim (while it
      is connected, outside Windows) that adds `--settings` naming Novadeck's
      hook as the status line. The hook forwards the snapshot, then runs the
      person's own status line command from their settings and prints its
      output. Each shim now checks `NOVADECK_SHIMS`, so one harness's shim
      never applies while only another is connected. For Antigravity, a
      harness's optional `settings` step edits its user settings after a
      verified connect and before a disconnect: its status line becomes a
      command that hands the snapshot to Novadeck's hook inside Novadeck's
      shells, then runs the person's own, which the command itself names, so
      disconnecting puts it back from the settings alone. Its snapshots give
      the agent's state (idle ends a turn after an Esc or a denial, working
      only resolves a confirmation), the pending confirmation, the
      context window's share in use, and each named quota window. Windows keeps
      the person's status line until the command is proven there.
   5. Planning signals. The turn, tool and stop hooks of Claude Code's and
      Codex's root agent name its `permission_mode`; the latest to start says
      whether the agent plans, as `TerminalSummary.activity.planning`, since no
      hook fires on the mode change itself and Claude Code's `SessionStart`
      names none: a session started in plan mode shows it from its first prompt. A focused window's header says "planning". Claude
      Code's `ExitPlanMode` review is its own attention kind, `plan`, so the
      terminal says a plan waits for review rather than for permission; a
      revised plan replaces the one waiting, its `PostToolUse` settles it
      loosely (the person may edit the plan), and a rejection settles with the
      next turn, as a denial does. Antigravity's status line names `cycle_mode` (`plan`,
      `accept-edits`) only while the mode is not the default, and reruns when
      it changes. Plan content and presentation belong to step 5.
   6. The detail tier, as runner APIs only: `agents.detail` streams per
      terminal the root and its subagents, each request waiting on the person
      with what it asks about (from the call's input: a command, a path, a
      question and its choices, a plan's file), and per-feature coverage from
      each harness's table. Refs are runner-issued digests; the summary's
      subagents use them too. Clients consume it later; see
      [the backend API](backend-api.md). `agents.transcript` then streams an
      actor's conversation from its harness's own records, through each
      adapter's `transcripts` (where an actor's record is, and the items one of
      its lines holds): Claude Code's session and per-subagent JSONL, Codex's
      rollouts with the messages other agents sent, Antigravity's step log.
      Each actor's latest plan then becomes a companion item on its terminal's
      bar (`companions.*`): Claude Code's plan-mode file (a Write or Edit to
      Markdown in a `plans` folder) or what `ExitPlanMode` presents; the Plan
      item Codex's Plan Mode proposes, read from its rollout, which also says
      each turn's mode (its hooks say `default` even then); the artifact
      Antigravity writes asking for review, which a PostToolUse hook names. A
      plan presented as text is read back from its record through `plans`.
      Codex offers no `update_plan` tool any more.
5. **Operate.** Add caller/operation, messaging, artifact and presentation
   services, with MCP and UI exercising the same operations, including the
   spawn-Codex and present-plan walkthroughs in the companion design.
6. **Grow.** Add response and control modules independently, each with a
   concrete consumer and probe evidence.

## Acceptance checks

These carry the detailed invariants; each needs a test or probe, not just a
declaration.

**Extraction and launch**

- Existing resume commands, exact session selection, cancellation during startup,
  config overrides, duplicate resume claims and disconnect forgetting records.
- Setup racing launch: a prepared command cannot run after a disconnect has
  started; partial setup failure is reported, not rolled back.
- Fresh-start task text round-trips exactly as argv/input and never executes
  metacharacters on Linux, macOS and Windows before that mode is enabled.
- Conflicting shell contributions fail explicitly.

**Hooks and ingress**

- Native payload fixtures for every provider, malformed input, nested sessions
  and hooks running outside Novadeck.
- Generated hooks executed as child processes over the real transport:
  deadlines, exact stdout, missing runner, changed run tokens, decoder exceptions.
- Standalone and packaged Electron artifacts on Linux, macOS and Windows,
  including paths with spaces and no dependency on the source checkout.

**Ordering and ownership**

- A hook is stamped at process start and compared with the latest shell-prompt
  boundary on the runner's clock; a hook started before the prompt cannot
  acquire a new owner, including Windows' submitted-line check. Clock
  discontinuity yields unknown acquisition, not ownership by arrival order.
- `seq` timestamps from separate hook processes are not treated as a causal order.
- Duplicate and late events cannot revive a closed turn, cleared request or
  invalid binding; a reconciliation snapshot cannot erase newer accepted activity.
- Prompt/exit/restart/disconnect racing late reports; old-session activity cannot
  reclaim ownership; AGY `conversation-observed` alone cannot replace an owner.
- The same fact from a hook and a reader appears once; conflicting unordered
  reports yield unknown, not an arbitrary winner.

**Actors and attention**

- A transcript arriving before parent metadata leaves bounded unresolved
  attribution, no foreground takeover.
- A child's permission request coexists with root work; an unrelated tool
  finishing does not clear it; a parent turn ending does not clear a background
  child's request.
- A question answered in the terminal resolves in the model; uncorrelated
  attention shows an imprecise hint only.
- A reused native ID in a new root incarnation does not revive an old actor.

**Transcripts and telemetry**

- History/live overlap reconciles without duplicates; rotation, truncation or an
  expired cursor produces an explicit gap/reset and resync.
- Root and child usage are not double-counted; cumulative samples are never
  added as deltas; a new billing window starts a new series.
- A reset countdown reaching zero triggers a refresh, not assumed replenishment;
  missing capacity yields an unknown fraction.

**Harness environment**

- Novadeck's shells drop harness session variables inherited from the runner's
  own environment: Claude Code's session markers (`CLAUDECODE`,
  `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_PID` and the
  like, never the person's own `CLAUDE_CODE_*` settings), `CODEX_THREAD_ID` and
  `ANTIGRAVITY_CONVERSATION_ID`. Otherwise a runner started from inside Claude
  Code makes every Claude Code in its terminals a child session, whose
  transcript saving is off.
- Novadeck's Antigravity hook answers `PreToolUse` with `{"decision": "ask"}` for a
  shell command and with nothing for any other tool (1.5.27 shows "Grant requested
  permission?" for the "ask" of `ask_question`, `invoke_subagent` and `manage_task`,
  which it runs unasked otherwise); never `{}`, which denies the tool.

**Model and clients**

- Reconnect snapshots give identical indicators across tabs/windows; detected
  agents without activity evidence stay unknown; the UI never shows a stale
  snapshot as current after losing the runner.
- A fixture adapter participates in shared service tests without provider-name
  branches. Adding a real provider needs its module, registry entry, finite wire
  ID and presentation metadata, but no new core lifecycle rules or model shapes.
