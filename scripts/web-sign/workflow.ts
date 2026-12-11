// A workflow's jobs, steps and scripts, read from its text: enough of YAML for the files in
// .github/, which are written one way (a job two spaces in, its steps as `- ` items, a script as
// `run:` with a block or a line), and for nothing else. The checks on the job that signs a
// release's page (workflow.test.ts) read release.yml through it, and run that job's scripts as
// they stand there.

/** A step of a job: its keys' values where it has them, and its own lines. */
export type Step = {
  readonly name?: string
  readonly uses?: string
  readonly run?: string
  readonly text: string
}

/** A job of a workflow: its id, its own lines, and its steps in order. */
export type Job = { readonly id: string; readonly text: string; readonly steps: readonly Step[] }

const indentOf = (line: string): number => line.length - line.trimStart().length

// A key's value from `at`, where its line is: a block scalar's lines without their indentation,
// or the line's own text.
const valueAt = (lines: readonly string[], at: number, keyIndent: number, rest: string): string => {
  if (!/^[|>][+-]?\d*\s*$/.test(rest)) return rest.replace(/^(["'])(.*)\1$/, "$2")
  const block: string[] = []
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== "" && indentOf(line) <= keyIndent) break
    block.push(line)
  }
  const indent = Math.min(...block.filter((line) => line.trim() !== "").map(indentOf))
  return block
    .map((line) => line.slice(indent))
    .join("\n")
    .trimEnd()
}

/** Every script in a workflow's or a composite action's text: each `run:` there is. */
export const scriptsOf = (text: string): string[] => {
  const lines = text.split(/\r?\n/)
  return lines.flatMap((line, at) => {
    const found = /^(\s*)(- )?run:\s*(.*)$/.exec(line)
    if (found === null) return []
    return [valueAt(lines, at, found[1]!.length + (found[2]?.length ?? 0), found[3]!)]
  })
}

const stepsOf = (lines: readonly string[]): Step[] => {
  const header = lines.findIndex((line) => /^\s+steps:\s*$/.test(line))
  if (header === -1) return []
  const itemIndent = indentOf(lines[header]!) + 2
  const starts = lines.flatMap((line, at) =>
    at > header && indentOf(line) === itemIndent && line.trimStart().startsWith("- ") ? [at] : [],
  )
  return starts.map((start, index) => {
    const own = lines.slice(start, starts[index + 1] ?? lines.length)
    const key = (name: string): string | undefined => {
      const at = own.findIndex((line, row) =>
        new RegExp(`^\\s{${itemIndent}}${row === 0 ? "- " : "  "}${name}:`).test(line),
      )
      if (at === -1) return undefined
      const rest = own[at]!.slice(own[at]!.indexOf(`${name}:`) + name.length + 1).trim()
      return valueAt(own, at, itemIndent + 2, rest)
    }
    const [name, uses, run] = [key("name"), key("uses"), key("run")]
    return {
      ...(name !== undefined && { name }),
      ...(uses !== undefined && { uses }),
      ...(run !== undefined && { run }),
      text: own.join("\n"),
    }
  })
}

/** A workflow's jobs, by its text. */
export const jobsOf = (workflow: string): Job[] => {
  const lines = workflow.split(/\r?\n/)
  const from = lines.findIndex((line) => /^jobs:\s*$/.test(line))
  if (from === -1) return []
  const rest = lines.slice(from + 1)
  const end = rest.findIndex((line) => /^\S/.test(line) && !line.startsWith("#"))
  const body = end === -1 ? rest : rest.slice(0, end)
  const starts = body.flatMap((line, at) => (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(line) ? [at] : []))
  return starts.map((start, index) => {
    const own = body.slice(start, starts[index + 1] ?? body.length)
    return { id: own[0]!.trim().slice(0, -1), text: own.join("\n"), steps: stepsOf(own) }
  })
}
