import type { AgentName } from "@novadeck/protocol"

// Every tool each harness offers its model on a plain first turn, as the end-to-end suite
// recorded them (tools.e2e.ts), classified by whether the tool asks the person something.
//
// `asking` tools put a question or a request to the person in the harness's own UI, where
// Novadeck must show it in the Inbox (its adapter reads it: harnesses/<harness>/src/dialogs.ts
// and decode.ts). `other` tools never ask the person.
//
// A tool no list names fails the check: that is how a new question tool, like Codex's
// request_user_input_async, can't slip past Novadeck again. Novadeck's own MCP tools are
// left out by name.

type Classes = { readonly asking: readonly string[]; readonly other: readonly string[] }

const lists: { readonly [agent in AgentName]: Classes } = {
  // Recorded from Claude Code 2.1.304 and the latest of 2026-10-29 (Monitor), and checked on
  // 2.1.316, 2.1.325, 2.1.326, 2.1.328, 2.1.329 and 2.1.331 (the pin, 2026-11-24); on Windows it offers Glob and Grep too
  // (seen in CI, 2026-10-29).
  // EnterPlanMode and EnterWorktree ask the person to approve them, through its ordinary permission prompt, which Novadeck reads for
  // every tool; they are not questions of their own.
  claude: {
    asking: ["AskUserQuestion", "ExitPlanMode"],
    other: [
      "Agent",
      "Bash",
      "CronCreate",
      "CronDelete",
      "CronList",
      "DeferredToolPlaceholder",
      "Edit",
      "EnterPlanMode",
      "EnterWorktree",
      "ExitWorktree",
      "Glob",
      "Grep",
      "ListAgents",
      // 2.1.351's: how a background MCP task is going, from its id; it asks nothing.
      "McpTaskCheck",
      "Monitor",
      "NotebookEdit",
      "Read",
      "ReportFindings",
      "ScheduleWakeup",
      "SendMessage",
      "Skill",
      "TaskStop",
      "ToolSearch",
      "WebFetch",
      "WebSearch",
      "Workflow",
      "Write",
    ],
  },
  // Recorded from Codex 0.163.0, and checked on 0.167.0, 0.169.0, 0.170.0, 0.171.0, 0.172.0 and 0.174.0 (the pin, 2026-12-04), with the fake
  // model's catalog entry as OpenAI's gives its models (agents/codex.ts).
  // 0.167.0 offers mcp__codex_tui to a TUI without a daemon, where 0.166.0 offered only
  // mcp__codex_worktrees. create_thread, send_message_to_thread and fork_thread ask the
  // person to approve them, through its MCP approval form, which Novadeck reads though it
  // cuts their long values; they are not questions of their own.
  // request_permissions is Codex's, offered only to a model that supports it; Novadeck
  // handles it all the same. 0.174.0 adds mcp__codex_tui.open_in_codex, which shows a file in
  // the thread's sidebar and asks nothing (`tui/src/open_in_codex.rs`).
  // 0.177.3 (the pin, 2026-12-12) offers the question and the goal tools in namespaces,
  // `message_user` and `goals`: a hook still names the question `request_user_input`, and
  // its rollout records the namespace apart. It adds list_agent_models, which lists the
  // models spawn_agent may take and asks nothing ("No arguments", its description).
  codex: {
    asking: [
      "message_user.request_user_input",
      "request_user_input",
      "request_user_input_async",
      "request_permissions",
    ],
    other: [
      "clock.curr_time",
      "clock.sleep",
      "create_goal",
      "exec_command",
      "get_goal",
      "goals.create_goal",
      "goals.get_goal",
      "goals.update_goal",
      "list_agent_models",
      "list_mcp_resource_templates",
      "list_mcp_resources",
      "mcp__codex_tui.create_thread",
      "mcp__codex_tui.create_worktree",
      "mcp__codex_tui.fork_thread",
      "mcp__codex_tui.get_worktree_creation_status",
      "mcp__codex_tui.list_archived_threads",
      "mcp__codex_tui.list_threads",
      "mcp__codex_tui.list_worktrees",
      "mcp__codex_tui.open_in_codex",
      "mcp__codex_tui.read_thread",
      "mcp__codex_tui.send_message_to_thread",
      "mcp__codex_tui.set_thread_archived",
      "mcp__codex_tui.set_thread_title",
      "mcp__codex_tui.wait_threads",
      "mcp__codex_worktrees.create_worktree",
      "mcp__codex_worktrees.get_worktree_creation_status",
      "mcp__codex_worktrees.list_worktrees",
      "multi_agent_v1.close_agent",
      "multi_agent_v1.resume_agent",
      "multi_agent_v1.send_input",
      "multi_agent_v1.spawn_agent",
      "multi_agent_v1.wait_agent",
      "read_mcp_resource",
      "update_goal",
      "view_image",
      "web_search",
      "write_stdin",
    ],
  },
  // Recorded from Antigravity 1.4.3, and checked on 1.5.7, 1.5.9, 1.5.12, 1.5.13 and 1.5.16
  // (the pin, 2026-11-24).
  agy: {
    asking: ["ask_question"],
    other: [
      "call_mcp_tool",
      "define_subagent",
      "edit_file",
      "invoke_subagent",
      "list_resources",
      "manage_subagents",
      "manage_task",
      "read_file",
      "read_resource",
      "run_command",
      // Runs a Python script that orchestrates agents and tool calls, in the background unless
      // it ends within WaitMsBeforeAsync. Never asks the person itself: its schema (read from
      // the request 1.5.9 sends) takes only the script, its arguments, its folder and the wait,
      // and its run-workflow skill says a call needing an approval not yet granted is denied,
      // as the person can't be asked from a workflow. Added in 1.5.9.
      "run_workflow",
      "schedule",
      "search_web",
      "send_message",
      // Manages the agents working beside it on a shared board (add, kill, status, models,
      // title). Never asks the person: its schema (read from the request 1.5.7 sends) has no
      // question or prompt, only roster and model actions. Added in 1.5.7.
      "swarm",
      // Shows the person a live checklist of its steps, each call the whole list. Never asks:
      // its schema (read from the request 1.5.16 sends) takes only `steps[{title, status}]`.
      // Added in 1.5.16.
      "update_steps",
      "write_file",
    ],
  },
  // Recorded from opencode 1.19.6 (the pin, 2026-11-22).
  opencode: {
    asking: ["question"],
    other: [
      "apply_patch",
      "bash",
      "edit",
      "glob",
      "grep",
      "list",
      "multiedit",
      "read",
      "skill",
      "task",
      "todoread",
      "todowrite",
      "webfetch",
      "websearch",
      "write",
    ],
  },
  // Its default tools (docs/cli.md, 1.6.0): none asks the person, as pi asks for nothing. Novadeck's
  // own tools come as extension tools (`novadeck_*`). To be checked by tools.e2e.ts at the first run.
  pi: { asking: [], other: ["bash", "edit", "read", "write"] },
}

// How each harness names a tool of Novadeck's own MCP server (`send`, `ask`, ...).
const novadeck: { readonly [agent in AgentName]: RegExp } = {
  claude: /^mcp__plugin_novadeck_novadeck__/,
  codex: /^mcp__(?:plugin_)?novadeck/,
  agy: /^mcp_novadeck_novadeck_/,
  opencode: /^novadeck_/,
  pi: /^novadeck_/,
}

/** The tools classified for a harness, asking or not. */
export const classified = (agent: AgentName): readonly string[] => [
  ...lists[agent].asking,
  ...lists[agent].other,
]

/** The offered tools that are neither Novadeck's own nor classified. */
export const unclassified = (agent: AgentName, offered: readonly string[]): string[] =>
  offered.filter((name) => !novadeck[agent].test(name) && !classified(agent).includes(name))
