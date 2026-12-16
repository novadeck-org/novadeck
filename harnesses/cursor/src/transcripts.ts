import { readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { reportedOr } from "@novadeck/harness-core/conversation"
import { absolute, sessionId } from "@novadeck/harness-core/decode"
import { fieldsOf, parseFields, type Fields } from "@novadeck/harness-core/fields"
import type { TranscriptDecoder, TranscriptEntry } from "@novadeck/harness-core/harness"
import { entry } from "@novadeck/harness-core/items"
import type { Report } from "@novadeck/harness-core/report"
import { shellCall } from "@novadeck/harness-core/tools"
import { transcripts as pi } from "@novadeck/harness-pi/transcripts"

import { describe as describeTool } from "./tools.js"

/**
 * Grok Build writes one JSONL per session:
 * `~/.grok/agent-host/projects/<project>/agent-transcripts/<id>/<id>.jsonl`.
 * The project folder is the working directory with separators and dots removed.
 * A detached worktree's cwd sits under `~/.grok/worktrees/…`; the transcript still lives
 * under that same `.grok` home's `agent-host/projects`.
 * Lines are `{role, message}` (Claude-shaped blocks) or `{type:"turn_ended"}`.
 * Pi-shaped lines still decode, so the scaffold fixtures keep reading.
 */

const sessionFile = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The project folder Grok Build uses under `agent-host/projects`. */
export const projectSlug = (cwd: string): string =>
  cwd.replace(/^[\\/]+/, "").replace(/[\\/]/g, "-").replace(/\./g, "")

/** `GROK_HOME` from the environment, or `~/.grok`. */
export const grokRoot = (env: NodeJS.ProcessEnv = process.env): string => {
  const moved = env.GROK_HOME
  if (moved && moved !== "~") return moved.startsWith("~/") ? join(homedir(), moved.slice(2)) : moved
  return join(homedir(), ".grok")
}

/**
 * The `.grok` home that owns `cwd` or `path` when it sits under that home (a worktree or an
 * `agent-host` transcript); otherwise the process `GROK_HOME` / `~/.grok`.
 */
export const grokHomeOf = (path?: string | null, env: NodeJS.ProcessEnv = process.env): string => {
  if (path) {
    const normalised = path.replace(/\\/g, "/")
    const at = normalised.toLowerCase().indexOf("/.grok/")
    const end = at >= 0 ? at + "/.grok".length : normalised.toLowerCase().endsWith("/.grok")
      ? normalised.length
      : -1
    if (end > 0) {
      const home = normalised.slice(0, end)
      return path.includes("\\") ? home.replace(/\//g, "\\") : home
    }
  }
  return grokRoot(env)
}

/** Where a session's transcript is written when a hook has not named the file yet. */
export const guessTranscript = (cwd: string, id: string): string =>
  join(
    grokHomeOf(cwd),
    "agent-host",
    "projects",
    projectSlug(cwd),
    "agent-transcripts",
    id,
    `${id}.jsonl`,
  )

const namedPath = (payload: Report["payload"]): string | undefined =>
  absolute(payload.transcript_path) ?? absolute(payload.transcriptPath)

/**
 * The session file a hook names (`transcript_path` or `transcriptPath`), for `transcriptOf`.
 * SessionStart often omits it; later tool hooks carry it.
 */
export const namedTranscript = (
  report: Pick<Report, "payload">,
): { sessionId: string; transcript: string } | undefined => {
  const id =
    sessionId(report.payload.session_id) ??
    sessionId(report.payload.conversation_id) ??
    sessionId(report.payload.sessionId)
  const transcript = namedPath(report.payload)
  return id !== undefined && transcript !== undefined ? { sessionId: id, transcript } : undefined
}

const findUnder = async (home: string, id: string): Promise<string | undefined> => {
  const projects = join(home, "agent-host", "projects")
  const folders = await readdir(projects).catch(() => [])
  for (const folder of folders) {
    const path = join(projects, folder, "agent-transcripts", id, `${id}.jsonl`)
    try {
      await readdir(join(projects, folder, "agent-transcripts", id))
    } catch {
      continue
    }
    return path
  }
  return undefined
}

/** Walk `agent-host/projects` under the home that owns `hint` (or the process home). */
const findSession = async (id: string, hint?: string): Promise<string | undefined> => {
  if (!sessionFile.test(id)) return undefined
  const primary = grokHomeOf(hint)
  const found = await findUnder(primary, id)
  if (found) return found
  const fallback = grokRoot()
  return fallback === primary ? undefined : findUnder(fallback, id)
}

const describe = (tool: string, input: string) =>
  /shell|bash|run_terminal_command/i.test(tool) ? shellCall(tool, input) : describeTool(tool, input)

const query = /<user_query>\s*([\s\S]*?)<\/user_query>/

const shown = (text: string): string => query.exec(text)?.[1]?.trim() || text

const blocks = (message: Fields | undefined): readonly Fields[] =>
  (Array.isArray(message?.content) ? message.content : []).flatMap((one) => {
    const block = fieldsOf(one)
    return block ? [block] : []
  })

const grokItems = (line: string): readonly TranscriptEntry[] | undefined => {
  const record = parseFields(line)
  if (!record) return undefined
  if (record.type === "turn_ended") return []
  if (record.role !== "user" && record.role !== "assistant") return undefined
  const message = fieldsOf(record.message)
  if (!message) return []
  const role = record.role === "user" ? "user" : "assistant"
  const at = null
  return blocks(message).flatMap((block): TranscriptEntry[] => {
    if (block.type === "text" && typeof block.text === "string") {
      const text = role === "user" ? shown(block.text) : block.text
      return text ? [entry(role, "text", text, { at })] : []
    }
    if (block.type === "tool_use" && role === "assistant") {
      const name = typeof block.name === "string" ? block.name : "tool"
      const id = typeof block.id === "string" ? block.id : undefined
      return [
        entry("assistant", "tool-call", JSON.stringify(block.input ?? {}), {
          at,
          tool: name,
          ...(id !== undefined && { call: id }),
          describe,
        }),
      ]
    }
    if (block.type === "tool_result") {
      const text =
        typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "")
      const id = typeof block.tool_use_id === "string" ? block.tool_use_id : undefined
      return [
        entry("tool", "tool-result", text, {
          at,
          ...(id !== undefined && { call: id }),
        }),
      ]
    }
    return []
  })
}

export const transcripts: TranscriptDecoder = {
  locate: async (reported, id, subagent) => {
    const root = await reportedOr(reported, id, () => findSession(id, reported))
    if (subagent === null || !sessionFile.test(subagent)) return root
    return join(root, "..", "subagents", `${subagent}.jsonl`)
  },
  items: (line) => grokItems(line) ?? pi.items(line),
  images: () => [],
}
