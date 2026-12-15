import type {
  AgentSurface,
  Anchor,
  ContractMember,
  Harness,
  Hook,
  JsonSchema,
  McpTool,
} from "../src/atlas.ts"
import { lineAt, type Anchors } from "./anchors.ts"
import { sourceFiles, workingFiles } from "./files.ts"

const mcpFile = "backend/runner/src/shell/mcp.ts"
const managerFile = "backend/runner/src/terminals/manager.ts"
const companionFile = "backend/runner/src/terminals/companion.ts"
const callsFile = "backend/runner/src/terminals/calls.ts"
const leadsFile = "backend/runner/src/terminals/leads.ts"
const teamsFile = "backend/runner/src/terminals/teams.ts"
const worktreeCallsFile = "backend/runner/src/worktrees/calls.ts"
const shippingFile = "backend/runner/src/shipping/service.ts"
const feedbackFile = "backend/runner/src/messaging/feedback.ts"
const peersFile = "backend/runner/src/terminals/peers-host.ts"
const contractFile = "harnesses/core/src/harness.ts"
// The protocol's limits the tool literals name, by the file that exports each.
const limitFiles: Record<string, string> = {
  inboxTextLimits: "contract/protocol/src/inbox.ts",
  maxAskOptions: "contract/protocol/src/inbox.ts",
  maxAskQuestions: "contract/protocol/src/inbox.ts",
  maxQuestionOptions: "contract/protocol/src/inbox.ts",
  maxCommandLines: "contract/protocol/src/text.ts",
  maxFeedbackText: "contract/protocol/src/feedback.ts",
  maxStartupCommand: "contract/protocol/src/terminals.ts",
}

// The method that performs each tool's call, and the runner file it is in.
const handlers: Record<string, { readonly file: string; readonly method: string }> = {
  show: { file: companionFile, method: "show" },
  showing: { file: companionFile, method: "showing" },
  look: { file: companionFile, method: "look" },
  computer: { file: "backend/runner/src/computer/computer.ts", method: "call" },
  close: { file: companionFile, method: "closeShown" },
  open_terminal: { file: callsFile, method: "open" },
  open_agent: { file: callsFile, method: "open" },
  close_terminal: { file: callsFile, method: "closePeer" },
  open_worktree: { file: worktreeCallsFile, method: "open" },
  take_worktree: { file: worktreeCallsFile, method: "take" },
  close_worktree: { file: worktreeCallsFile, method: "close" },
  give_worktree: { file: worktreeCallsFile, method: "give" },
  request_permit: { file: shippingFile, method: "declare" },
  lead: { file: leadsFile, method: "lead" },
  release: { file: leadsFile, method: "release" },
  join: { file: teamsFile, method: "join" },
  leave: { file: teamsFile, method: "leave" },
  hand_lead: { file: teamsFile, method: "hand" },
  send: { file: managerFile, method: "send" },
  agents: { file: managerFile, method: "agents" },
  team: { file: peersFile, method: "team" },
  describe: { file: callsFile, method: "describe" },
  // The Inbox's tools, which the calls' dispatch hands to the Inbox.
  ask: { file: callsFile, method: "call" },
  tell: { file: callsFile, method: "call" },
  done: { file: callsFile, method: "call" },
  feedback: { file: feedbackFile, method: "call" },
}

const lineOf = (source: string | null, pattern: RegExp): number | null => {
  if (source === null) return null
  const index = source.search(pattern)
  return index === -1 ? null : lineAt(source, index)
}

// Each limit's value, read from its `export const <name> = <number or object literal>`. One
// that is no plain literal (it names another constant, say) is reported, and left undefined.
export const readLimits = (
  anchors: Anchors,
  files: Record<string, string> = limitFiles,
): (readonly [string, unknown])[] =>
  Object.entries(files).map(([name, file]) => {
    const value = new RegExp(`^export const ${name} = ([^{\\n]+|\\{[\\s\\S]*?\\n\\})`, "m")
      .exec(anchors.read(file) ?? "")?.[1]
      ?.replace(/\s+as const$/, "")
    if (!value) {
      anchors.report("mcp tools", file, `expected \`export const ${name} = \``)
      return [name, undefined] as const
    }
    try {
      return [name, new Function(`return (${value})`)() as unknown] as const
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      anchors.report("mcp tools", file, `could not evaluate ${name}: ${reason}`)
      return [name, undefined] as const
    }
  })

// Each `const <tool>: Tool<…> = {…}` literal in the MCP server, evaluated for its name,
// description and input schema; the arrow functions inside it are never called.
const extractTools = (anchors: Anchors, packages: HarnessPackage[]): McpTool[] => {
  const source = anchors.read(mcpFile)
  if (source === null) {
    anchors.report("mcp tools", mcpFile, "file not found")
    return []
  }
  const listing = /const tools: readonly Tool<unknown>\[\] = \[([^\]]*)\]/.exec(source)
  if (!listing)
    anchors.report("mcp tools", mcpFile, "expected `const tools: readonly Tool<unknown>[] = [`")
  const listed = listing?.[1] ?? ""
  // The efforts the tools name, read from the contract they come from.
  const effortList = /export const efforts = (\[[^\]]*\])/.exec(
    anchors.read(contractFile) ?? "",
  )?.[1]
  if (!effortList) anchors.report("mcp tools", contractFile, "expected `export const efforts = [`")
  const limits = readLimits(anchors)
  const variables = listed
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
  // The constants the literals spread or name, each ending at a blank line or a comment.
  const preamble = [
    ...source.matchAll(
      /^const (reused|userApproves|gate|teamTo|sharing|meets|agentsMean|teamMeans|ownAgents|agentsHere|planning|together|onward|anchored|decides|peers|approvals|gateApprovals|leadRules|peerRules|rules|gatedRules|agentChoices|entryFields|cwdProperty|whyProperty|focusProperty|effortProperty|anyModel)\b[^=]*=\s*([\s\S]*?)\n(?=\n|\/\/)/gm,
    ),
  ]
    .map(([, name, value]) => `const ${name} = ${value}`)
    .join("\n")
  return variables.flatMap((variable) => {
    const start = source.indexOf(`const ${variable}: Tool<`)
    if (start === -1) {
      anchors.report("mcp tools", mcpFile, `expected "const ${variable}: Tool<"`)
      return []
    }
    const end = source.indexOf("\n}\n", start)
    const literal = source.slice(source.indexOf("= {", start) + 2, end + 2)
    try {
      // The literals name these as mcp.ts imports them from @novadeck/protocol.
      const evaluate = new Function(
        "agentNames",
        "harnesses",
        "efforts",
        ...limits.map(([name]) => name),
        `${preamble}\nreturn ${literal}`,
      ) as (
        ids: string[],
        list: { id: string; name: string }[],
        efforts: string[],
        ...limits: unknown[]
      ) => {
        name: string
        // A function where it follows how the user has agents work together (Herd or Solo).
        description: string | ((mode: string, gated: boolean) => string)
        inputSchema: JsonSchema
      }
      const tool = evaluate(
        packages.map((each) => each.id),
        packages.map((each) => ({ id: each.id, name: each.title })),
        effortList ? (JSON.parse(effortList.replaceAll(/,\s*]/g, "]")) as string[]) : [],
        ...limits.map(([, value]) => value),
      )
      const mapped = handlers[tool.name]
      const line =
        mapped === undefined
          ? null
          : lineOf(
              anchors.read(mapped.file),
              new RegExp(`^  (?:private |async )*${mapped.method}\\(`, "m"),
            )
      if (mapped === undefined)
        anchors.report("mcp tools", mcpFile, `no runner method is mapped to tool ${tool.name}`)
      else if (line === null)
        anchors.report(
          "mcp tools",
          mapped.file,
          `expected a method \`${mapped.method}(\` for tool ${tool.name}`,
        )
      const handler: Anchor | null =
        mapped === undefined || line === null ? null : { file: mapped.file, line }
      return [
        {
          name: tool.name,
          // As Herd, the default, words it.
          description:
            typeof tool.description === "function"
              ? tool.description("herd", false)
              : tool.description,
          input: tool.inputSchema,
          anchor: { file: mcpFile, line: anchors.find(mcpFile, `const ${variable}: Tool<`) },
          handler,
        },
      ]
    } catch (error) {
      anchors.report(
        "mcp tools",
        mcpFile,
        `could not evaluate ${variable}: ${error instanceof Error ? error.message : String(error)}`,
      )
      return []
    }
  })
}

type HarnessPackage = { id: string; title: string; package: string }

// What each agent is called; a new harness package without a name here is flagged.
const titles: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  agy: "Antigravity",
  opencode: "opencode",
  pi: "pi",
}

// The `harnesses/*` packages that are no harness of their own: the shared core, and Nova, which
// is agent pi on pi's adapter (harnesses/nova adds its pin, launcher and model to it).
const notHarnesses = new Set(["core", "nova"])

// Every `harnesses/*` package but those is a harness.
const findHarnessPackages = (repo: string, anchors: Anchors): HarnessPackage[] => {
  // Packages in the working tree: a folder left behind with just an ignored node_modules
  // is none.
  const ids = [
    ...new Set(workingFiles(repo, ["harnesses/*/package.json"]).map((file) => file.split("/")[1])),
  ]
    .filter((id): id is string => id !== undefined && !notHarnesses.has(id))
    .toSorted()
  if (ids.length === 0) anchors.report("harnesses", "harnesses", "found 0 harness packages")
  return ids.map((id) => {
    const manifest = `harnesses/${id}/package.json`
    const name = anchors.readJson<{ name?: string }>(manifest)?.name
    if (titles[id] === undefined)
      anchors.report("harnesses", manifest, `no display name for ${id} in extract/agents.ts`)
    return { id, title: titles[id] ?? id, package: name ?? `@novadeck/harness-${id}` }
  })
}

const hookSummaries: Record<string, string> = {
  SessionStart: "A session begins, resumes or restarts; binds it to the terminal.",
  UserPromptSubmit: "The person submits a prompt, which starts a turn.",
  PreInvocation: "Before each model call; delivers messages with the prompt.",
  Stop: "A turn ends; a waiting message can continue it.",
  StopFailure: "A turn ends on an API error.",
  Interrupt: "The person interrupts a turn.",
  SubagentStart: "A subagent starts.",
  SubagentStop: "A subagent ends.",
  PermissionRequest: "A request is waiting on the person.",
  Elicitation: "The agent asks the person a question.",
  ElicitationResult: "The person answered the agent's question.",
  PreToolUse: "Before a tool call; reports it, and answers at once.",
  PostToolUse: "A tool call finished; delivers the lead's messages.",
  PostToolUseFailure: "A tool call failed.",
  StatusLine: "The status line refreshes; Novadeck passes on the person's own.",
}

// The events a harness registers, whether each is registered only on some machines (inside
// a conditional spread, `...(platform !== "win32" && { … })`), and where in its source they
// are written.
export const hookEvents = (
  source: string,
): { events: { event: string; conditional: boolean }[]; from: number } => {
  const list = /^(?:export )?const events = \[([^\]]*)\]/m.exec(source)
  if (list?.[1] !== undefined) {
    return {
      events: [...list[1].matchAll(/"(\w+)"/g)].map(([, event]) => ({
        event: event ?? "",
        conditional: false,
      })),
      from: list.index,
    }
  }
  const from = source.indexOf('path: "hooks.json"')
  if (from === -1) return { events: [], from: 0 }
  const body = source.slice(from, source.indexOf("settings:", from))
  // Each `...(` and the offset of the parenthesis that closes it.
  const spreads = [...body.matchAll(/\.\.\.\(/g)].map((match): [number, number] => {
    let depth = 0
    for (let i = match.index + 4; i < body.length; i++) {
      if (body[i] === "(") depth += 1
      else if (body[i] === ")" && --depth < 0) return [match.index, i]
    }
    return [match.index, body.length]
  })
  const events = new Map<string, boolean>()
  for (const match of body.matchAll(/\b([A-Z]\w+): \[/g))
    if (!events.has(match[1]!))
      events.set(
        match[1]!,
        spreads.some(([open, close]) => match.index > open && match.index < close),
      )
  return { events: [...events].map(([event, conditional]) => ({ event, conditional })), from }
}

// A status line that reports to Novadeck is a hook too, registered apart from the others:
// Claude Code's `hook(platform, "StatusLine")`, Antigravity's `NOVADECK_HOOK agy StatusLine`.
const statusLine = /\bhook\(\w+, "StatusLine"\)|NOVADECK_HOOK%?"? \w+ StatusLine\b/

const lineFrom = (source: string, needle: string, from: number): number | null => {
  const index = source.indexOf(needle, from)
  return index === -1 ? null : lineAt(source, index)
}

const extractHarnesses = (
  repo: string,
  anchors: Anchors,
  packages: HarnessPackage[],
): { harnesses: Harness[]; hooks: Hook[] } => {
  const harnesses: Harness[] = []
  const hooks: Hook[] = []
  for (const { id, title, package: pkg } of packages) {
    const file = `harnesses/${id}/src/index.ts`
    const source = anchors.read(file)
    if (source === null) {
      anchors.report("harnesses", file, "file not found")
      continue
    }
    const start = source.indexOf(`export const ${id} = {`)
    const end = source.indexOf("} satisfies Harness", start)
    if (start === -1) anchors.report("harnesses", file, `expected "export const ${id} = {"`)
    if (end === -1) anchors.report("harnesses", file, 'expected "} satisfies Harness"')
    const members =
      start === -1 || end === -1
        ? []
        : [...source.slice(start, end).matchAll(/^ {2}(\w+)\s*[:,(]/gm)].map(
            ([, name]) => name ?? "",
          )
    harnesses.push({
      id,
      title,
      package: pkg,
      implements: [...new Set(members)],
      anchor: { file, line: anchors.find(file, `export const ${id} = {`) },
    })
    // Its hook events are in its plugin.ts where it has one, else in its index.ts.
    const pluginFile = `harnesses/${id}/src/plugin.ts`
    const pluginSource = anchors.read(pluginFile)
    const hooksFile = pluginSource === null ? file : pluginFile
    const { events, from } = hookEvents(pluginSource ?? source)
    if (events.length === 0)
      anchors.report(
        "harnesses",
        hooksFile,
        "found 0 hook events (`const events = [` or hooks.json)",
      )
    for (const { event, conditional } of events) {
      hooks.push({
        harness: id,
        event,
        conditional,
        summary: hookSummaries[event] ?? "A hook Novadeck registers.",
        anchor: {
          file: hooksFile,
          line:
            lineFrom(pluginSource ?? source, `"${event}"`, from) ??
            lineFrom(pluginSource ?? source, `${event}:`, from) ??
            anchors.find(hooksFile, event),
        },
      })
    }
    if (!events.some(({ event }) => event === "StatusLine"))
      for (const each of sourceFiles(repo, `harnesses/${id}/src`)) {
        const text = anchors.read(each) ?? ""
        const index = text.search(statusLine)
        if (index === -1) continue
        hooks.push({
          harness: id,
          event: "StatusLine",
          conditional: false,
          summary: hookSummaries.StatusLine!,
          anchor: { file: each, line: lineAt(text, index) },
        })
        break
      }
  }
  return { harnesses, hooks }
}

const memberNotes: Record<string, string> = {
  id: "Which agent it is.",
  disconnect: "Its plugin commands that remove Novadeck.",
}

// The members of `type Harness` in harnesses/core, with their doc comments' first sentence.
const extractContract = (anchors: Anchors): ContractMember[] => {
  const source = anchors.read(contractFile)
  if (source === null) {
    anchors.report("harness contract", contractFile, "file not found")
    return []
  }
  const lines = source.split("\n")
  const first = lines.findIndex((line) => line.startsWith("export type Harness = {"))
  if (first === -1) {
    anchors.report("harness contract", contractFile, 'expected "export type Harness = {"')
    return []
  }
  const members: ContractMember[] = []
  let doc: string[] = []
  for (let index = first + 1; index < lines.length; index++) {
    const line = lines[index] ?? ""
    if (line === "}") break
    const text = line.trim()
    if (line.startsWith("  /**")) {
      doc = []
      if (text.endsWith("*/")) doc.push(text.slice(3, -2).trim())
      else if (text.length > 3) doc.push(text.slice(3).trim())
      continue
    }
    if (line.startsWith("   ") && (text.startsWith("*") || text.startsWith("/"))) {
      const piece = text.replace(/^\*\/?\s?/, "").trim()
      if (piece !== "" && !text.startsWith("*/")) doc.push(piece)
      continue
    }
    const member = /^ {2}readonly (\w+)(\?)?:/.exec(line)
    if (member) {
      const summary =
        doc.join(" ").replace(/\s+/g, " ").trim() || (memberNotes[member[1] ?? ""] ?? "")
      const sentence = /^.*?[.:](?=\s|$)/.exec(summary)?.[0] ?? summary
      members.push({
        name: member[1] ?? "",
        optional: member[2] === "?",
        summary: sentence,
        anchor: { file: contractFile, line: index + 1 },
      })
      doc = []
    }
  }
  if (members.length === 0)
    anchors.report("harness contract", contractFile, "found 0 members in `Harness`")
  return members
}

// Novadeck as an agent sees it: MCP tools, hooks, the harness contract and the harnesses.
export const extractAgents = (repo: string, anchors: Anchors): AgentSurface => {
  const packages = findHarnessPackages(repo, anchors)
  const { harnesses, hooks } = extractHarnesses(repo, anchors, packages)
  const tools = extractTools(anchors, packages)
  if (tools.length === 0) anchors.report("mcp tools", mcpFile, "found 0 tools")
  return { tools, hooks, contract: extractContract(anchors), harnesses }
}
