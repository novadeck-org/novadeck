# Cursor / Grok Build agent harness

This document describes how to add **Grok Build** (the headless `agent` / `cursor-agent` CLI, agent-host 2.x) to Novadeck the same way Claude Code, Codex, OpenCode, and Pi are integrated today.

## What already exists

| Layer | Status |
| ----- | ------ |
| **Grok Build CLI** (`agent`) | Ships a **novadeck** user plugin (hooks + MCP), `Harness Compatibility → cursor`, and reads Novadeck relay hook commands when `NOVADECK_HOOK` is set (every Novadeck terminal). |
| **Novadeck runner** | Relay accepts arbitrary agent names on the hook launcher (e.g. `hook cursor SessionStart`). `shell/hook.ts` already records `env.cursor` from `CURSOR_VERSION` for nested-session filtering. |
| **Compatibility tooling** | `scripts/compatibility/main.test.ts` already anticipates a protocol agent id `grok`. |
| **`@novadeck/harness-cursor`** | **Scaffold on `feat/harness-cursor`** — package, protocol row `cursor`, runner registry, UI icon (Sparkles), e2e setup with traits absent; probes and native Grok transcripts still TODO. |

Without the harness package, Novadeck does not treat `agent` terminals as an **agent**: no connect/disconnect, no plugin files under `data/shell/plugins/cursor/`, no resume in the sidebar, no inbox wiring.

## Recommended agent id

Use **`cursor`** as the protocol `AgentName` (matches Cursor hook compat and `inspect` output). The executable remains **`agent`** (and `cursor-agent`); add `identifies()` if another `agent` binary could be mistaken later.

Display name in `harnesses.ts`: **Grok Build** or **Cursor Agent** (short **Grok**), aligned with product wording on Linux (`grok 2.x` in `--version`).

## Cursor hooks → Novadeck relay events

Cursor project/user hooks (`hooks.json` version 1) use **camelCase** event keys. The Novadeck plugin should call the shared hook launcher with **PascalCase** events, same as Claude/Codex adapters (`hookCommand` in `@novadeck/harness-core/hook-command`).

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

Hook command shape (Linux/macOS), same as other harnesses:

```text
[ -n "$NOVADECK_HOOK" ] && "$NOVADECK_HOOK" cursor SessionStart || true
```

Probe real payloads with a scratch workspace whose `.cursor/hooks.json` registers every event (see `dev-docs/harness-coverage.md` and existing `backend/runner/src/e2e/probes/*`).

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

The CLI may also ship a bundled novadeck plugin; Novadeck’s written copy must stay authoritative while a terminal is connected (same policy as other harnesses).

## Launch and resume

From `agent --help` (2.0.x):

- New session: `agent` or `agent -s <uuid>` for a fixed session id.
- Resume: `agent -r <SESSION_ID_OR_TITLE>` or `agent -c` (most recent in cwd).
- Fork on resume: `--fork-session`.
- Initial prompt: positional `[PROMPT]...`.

`LaunchProfile` in `harnesses/cursor/src/index.ts` should mirror OpenCode/Pi: `initialPrompt`, `resume`, `resumed` grace for hook binding, and `kept` flags for model/effort if exposed.

Home directory: user config under `~/.grok/` (`config.toml`, sessions, plugins). Avoid moving `GROK_*` / `CURSOR_*` env vars the person relies on; follow `inheritedEnv` in the protocol row.

## Implementation checklist (Novadeck repo)

Follow `dev-docs/harness-adapters.md` (“Adding a harness”) and `dev-docs/e2e-testing.md` (“Adding a harness”):

1. Row in `contract/protocol/src/harnesses.ts` (`id: "cursor"`, `nodeScript` if applicable, `inheritedEnv`, menus, `recordsShell`).
2. Package `harnesses/cursor` (`@novadeck/harness-cursor`), shaped like `harnesses/opencode` (plugin + decode + shim) rather than Pi’s extension.
3. `backend/runner/src/harnesses/registry.ts` and `backend/runner/package.json` dependency.
4. `.oxlintrc.json` fence entry for `harnesses/cursor/**`.
5. `frontend/items/src/agent-icon.ts` and `frontend/ui/src/preferences/WelcomeDialog.tsx` icon entry.
6. `frontend/ui/src/terminals/processes/profiles.ts` — map program names `agent` / `cursor-agent` to the `cursor` agent id (may need `frontend/core` recognition updates).
7. E2E: pin in `backend/runner/src/e2e/harnesses.json`, `agents/cursor.ts`, workflow cache steps (can start in `known-gaps.ts` until probes exist).
8. `dev-docs/harness-coverage.md` — mark features `unsupported` until probed, then fill from fixtures.

## Local development on appsrv01

- Build needs **Node 26** and **pnpm 11.22** per `dev-docs/development.md` (host currently has Node 22).
- Until a custom runner build is installed, use released `novadeck-server` and connect Claude/Codex/Pi; Grok in a plain shell still gets `NOVADECK_HOOK`, but the UI will not list **cursor** until the harness ships.
- **`agent inspect`** in a Novadeck workspace: ensure **Project trusted: yes** so hooks are not blocked (“interactive session waits for folder trust”).

## Upstream coordination

Novadeck-org `main` has no `harnesses/cursor` yet. Prefer an upstream PR from a fork (`feat/harness-cursor`) with probes and e2e pins, or coordinate with Cursor/Grok Build maintainers on the bundled novadeck plugin schema so Novadeck’s `files()` output matches what `agent plugin validate` expects.