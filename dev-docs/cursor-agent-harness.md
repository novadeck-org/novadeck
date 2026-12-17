# Cursor / Grok Build agent harness

This document describes how to add **Grok Build** (the headless `agent` / `cursor-agent` CLI, agent-host 2.x) to Novadeck the same way Claude Code, Codex, OpenCode, and Pi are integrated today.

## What already exists

| Layer | Status |
| ----- | ------ |
| **Grok Build CLI** (`agent`) | Ships a **novadeck** user plugin (hooks + MCP), `Harness Compatibility → cursor`, and reads Novadeck relay hook commands when `NOVADECK_HOOK` is set (every Novadeck terminal). |
| **Novadeck runner** | Relay accepts arbitrary agent names on the hook launcher (e.g. `hook cursor SessionStart`). `shell/hook.ts` already records `env.cursor` from `CURSOR_VERSION` for nested-session filtering. |
| **Compatibility tooling** | `scripts/compatibility/main.test.ts` already anticipates a protocol agent id `grok`. |
| **`@novadeck/harness-cursor`** | **On `feat/harness-cursor`** — package, protocol row `cursor`, runner registry, UI icon (Sparkles), connect/hooks/box/approvals/queue/stop/questions, native Grok transcripts under `~/.grok`; e2e pin via `NOVADECK_E2E_CURSOR_BIN`. Remaining absents: nested MCP shell, forms/plan/mode/image/fork/background/pluginCopy (see checklist). |

Without the harness package, Novadeck does not treat `agent` terminals as an **agent**: no connect/disconnect, no plugin files under `data/shell/plugins/cursor/`, no resume in the sidebar, no inbox wiring.

## Recommended agent id

Use **`cursor`** as the protocol `AgentName` (matches Cursor hook compat and `inspect` output). The executable remains **`agent`** (and `cursor-agent`); add `identifies()` if another `agent` binary could be mistaken later.

Display name in `harnesses.ts`: **Grok Build** or **Cursor Agent** (short **Grok**), aligned with product wording on Linux (`grok 2.x` in `--version`).

## Cursor hooks → Novadeck relay events

Workspace **`.cursor/hooks.json`** (Cursor compat) uses **camelCase** event keys and direct `command` entries. The **installed Novadeck plugin** uses Grok's **matcher groups** and **PascalCase** events, same as Claude/Codex plugin `hooks.json` (`hookCommand` in `@novadeck/harness-core/hook-command`). Direct Cursor-shaped entries in the plugin file load as errors (`missing field hooks`, one per event).

| Cursor `hooks.json` key | Novadeck relay event | Messaging (`asks`) |
| ----------------------- | -------------------- | ------------------ |
| `sessionStart` | `SessionStart` | bind session |
| `beforeSubmitPrompt` | `UserPromptSubmit` | `prompt` |
| `stop` | `Stop` | `stop` |
| `preToolUse` | `PreToolUse` | gate / observe |
| `postToolUse` | `PostToolUse` | `tool` |
| `postToolUseFailure` | `PostToolUseFailure` | observe |
| `subagentStart` | `SubagentStart` | actors |
| `subagentStop` | `SubagentStop` | actors |
| `sessionEnd` | `SessionEnd` (or `SessionLeft` if mapped) | observe |

Hook command shape:

- **Installed plugin** (`data/shell/plugins/cursor/`, `agent plugin install`): Grok matcher groups under `hooks/SessionStart`, `hooks/UserPromptSubmit`, … On Linux/macOS use executable `hooks/relay.sh` beside `hooks.json` and reference it with `$GROK_PLUGIN_ROOT` (Grok Build's plugin census rejects inline shell in `command` as `not_posix`):

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          { "type": "command", "command": "$GROK_PLUGIN_ROOT/hooks/relay.sh SessionStart", "timeout": 10 }
        ]
      }
    ]
  }
}
```

- **Workspace `.cursor/hooks.json`** (probes, scratch projects): Cursor camelCase keys and inline `hookCommand` remain valid, same as other harnesses:

```text
[ -n "$NOVADECK_HOOK" ] && "$NOVADECK_HOOK" cursor SessionStart || true
```

Probe real payloads with a scratch workspace whose `.cursor/hooks.json` registers every event (see `dev-docs/harness-coverage.md` and existing `backend/runner/src/e2e/probes/*`).

## Parity checklist (trait → probe → fixture → clears `absent`)

Work in priority order. **Done** means the probe is green, fixtures live under `harnesses/cursor/src/fixtures/`, and the matching `absent` entry is removed or narrowed.

| P | Trait / area | Example shared E2E or probe | Fixture target | Clears `agents/cursor.ts` `absent` |
| - | ------------ | --------------------------- | -------------- | ----------------------------------- |
| P0 | Session / welcome / ready | `scenarios.start`, `probes/startup-screens.e2e.ts` (`cursor-ready`, `cursor-welcome`), `probes/cursor-hooks.e2e.ts` | `startup.probe.json`, `cursor.hooks.probe.json` | (none; enables shared tests) |
| P0 | Hooks (core events) | `probes/cursor-hooks.e2e.ts` | `cursor.hooks.probe.json` → decode/messaging tests | (none) |
| P1 | Hooks (tools + subagents) | Turn with Shell/tool, `queued-hooks.e2e.ts`, `tool-outcomes.e2e.ts` | extend hooks fixture; `decode.ts` | `shell` (partial) |
| P1 | Box / TUI | `probes/input-box.e2e.ts` | `input-box.probe.json` (started) | (none) |
| P1 | Tripwire / prepare | all cursor e2e with fake model | — | (none) |
| P2 | `trust.folder` | `controls.e2e.ts`, startup `trust` case | `startup.probe.json` | `trust.folder` |
| P2 | `trust.hooks` / `hooks.off` | `startup.e2e.ts`, startup probe | startup + hooks-off | `trust.hooks`, `hooks.off` |
| P2 | Approval | `slices.e2e.ts`, `answers.e2e.ts`, `tall-approval.e2e.ts` | approval fixtures | `approval` |
| P2 | Queue / stop / interrupt | `queued-stop.e2e.ts`, `interrupt.e2e.ts`, `doorbell.e2e.ts` | queued fixtures | (none until behaviour probed) |
| P2 | Questions / forms / plan / mode | `answers.e2e.ts`, `forms.e2e.ts`, plan probes | per harness | `questions`, `multiSelect`, `forms`, `plan`, `mode` |
| P3 | Background / subagents | `background-prompt.e2e.ts`, subagent probes | hooks + transcripts | `background`, `background.command` |
| P3 | Fork / resume / cwd | `resume.e2e.ts`, `forks.e2e.ts`, `session-cwd.e2e.ts` | launch + session fixtures | `fork.picker`, `fork.inPlace` |
| P3 | Transcripts | locate `~/.grok` session paths | `transcripts.ts` + fixtures | `coverage.transcripts` |
| P3 | Image attach | `images.e2e.ts` | image probe | `image` |
| P3 | Shell nested / quit | `quit.e2e.ts`, `nested.e2e.ts`, `detached.e2e.ts` | shell tool shape | `shell` (blocked: CallMcpTool catalog empty under fake model / managed-local, probed 2.0.21) |
| P3 | Plugin copy policy | `messaging.e2e.ts` (`pluginCopy`) | connect-only doc | `pluginCopy` |
| P4 | Coverage doc + matrix | `dev-docs/harness-coverage.md` Grok row | — | `index.ts` `coverage` fields |
| P4 | CI pin / release archives | `harnesses.json`, `e2e.yml` | — | (infra) |

**P0 status (this branch):** E2E dismisses the welcome card (`welcome` on `agents/cursor.ts`, `pastWelcome` in `scenarios.ts`); hooks probe uses `start()` (ready + prompt); `startup-screens` probe has `cursor-ready` and `cursor-welcome` cases.

**P1 status:** `cursor-hooks.e2e.ts` also captures a shell turn. The model tool is `Shell`; the hook names it `run_terminal_command` (`fixtures/cursor.tools.probe.json`). `decode` emits `tool-called` on `PostToolUse`. The shipping gate reads that tool name (`run_terminal_command`) the same way it reads `bash`.

**P2 status:** Folder trust is a startup screen and `y` answers it. There is no separate hooks review (`trust.hooks` stays absent). Hooks are off when `novadeck` is in `[plugins].disabled`; `hooksTrusted` reads that, and the process is found under the launch name `agent`. Approval is ask mode: a protected shell write shows `Allow Execute?`, `2` allows, `3` rejects, and Enter takes the marked Yes. The request is the `permission_prompt` notification paired with the preceding `PreToolUse`; `PostToolUse` allows it and `StopCancelled` (`permission_rejected`) ends the turn. A follow-up given while a turn runs shows as `▾ Queued N` above an empty box (`box.queued`, `queueHint`). Stop sends Ctrl+C, which cancels the turn; Escape only names that key. Ctrl+C with a queue sends the queue as the next turn rather than putting it back in the box. Questions are wired: `AskQuestion` / `ask_user_question`, digits and `z` free-text, Shift+X dismiss (`questionDismiss`), setAside Send through free-text (`chat: "field"`). Escape does not skip one question (known gap). Forms / plan / mode remain absent for shared e2e.

**P3 status:** Welcome dismiss stays in-folder (empty dismiss, no Ctrl+W worktree). `transcripts.locate` follows `~/.grok/worktrees/…` via `grokHomeOf`. `novadeckCall` emits daemon-route `CallMcpTool` with `server: "novadeck"`; connect also `plugin enable novadeck`. Nested shell / mid-turn messaging stay absent: under fake-model managed-local (2.0.21) agent-host loads novadeck but `dynamicTools` stays `[]` (daemon log), so `GetMcpTools`/`CallMcpTool` see no servers despite healthy CLI doctor. Swarm needs a real model route. Background/subagent idle wake, forms, plan/mode transcript checks, fork picker, image paste, plugin-copy tree, and rewind picker stay documented absent with probed reasons in `agents/cursor.ts`.

**P4 status:** Coverage matrix has a Grok Build column in `dev-docs/harness-coverage.md`. E2E pin is `harnesses.json` `cursor` **2.0.21** with `fromEnv: NOVADECK_E2E_CURSOR_BIN` (folder holding `agent`); restore/save and probes matrix row exist in `e2e.yml`. No public release archive yet — CI needs that env (or a preinstalled binary in the e2e cache) until archives ship.

## Plugin delivery (connect / disconnect)

Grok Build installs plugins via:

```bash
agent plugin install <path-to-plugin-root> --trust
agent plugin uninstall novadeck
```

Novadeck should write plugin files to `data/shell/plugins/cursor/` (see `backend/runner/src/shell/scripts.ts`) and implement:

- `files()` — `plugin.json` (or `.cursor-plugin/plugin.json` per `agent plugin validate`), `hooks/hooks.json`, MCP config pointing at `launchers.mcp`.
- `connect()` — install from `install.plugin` (or `install.plugin/novadeck` if using a subfolder like Claude).
- `connected()` — detect enabled novadeck plugin (parse user config or run `agent inspect` / future stable JSON API).

The CLI may also ship a bundled novadeck plugin; Novadeck's written copy must stay authoritative while a terminal is connected (same policy as other harnesses).

## Launch and resume

From `agent --help` (2.0.x):

- New session: `agent` or `agent -s <uuid>` for a fixed session id.
- Resume: `agent -r <SESSION_ID_OR_TITLE>` or `agent -c` (most recent in cwd).
- Fork on resume: `--fork-session`.
- Initial prompt: positional `[PROMPT]...`.

`LaunchProfile` in `harnesses/cursor/src/index.ts` should mirror OpenCode/Pi: `initialPrompt`, `resume`, `resumed` grace for hook binding, and `kept` flags for model/effort if exposed.

Home directory: user config under `~/.grok/` (`config.toml`, sessions, plugins). Avoid moving `GROK_*` / `CURSOR_*` env vars the person relies on; follow `inheritedEnv` in the protocol row.

## Implementation checklist (Novadeck repo)

Follow `dev-docs/harness-adapters.md` ("Adding a harness") and `dev-docs/e2e-testing.md` ("Adding a harness"):

1. Row in `contract/protocol/src/harnesses.ts` (`id: "cursor"`, `nodeScript` if applicable, `inheritedEnv`, menus, `recordsShell`).
2. Package `harnesses/cursor` (`@novadeck/harness-cursor`), shaped like `harnesses/opencode` (plugin + decode + shim) rather than Pi's extension.
3. `backend/runner/src/harnesses/registry.ts` and `backend/runner/package.json` dependency.
4. `.oxlintrc.json` fence entry for `harnesses/cursor/**`.
5. `frontend/items/src/agent-icon.ts` and `frontend/ui/src/preferences/WelcomeDialog.tsx` icon entry.
6. `frontend/ui/src/terminals/processes/profiles.ts` — map program names `agent` / `cursor-agent` to the `cursor` agent id (may need `frontend/core` recognition updates).
7. E2E: pinned in `backend/runner/src/e2e/harnesses.json` via `fromEnv: NOVADECK_E2E_CURSOR_BIN` (folder holding `agent`) until public release archives ship; `agents/cursor.ts`, restore/save in `.github/workflows/e2e.yml`, and `probes/cursor-hooks.e2e.ts` for the first hook capture.
8. `dev-docs/harness-coverage.md` — mark features `unsupported` until probed, then fill from fixtures.

## Local development on appsrv01

- Build needs **Node 26** and **pnpm 11.22** per `dev-docs/development.md` (host currently has Node 22).
- Until a custom runner build is installed, use released `novadeck-server` and connect Claude/Codex/Pi; Grok in a plain shell still gets `NOVADECK_HOOK`, but the UI will not list **cursor** until the harness ships.
- E2E install: `export NOVADECK_E2E_CURSOR_BIN=~/.local/bin` (or `~/.grok/bin`), then `NOVADECK_E2E_AGENTS=cursor pnpm --filter @novadeck/runner test:e2e`. Hook probe: `NOVADECK_E2E_PROBES=1 PROBE_OUT=/tmp/novadeck-probes pnpm --filter @novadeck/runner test:e2e src/e2e/probes/cursor-hooks.e2e.ts`.
- Hook diagnostics (always writes `$PROBE_OUT/cursor.hooks.diagnostics.json` with `agent inspect --json`, screen, and hook reports when integration is red): `NOVADECK_E2E_PROBES=1 PROBE_OUT=/tmp/novadeck-probes pnpm --filter @novadeck/runner test:e2e src/e2e/probes/cursor-hooks-diagnostics.e2e.ts`.
- **`agent inspect`** in a Novadeck workspace: ensure **Project trusted: yes** so hooks are not blocked ("interactive session waits for folder trust").

## Upstream coordination

Novadeck-org `main` has no `harnesses/cursor` yet. Prefer an upstream PR from a fork (`feat/harness-cursor`) with probes and e2e pins, or coordinate with Cursor/Grok Build maintainers on the bundled novadeck plugin schema so Novadeck's `files()` output matches what `agent plugin validate` expects.