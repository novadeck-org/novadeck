import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { NovaService } from "@novadeck/harness-nova/ticket"
import type { Project } from "@novadeck/protocol"

import {
  builderTaskFile,
  gameFrame,
  keptLine,
  mateTask,
  nudgeLine,
  parts,
  playtester,
  projectNote,
  sandboxNote,
  shellRule,
  testerTask,
  testerTaskFile,
  tourBrief,
  type Serving,
} from "./brief.js"
import { TourError } from "./errors.js"
import { tourFolder, tourMarker } from "./folder.js"
import { tourBriefMark } from "./notices.js"
import { TourRecords } from "./records.js"
import { repositoryAssets, type TourAssets } from "./seed.js"
import { describe, expect, findProgram, git, it } from "./test.js"
import { Tour, type TourHost } from "./tour.js"

const conflict = (error: unknown): boolean =>
  error instanceof TourError && error.code === "CONFLICT"

// How the dev server runs, unless a test says otherwise: not what this computer has.
const served: Serving = { command: "node dev.mjs 5173", url: "http://127.0.0.1:5173/" }

const tourIn = (
  home: string,
  options: {
    projects?: Project[]
    // Nova: in place by default; `false` for a runner without it, or a download.
    nova?: false | (() => Promise<string>)
    // What Nova's model service gives, or the refusal it makes; a ticket by default.
    service?: () => Promise<NovaService>
    // The runs and their leads, as a runner started again finds them.
    records?: TourRecords
    notices?: [string, string][]
    shown?: readonly string[]
    // How each removal goes; at once by default.
    removal?: () => Promise<void>
    // Each terminal's folder; the tour's own by default.
    cwds?: Readonly<Record<string, string>>
    // The terminal leading each led terminal.
    leads?: Readonly<Record<string, string>>
    // How the dev server runs here; `served` by default.
    serving?: Serving | null
    // Where the seed's files are, if not in the repository.
    assets?: TourAssets
    // Terminals that refuse a notice with an error, as one that is gone.
    gone?: readonly string[]
  } = {},
) => {
  const projects = options.projects ?? []
  const rung = options.notices ?? []
  const removed: string[] = []
  let folders = 0
  const host: TourHost = {
    git,
    findProgram,
    home,
    ...(options.assets !== undefined && { assets: options.assets }),
    serving: () => Promise.resolve(options.serving === undefined ? served : options.serving),
    ...(options.nova !== false && {
      nova: options.nova ?? (() => Promise.resolve("/data/nova/1.6.0/pi/pi")),
    }),
    service:
      options.service ?? (() => Promise.resolve({ ok: true, env: { NOVADECK_NOVA_KEY: "T" } })),
    ...(options.records !== undefined && { records: options.records }),
    projects: {
      list: () => projects.filter(({ id }) => !removed.includes(id)),
      remove: (id) => {
        // Removed meanwhile, as from another window: the runner resolves.
        if (removed.includes(id)) return Promise.resolve()
        removed.push(id)
        return options.removal?.() ?? Promise.resolve()
      },
    },
    notice: (terminalId, text) => {
      if (options.gone?.includes(terminalId)) throw new Error("The terminal isn't there.")
      if (!(options.shown ?? ["lead"]).includes(terminalId)) return false
      rung.push([terminalId, text])
      return true
    },
    cwdOf: (terminalId) => options.cwds?.[terminalId] ?? tourFolder(home),
    leadOf: (terminalId) => options.leads?.[terminalId],
    handleOf: (terminalId) => `h-${terminalId}`,
    worktreesFolder: () => void folders++,
  }
  const tour = new Tour(host)
  // The lead's brief as the tour rings it now, composed of the run last readied.
  const brief = (): string => {
    tour.brief("lead")
    return rung.at(-1)![1]
  }
  return {
    tour,
    removed,
    brief,
    folders: () => folders,
  }
}

const project = (id: string, cwd: string): Project => ({ id, name: id, cwd, pinned: false })

const scratchHome = async (resources: { defer: (cleanup: () => Promise<void>) => void }) => {
  const home = await mkdtemp(join(tmpdir(), "novadeck-tour-home-"))
  resources.defer(() => rm(home, { recursive: true, force: true }))
  return home
}

type Resources = { defer: (cleanup: () => Promise<void>) => void }

// A run readied in a scratch home, its notices kept, with the terminals `lead`, `mine` and `next`
// showing in the tour's folder unless the options say otherwise.
const readied = async (resources: Resources, options: Parameters<typeof tourIn>[1] = {}) => {
  const home = await scratchHome(resources)
  const notices: [string, string][] = []
  const made = tourIn(home, { notices, shown: ["lead", "mine", "next"], ...options })
  await made.tour.prepare()
  return { ...made, notices, home }
}

// What is in a folder, every file by its name with `/`.
const filesOf = async (folder: string, prefix = ""): Promise<string[]> => {
  const entries = await readdir(join(folder, prefix), { withFileTypes: true })
  const names = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory() ? filesOf(folder, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
    ),
  )
  return names.flat()
}

describe("readying the tour", () => {
  it("writes the seed project, the libraries and the brief's files, and answers the launch line", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home)
    const prepared = await tour.prepare()
    const directory = tourFolder(home)
    expect(prepared).toMatchObject({
      directory,
      brief: "doorbell",
      model: "nova/gpt-6.1-terra",
      removed: [],
      page: true,
    })
    expect(prepared.command).toBe("novadeck-nova --model nova/gpt-6.1-terra --thinking medium")
    const files = await filesOf(directory)
    expect(files).toEqual(
      expect.arrayContaining([
        tourMarker,
        "AGENTS.md",
        "CLAUDE.md",
        ".claude/settings.json",
        ".gitignore",
        "README.md",
        "dev.mjs",
        "dev.py",
        "index.html",
        "kit/README.md",
        "src/main.js",
        "src/game.js",
        "src/world.js",
        "vendor/three/build/three.module.js",
        "vendor/three/build/three.core.js",
        "vendor/three/LICENSE",
      ]),
    )
    expect(await readFile(join(directory, "AGENTS.md"), "utf8")).toBe(sandboxNote("pi"))
    expect(await readFile(join(directory, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n")
    expect(JSON.parse(await readFile(join(directory, ".claude", "settings.json"), "utf8"))).toEqual(
      { permissions: { defaultMode: "acceptEdits" } },
    )
    // The library is written as it is.
    const assets = await repositoryAssets()
    expect(await readFile(join(directory, "vendor", "three", "build", "three.module.js"))).toEqual(
      await readFile(join(assets.three, "build", "three.module.js")),
    )
    expect(
      (await stat(join(directory, "vendor", "three", "build", "three.core.js"))).size,
    ).toBeGreaterThan(100_000)
  })

  it("says there is no page where the dev server can't run here", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home, { serving: null })
    await expect(tour.prepare()).resolves.toMatchObject({ page: false })
  })

  it("removes the projects open at its folder, and no other", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour, removed } = tourIn(home, {
      projects: [project("old-tour", tourFolder(home)), project("mine", join(home, "code"))],
    })
    const prepared = await tour.prepare()
    expect(prepared.removed).toEqual(["old-tour"])
    expect(removed).toEqual(["old-tour"])
  })

  it.for([
    ["can't start Nova", false, "can't start Nova here"],
    [
      "has Nova switched off",
      () => Promise.reject(new Error("Turn on Nova in Preferences > Experimental.")),
      "couldn't get Nova, so the tour can't start. Turn on Nova in Preferences > Experimental.",
    ],
    [
      "can't download it",
      () => Promise.reject(new Error("Pi's download failed: no answer from github.com.")),
      "couldn't get Nova, so the tour can't start. Pi's download failed: no answer",
    ],
  ] as const)(
    "refuses where it %s, changing nothing and asking for no ticket",
    async ([, nova, said], { resources }) => {
      const home = await scratchHome(resources)
      const asked: string[] = []
      const { tour, removed } = tourIn(home, {
        nova,
        projects: [project("old-tour", tourFolder(home))],
        service: () => (asked.push("ticket"), Promise.resolve({ ok: true, env: {} })),
      })
      await expect(tour.prepare()).rejects.toSatisfy(conflict)
      await expect(tour.prepare()).rejects.toThrow(said)
      expect(removed).toEqual([])
      expect(asked).toEqual([])
      await expect(readdir(tourFolder(home))).rejects.toThrow()
    },
  )

  it("waits for Nova before anything else, then asks Nova's model service for its ticket", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const asked: string[] = []
    let done: (program: string) => void = () => {}
    const { tour } = tourIn(home, {
      nova: () => (
        asked.push("nova"),
        new Promise<string>((resolve) => {
          done = resolve
        })
      ),
      service: () => (asked.push("ticket"), Promise.resolve({ ok: true, env: {} })),
    })
    const prepared = tour.prepare()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(asked).toEqual(["nova"])
    done("/data/nova")
    await expect(prepared).resolves.toMatchObject({
      command: expect.stringMatching(/^novadeck-nova /),
    })
    expect(asked).toEqual(["nova", "ticket"])
  })

  it("shows the service's refusal as it words it, changing nothing", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour, removed } = tourIn(home, {
      projects: [project("old-tour", tourFolder(home))],
      service: () =>
        Promise.resolve({
          ok: false,
          reason: "You've used today's free Nova tickets. Try again tomorrow.",
        }),
    })
    await expect(tour.prepare()).rejects.toThrow(
      "You've used today's free Nova tickets. Try again tomorrow.",
    )
    expect(removed).toEqual([])
    await expect(readdir(tourFolder(home))).rejects.toThrow()
    // A refused run starts none, so a next one isn't "already starting".
    await expect(tour.prepare()).rejects.toThrow("free Nova tickets")
  })

  it("keeps no ticket of its own: its records hold its lead alone, for its owner alone", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const file = join(home, "tour-runs.json")
    const { tour } = tourIn(home, { records: new TourRecords(file) })
    await tour.prepare()
    tour.brief("lead")
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ tour: { lead: "lead" } })
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  it("lets the lead, resumed in a runner started again, open its teammates, and no one else", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const file = join(home, "tour-runs.json")
    const projects: Project[] = []
    const first = tourIn(home, { projects, records: new TourRecords(file) })
    await first.tour.prepare()
    projects.push(project("tour", tourFolder(home)))
    first.tour.brief("lead")
    // The runner starts again: nothing of the run is in memory.
    const again = tourIn(home, { projects, records: new TourRecords(file) })
    expect(again.tour.openPolicy("lead").program?.("pi", tourFolder(home))).toBe("novadeck-nova")
    expect(again.tour.openPolicy("mate").refusal).toMatch(/only the lead of Novadeck's tour/i)
  })

  it("removes a project inside its folder too", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home, {
      projects: [project("inside", join(tourFolder(home), "site"))],
    })
    await expect(tour.prepare()).resolves.toMatchObject({ removed: ["inside"] })
  })

  it("empties its folder only once a removal under way has closed its terminals", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const directory = tourFolder(home)
    const { tour: first } = tourIn(home)
    await first.prepare()
    let closed: () => void = () => {}
    let begun: () => void = () => {}
    const closing = new Promise<void>((resolve) => (begun = resolve))
    const { tour } = tourIn(home, {
      projects: [project("closing", directory)],
      removal: () => {
        begun()
        return new Promise<void>((resolve) => (closed = resolve))
      },
    })
    const prepared = tour.prepare()
    // Waited for, not timed: readying gets to the removal only after its git and its probes,
    // which take a while on a slow machine.
    await closing
    // Still closing: what the earlier run left is untouched.
    await writeFile(join(directory, "scratch.html"), "<p>made</p>")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await readdir(directory)).toContain("scratch.html")
    closed()
    await prepared
    expect(await readdir(directory)).not.toContain("scratch.html")
  })

  it("says so in words where the seed's files can't be read, changing nothing", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const real = await repositoryAssets()
    const { tour, removed } = tourIn(home, {
      assets: { ...real, seed: join(home, "missing") },
      projects: [project("old-tour", tourFolder(home))],
    })
    const refused = await tour.prepare().catch((error: unknown) => error)
    expect(refused).toSatisfy(conflict)
    expect((refused as Error).message).toMatch(/project files couldn't be read/)
    expect(removed).toEqual([])
    await expect(readdir(tourFolder(home))).rejects.toThrow()
  })

  it("takes the next folder where the person kept the first, whose project stays open", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const kept = tourFolder(home)
    await mkdir(kept, { recursive: true })
    await writeFile(join(kept, "game.js"), "mine\n")
    const { tour, removed } = tourIn(home, { projects: [project("kept", kept)] })
    const prepared = await tour.prepare()
    expect(prepared.directory).toBe(tourFolder(home, 2))
    expect(prepared.removed).toEqual([])
    expect(removed).toEqual([])
    expect(await readdir(kept)).toEqual(["game.js"])
  })

  it("reuses the folder it made, wiping it, as long as the marker is in it", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home)
    const first = await tour.prepare()
    await writeFile(join(first.directory, "extra.txt"), "x")
    const second = await tour.prepare()
    expect(second.directory).toBe(first.directory)
    expect(await readdir(second.directory)).not.toContain("extra.txt")
  })

  it("refuses where its first folder is no folder at all", async ({ resources }) => {
    const home = await scratchHome(resources)
    await mkdir(join(home, ".novadeck"), { recursive: true })
    await writeFile(tourFolder(home), "not a folder")
    await expect(tourIn(home).tour.prepare()).rejects.toSatisfy(conflict)
  })

  it("refuses a second run while the first is being readied", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home)
    const first = tour.prepare()
    await expect(tour.prepare()).rejects.toSatisfy(conflict)
    await first
    await expect(tour.prepare()).resolves.toMatchObject({ brief: "doorbell" })
  })
})

// The arguments the brief gives `open_agent` for its teammates, and how many it opens.
const opened = (text: string): { count: string; with: string } | undefined => {
  const found = /Call `open_agent` (\w+), with (agent "[^\n]*?), one per builder/.exec(text)
  return found ? { count: found[1]!, with: found[2]! } : undefined
}

describe("the sandbox repo", () => {
  it("is a git repo on main with one commit by the tour, the marker and the libraries kept out of it", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home)
    await tour.prepare()
    const directory = tourFolder(home)
    const gitIn = (...args: string[]) =>
      execFileSync("git", ["-C", directory, ...args], {
        encoding: "utf8",
      }).trim()
    expect(gitIn("branch", "--show-current")).toBe("main")
    expect(gitIn("rev-list", "--count", "HEAD")).toBe("1")
    expect(gitIn("log", "--format=%an <%ae>")).toBe("Novadeck tour <tour@novadeck.invalid>")
    expect(gitIn("status", "--porcelain")).toBe("")
    const tracked = gitIn("ls-files").split("\n")
    expect(tracked).toEqual(
      expect.arrayContaining([
        ".gitignore",
        "AGENTS.md",
        "CLAUDE.md",
        "README.md",
        "dev.mjs",
        "kit/game.js",
        "src/main.js",
      ]),
    )
    expect(tracked).not.toContain(tourMarker)
    expect(tracked.some((name) => name.startsWith(".claude/"))).toBe(false)
    expect(tracked.filter((name) => name.startsWith("vendor/"))).toEqual([])
  })

  it("commits the project's own note while the folder holds the sandbox's, the status clean", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home)
    await tour.prepare()
    const directory = tourFolder(home)
    const gitIn = (...args: string[]) =>
      execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim()
    expect(await readFile(join(directory, "AGENTS.md"), "utf8")).toBe(sandboxNote("pi"))
    expect(gitIn("show", "HEAD:AGENTS.md")).toBe(projectNote.trim())
    expect(gitIn("status", "--porcelain")).toBe("")
    // A worktree made during the tour carries the project, not the tour's rules or settings.
    const worktree = join(home, "mine")
    gitIn("worktree", "add", "-b", "hero", worktree)
    expect(await readFile(join(worktree, "AGENTS.md"), "utf8")).toBe(projectNote)
    expect(await readdir(worktree)).not.toContain(".claude")
  })

  it("gives a worktree of it no vendor folder, while the folder itself has it", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home)
    await tour.prepare()
    const directory = tourFolder(home)
    const worktree = join(home, "worktree")
    execFileSync("git", ["-C", directory, "worktree", "add", "-b", "hero", worktree], {
      encoding: "utf8",
    })
    expect(await readdir(worktree)).not.toContain("vendor")
    expect(await readdir(worktree)).toContain("src")
    expect(await readdir(directory)).toContain("vendor")
  })

  it("is made afresh for each run, one commit again", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home)
    await tour.prepare()
    const directory = tourFolder(home)
    await writeFile(join(directory, "src", "main.js"), "changed\n")
    await tour.prepare()
    expect(await readFile(join(directory, "src", "main.js"), "utf8")).not.toBe("changed\n")
    expect(
      execFileSync("git", ["-C", directory, "rev-list", "--count", "HEAD"], {
        encoding: "utf8",
      }).trim(),
    ).toBe("1")
  })

  it("makes the folder agents' worktrees live in", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour, folders } = tourIn(home)
    await tour.prepare()
    expect(folders()).toBe(1)
  })
})

describe("the brief's facts", () => {
  it("has the lead open a builder per part on the tour's model, its task laid in the folder", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour, brief } = tourIn(home)
    await tour.prepare()
    const text = brief()
    expect(opened(text)?.count).toBe("twice")
    expect(parts).toHaveLength(2)
    for (const part of parts)
      expect(text).toContain(
        `[[role]] ${part.role} [[branch]] ${part.branch} [[part]] ${part.owns}`,
      )
    expect(text).toContain(`"Read ${builderTaskFile} in the folder you start in and do it, with"`)
    expect(text).toContain(gameFrame)
    // The task itself is laid in the folder, out of git, not quoted in the brief.
    const laid = await readFile(join(tourFolder(home), builderTaskFile), "utf8")
    expect(laid).toContain("You are [[role]], one of two builders")
    expect(text).not.toContain("You are [[role]], one of two builders")
  })

  it("has the builders pitch and argue before the person picks, then the lead plan", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour, brief } = tourIn(home)
    await tour.prepare()
    const text = brief()
    const pitched = text.indexOf('The first "Pitches:" a builder sends')
    expect(pitched).toBeGreaterThan(text.indexOf("Call `open_agent` twice"))
    expect(text.indexOf('subject "Which game shall we build?"')).toBeGreaterThan(pitched)
    expect(text.indexOf("Write\n  PLAN.md")).toBeGreaterThan(pitched)
  })

  it("opens a playtester once both first versions are in, and steers on its directions", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour, brief } = tourIn(home)
    await tour.prepare()
    const text = brief()
    const tester = text.indexOf("Once both are in, call `open_agent` once more")
    expect(tester).toBeGreaterThan(0)
    expect(text).toContain(`"Read ${testerTaskFile} in the folder you start in and do it`)
    const laid = await readFile(join(tourFolder(home), testerTaskFile), "utf8")
    expect(laid).toContain(`You are the ${playtester.role} of a browser game`)
    expect(text.indexOf('subject "Where should it go next?"')).toBeGreaterThan(tester)
  })

  it("names the serving command and the page's address where the game can be served", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour, brief } = tourIn(home, {
      serving: { command: "python3 dev.py 6123", url: "http://127.0.0.1:6123/" },
    })
    await tour.prepare()
    const text = brief()
    expect(text).toContain('`command` "python3 dev.py 6123"')
    expect(text).toContain("http://127.0.0.1:6123/")
    // It asks to run the server first, before its team, as the seed plays already, and shows the
    // page once the server has started; the builders and the playtester look at that page.
    const serve = text.indexOf("Call `open_terminal`")
    expect(serve).toBeGreaterThan(0)
    expect(serve).toBeLessThan(text.indexOf("Call `open_agent`"))
    expect(text).toMatch(/When\s+Novadeck says it started, call `show`/)
    const laid = await readFile(join(tourFolder(home), builderTaskFile), "utf8")
    expect(laid).toContain('`look` with page {"url": "http://127.0.0.1:6123/"}')
  })

  it("names neither where it can't", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour, brief } = tourIn(home, { serving: null })
    await tour.prepare()
    const text = brief()
    expect(text).not.toContain("dev.mjs")
    expect(text).not.toContain("dev.py")
    expect(text).not.toContain("127.0.0.1")
    expect(text).not.toContain("Game server")
    expect(text).not.toContain("`look` with page")
  })

  it("has the lead open its teammates on Nova, GPT-6 Luna at medium", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour, brief } = tourIn(home)
    await tour.prepare()
    expect(opened(brief())?.with).toBe(
      'agent "pi", model "nova/gpt-6-luna", effort "medium" and no `cwd`',
    )
  })

  it("never names the person, and tells its agents not to", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour, brief } = tourIn(home)
    await tour.prepare()
    const text = brief()
    expect(text).toContain(`Never use the person's name: say "you"`)
    expect(text).not.toMatch(/\bNAME\b/)
  })
})

describe("ringing the tour's brief", () => {
  it("rings the lead's whole script to the terminal's agent", async ({ resources }) => {
    const home = await scratchHome(resources)
    const notices: [string, string][] = []
    const { tour } = tourIn(home, { notices, shown: ["t1"] })
    await tour.prepare()
    tour.brief("t1")
    expect(notices).toHaveLength(1)
    const [id, text] = notices[0]!
    expect(id).toBe("t1")
    expect(text.startsWith(tourBriefMark)).toBe(true)
    expect(text).toContain("## Steps")
    // That it fits one delivery is the runner's to check (its messaging's tour-briefs test).
  })

  it("is refused before a run is readied", () => {
    const { tour } = tourIn("/nowhere")
    expect(() => tour.brief("lead")).toThrow(/hasn't been readied/)
  })

  it("refuses a terminal whose agent hasn't shown yet", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home, { shown: [] })
    await tour.prepare()
    expect(() => tour.brief("t1")).toThrow(TourError)
  })

  it("rings only the tour's own terminals", async ({ resources }) => {
    const home = await scratchHome(resources)
    const notices: [string, string][] = []
    const { tour } = tourIn(home, { notices, shown: ["mine"], cwds: { mine: "/h/code" } })
    await tour.prepare()
    expect(() => tour.brief("mine")).toThrow(/isn't one of the tour's/)
    expect(notices).toEqual([])
  })
})

describe("what the briefs say of the shell", () => {
  // Nova asks no one before a command, so its agents may check their work with node; Codex
  // reads files only through its shell; the others have tools of their own for files.
  it("lets Nova test with node, Codex read files, and the others run none", () => {
    expect(shellRule("pi")).toMatch(/node --check/)
    expect(shellRule("pi")).toMatch(/never install anything, run git or start a server/)
    expect(shellRule("codex")).toMatch(/only to read files/)
    expect(shellRule("claude")).toBe("Run no shell command.")
    expect(shellRule("agy")).toBe("Run no shell command.")
  })

  it("says so in the folder's note, and the brief lets the team check its work", () => {
    for (const agent of ["pi", "claude", "codex", "agy"] as const)
      expect(sandboxNote(agent)).toContain(shellRule(agent))
    const lead = tourBrief({ lead: "@fox", mate: { agent: "pi", model: "m" }, serving: null })
    expect(lead).toContain("run `node --check`")
    expect(lead).toContain("Install nothing, run no git")
  })
})

describe("the teammates' task", () => {
  const task = mateTask("http://127.0.0.1:5180/")

  it("leaves the role, branch, part, lens and other builder for the lead to write in, and runs no git", () => {
    for (const name of ["[[role]]", "[[branch]]", "[[part]]", "[[lens]]", "[[other]]", "[[lead]]"])
      expect(task).toContain(name)
    expect(task).toContain("run no git")
    expect(task).toContain('`send` [[lead]] "[[role]]: first version in"')
    expect(task).toContain('`send` [[lead]] "[[role]]: polished"')
  })

  it("has builders pitch to each other, settle three, then talk, ask the person once, and look", () => {
    expect(task).toContain("`send` [[other]] both")
    expect(task).toMatch(/`send` \[\[lead\]\] "Pitches:"/)
    expect(task).toContain("if you are World, send [[lead]] nothing")
    // Each pitch names its world and hero, so the person's pick shows in the game's look.
    expect(task).toContain('"<title>: <world>\n   · <hero> · <the play>", in two different worlds')
    expect(task).toContain("in at least two worlds")
    expect(task).toContain("ask the person\nnothing, open no worktree and write no file")
    expect(task).toContain("once\n   your lines on [[other]]'s are sent, settle three")
    expect(task).toContain("wait for no more")
    expect(task).toContain(
      "`send` [[other]] one line: the zone and thing kinds and the words your file names",
    )
    expect(task).toContain(
      "`ask` the person one question, once in the whole tour, that decides what your part becomes",
    )
    expect(task).toContain("never its world or hero again, a colour\n   or a number")
    expect(task).toContain("Don't wait")
    expect(task).toContain('`look` with page {"url": "http://127.0.0.1:5180/"}')
    expect(mateTask(undefined)).not.toContain("`look` with page")
  })

  it("fixes what the playtester reports and builds where the person said the game goes", () => {
    expect(task).toContain("fix what the playtester reports in your file")
    expect(task).toContain("where the person said the game goes next")
    expect(mateTask(undefined)).toContain('`send` [[lead]] "[[role]]: polished"')
    expect(task).toContain("wait on no check of\n[[other]]'s")
  })

  it("builds on the seed's kit", () => {
    expect(task).toContain("kit/README.md")
    expect(task).toContain("Start from the\n   game in kit/samples/ nearest the pick")
    expect(task).toContain("looks nothing like the\n   grey box")
    expect(task).toContain("never rewrite the\n   kit")
  })
})

describe("the playtester's task", () => {
  const task = testerTask("http://127.0.0.1:5180/")

  it("plays the page, changes no file, and reports to the owners and the lead", () => {
    expect(task).toContain("You change no file")
    expect(task).toMatch(/For each, `show` with page \{"url":\s+<it>\} and `open` left off/)
    // It can't press keys: it watches the round play itself, at its start, middle and end.
    for (const at of [0, 50, 100, 200])
      expect(task).toContain(`"http://127.0.0.1:5180/?watch&seed=1&t=${at}"`)
    expect(task).toMatch(/`send` each builder whose file is at\s+fault one line/)
    // Its second look comes once the builders are done: it tells only the lead.
    expect(task).toContain("The\n   builders are done now: send them nothing.")
    expect(task).toContain(`\`send\` [[lead]] "${playtester.role}: first version in"`)
    expect(task).toContain(`\`send\` [[lead]] "${playtester.role}: polished"`)
  })
})

describe("the artist", () => {
  it("is gone: asking for it is refused, ringing nothing", async ({ resources }) => {
    const { tour, brief, notices } = await readied(resources)
    brief()
    const before = notices.length
    expect(() => tour.artist("mine")).toThrow(/no artist/)
    expect(notices).toHaveLength(before)
  })
})

describe("the person keeping the project", () => {
  const statusOf = (directory: string) =>
    execFileSync("git", ["-C", directory, "status", "--porcelain"], { encoding: "utf8" }).trim()

  it("hands the folder over: no marker, the project's note, none of the tour's Claude settings", async ({
    resources,
  }) => {
    const { tour, brief, home } = await readied(resources)
    brief()
    await tour.keep()
    const directory = tourFolder(home)
    const files = await filesOf(directory)
    expect(files).not.toContain(tourMarker)
    expect(files).not.toContain(".claude/settings.json")
    expect(await readdir(directory)).not.toContain(".claude")
    expect(files).not.toContain(builderTaskFile)
    expect(files).not.toContain(testerTaskFile)
    expect(await readFile(join(directory, "AGENTS.md"), "utf8")).toBe(projectNote)
    // The project itself is whole.
    expect(files).toEqual(
      expect.arrayContaining(["src/main.js", "vendor/three/build/three.module.js"]),
    )
  })

  it("leaves git as the person's own: clean, nothing of the tour's tracked or excluded", async ({
    resources,
  }) => {
    const { tour, brief, home } = await readied(resources)
    brief()
    await tour.keep()
    const directory = tourFolder(home)
    expect(statusOf(directory)).toBe("")
    const gitIn = (...args: string[]) =>
      execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim()
    expect(gitIn("ls-files")).not.toContain(".claude/")
    expect(gitIn("ls-files", "-v", "AGENTS.md")).toMatch(/^H /)
    const exclude = await readFile(join(directory, ".git", "info", "exclude"), "utf8")
    expect(exclude).not.toContain("settings.json")
    expect(exclude).not.toContain(tourMarker)
  })

  it("keeps the person's own files in .claude", async ({ resources }) => {
    const { tour, brief, home } = await readied(resources)
    brief()
    await writeFile(join(tourFolder(home), ".claude", "mine.md"), "mine")
    await tour.keep()
    expect(await readdir(join(tourFolder(home), ".claude"))).toEqual(["mine.md"])
  })

  it("rings the lead that the tour is over, and forgets the run", async ({ resources }) => {
    const { tour, brief, notices } = await readied(resources)
    brief()
    await tour.keep()
    expect(notices.at(-1)).toEqual(["lead", keptLine])
    expect(() => tour.brief("lead")).toThrow(/hasn't been readied/)
  })

  it("readies the next run only once the last is kept, in a folder of its own", async ({
    resources,
  }) => {
    const cwds: Record<string, string> = {}
    const { tour, brief, home } = await readied(resources, { cwds })
    cwds.next = tourFolder(home, 2)
    brief()
    // The person ends the tour and takes it again at once: the run being kept isn't emptied
    // under it, and the new run is the one readied.
    const kept = tour.keep()
    const next = await tour.prepare()
    await kept
    expect(next.directory).toBe(tourFolder(home, 2))
    expect(await readFile(join(tourFolder(home), "AGENTS.md"), "utf8")).toBe(projectNote)
    expect(() => tour.brief("next")).not.toThrow()
  })

  it("is harmless when asked again, and rings nothing the second time", async ({ resources }) => {
    const { tour, brief, notices, home } = await readied(resources)
    brief()
    await tour.keep()
    const rung = notices.length
    await expect(tour.keep()).resolves.toBeUndefined()
    expect(notices).toHaveLength(rung)
    expect(await readFile(join(tourFolder(home), "AGENTS.md"), "utf8")).toBe(projectNote)
  })

  it("never writes over a folder the person already has: without the marker it does nothing", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const mine = tourFolder(home)
    await mkdir(mine, { recursive: true })
    await writeFile(join(mine, "AGENTS.md"), "mine\n")
    const { tour } = tourIn(home, { projects: [project("mine", mine)] })
    await expect(tour.keep()).resolves.toBeUndefined()
    expect(await readFile(join(mine, "AGENTS.md"), "utf8")).toBe("mine\n")
  })

  it("never fails for a lead that is gone, or one that never started", async ({ resources }) => {
    const first = await readied(resources)
    await expect(first.tour.keep()).resolves.toBeUndefined()
    const gone: string[] = []
    const second = await readied(resources, { gone })
    second.brief()
    gone.push("lead")
    await expect(second.tour.keep()).resolves.toBeUndefined()
  })

  it("keeps, after a restart, each marked folder open as a project, and no other", async ({
    resources,
  }) => {
    const { home } = await readied(resources)
    // A second tour folder, marked but closed, and a third that is open: only open ones are kept.
    const other = tourFolder(home, 2)
    const closed = tourFolder(home, 3)
    for (const folder of [other, closed]) {
      // eslint-disable-next-line no-await-in-loop -- Two small folders.
      await mkdir(folder, { recursive: true })
      // eslint-disable-next-line no-await-in-loop -- As above.
      await writeFile(join(folder, tourMarker), "")
    }
    const restarted = tourIn(home, {
      projects: [project("one", tourFolder(home)), project("two", join(other, "site"))],
    })
    await restarted.tour.keep()
    expect(await readdir(tourFolder(home))).not.toContain(tourMarker)
    expect(await readdir(other)).not.toContain(tourMarker)
    expect(await readdir(closed)).toContain(tourMarker)
    expect(statusOf(tourFolder(home))).toBe("")
    expect(await readFile(join(tourFolder(home), "AGENTS.md"), "utf8")).toBe(projectNote)
  })

  it("does nothing after a restart where no tour folder is open", async ({ resources }) => {
    const { home } = await readied(resources)
    const restarted = tourIn(home)
    await expect(restarted.tour.keep()).resolves.toBeUndefined()
    expect(await readdir(tourFolder(home))).toContain(tourMarker)
  })

  it("makes the folder no longer the tour's, and a later run takes the next one", async ({
    resources,
  }) => {
    const { tour, brief, home } = await readied(resources)
    brief()
    expect(tour.isTours("lead")).toBe(true)
    expect(tour.openPolicy("lead").program).toBeDefined()
    await tour.keep()
    expect(tour.isTours("lead")).toBe(false)
    // Still a place the tour's own agents ran in, by its name.
    expect(tour.inToursPlace(tourFolder(home))).toBe(true)
    expect(tour.inToursPlace(join(tourFolder(home), "src"))).toBe(true)
    expect(tour.inToursPlace(home)).toBe(false)
    expect(tour.openPolicy("lead")).toEqual({})
    const next = await tour.prepare()
    expect(next.directory).toBe(tourFolder(home, 2))
    // The kept project is as the person left it.
    expect(await readdir(tourFolder(home))).toContain("src")
  })
})

describe("nudging the tour's agent", () => {
  it("rings it a fixed line to carry on from its step, in the tour's folder only", async ({
    resources,
  }) => {
    const { tour, notices } = await readied(resources, {
      shown: ["lead", "elsewhere"],
      cwds: { elsewhere: "/h/code" },
    })
    tour.nudge("lead")
    expect(notices).toEqual([["lead", nudgeLine]])
    expect(() => tour.nudge("elsewhere")).toThrow(TourError)
  })
})

describe("the brief's wording", () => {
  it("keeps the nudge from making an agent redo a step", () => {
    expect(nudgeLine).toContain("Don't redo a step.")
  })

  it("has the lead ask the person which game, and leave their questions to them", async ({
    resources,
  }) => {
    const home = await scratchHome(resources)
    const { tour, brief } = tourIn(home)
    await tour.prepare()
    const text = brief()
    expect(text).toContain("Never answer their questions to the")
    expect(text).toContain('subject "Which game shall we build?"')
    expect(text).toContain('shape {"type":"options","options":[...]}')
  })

  it("has the lead ask where the game goes next once every first version is in, where there's a page", () => {
    const mate = { agent: "pi", model: "m" } as const
    const serving = tourBrief({
      lead: "@fox",
      mate,
      serving: { command: "node dev.mjs", url: "http://127.0.0.1:5180/" },
    })
    expect(serving).toContain('subject "Where should it go next?"')
    expect(serving).toMatch(/its\s+part of that direction/)
    const unserved = tourBrief({ lead: "@fox", mate, serving: null })
    expect(unserved).not.toContain("Where should it go next?")
  })
})

describe("what the folder's own instructions say", () => {
  it("holds no role and no step in the files a harness loads by itself", async ({ resources }) => {
    const home = await scratchHome(resources)
    const { tour } = tourIn(home)
    await tour.prepare()
    const folder = tourFolder(home)
    for (const name of ["AGENTS.md", "CLAUDE.md"]) {
      // eslint-disable-next-line no-await-in-loop -- Two small files.
      const text = await readFile(join(folder, name), "utf8")
      expect(text).not.toMatch(/open_agent|lead agent|Steps|describe/)
    }
    const note = await readFile(join(folder, "AGENTS.md"), "utf8")
    expect(note.replaceAll(/\s+/g, " ")).toContain("If you were given a task, do only that task.")
    expect(note).toContain(shellRule("pi"))
    expect(nudgeLine).toContain("tour brief Novadeck sent you")
  })
})

describe("what an agent's open_agent is subject to in the tour", () => {
  it("refuses a teammate and any other agent there, who have no business opening agents", async ({
    resources,
  }) => {
    const { tour, brief } = await readied(resources, {
      shown: ["lead", "mine"],
      leads: { mate: "lead" },
    })
    brief()
    expect(tour.openPolicy("mate").refusal).toMatch(
      /only the lead of Novadeck's tour opens agents/i,
    )
    expect(tour.openPolicy("mine").refusal).toMatch(
      /only the lead of Novadeck's tour opens agents/i,
    )
  })

  it("starts the lead's teammates on Nova, with no flag besides the model", async ({
    resources,
  }) => {
    const { tour, brief, home } = await readied(resources)
    brief()
    const policy = tour.openPolicy("lead")
    expect(policy.refusal).toBeUndefined()
    const at = tourFolder(home)
    expect(policy.program?.("pi", at)).toBe("novadeck-nova")
    expect(policy.flags?.("pi", at)).toEqual([])
    expect(policy.program?.("claude", at)).toBeUndefined()
  })

  it("refuses any other harness in the tour's folder, in plain words", async ({ resources }) => {
    const { tour, brief, home } = await readied(resources)
    brief()
    const policy = tour.openPolicy("lead")
    expect(policy.refuseAgent?.("claude", tourFolder(home))).toBe(
      'The tour runs Nova only: open your teammates with agent "pi".',
    )
    expect(policy.refuseAgent?.("opencode", tourFolder(home))).toBeDefined()
    expect(policy.refuseAgent?.("pi", tourFolder(home))).toBeUndefined()
    expect(policy.refuseAgent?.("claude", "/h/code")).toBeUndefined()
  })

  it("refuses a teammate outside the tour's folder, as in a worktree of the lead's own", async ({
    resources,
  }) => {
    const { tour, brief } = await readied(resources)
    brief()
    expect(tour.openPolicy("lead").refuseAgent?.("pi", "/h/worktrees/plan/tour")).toBe(
      "Open your teammates in the tour's folder, where you started: leave out cwd.",
    )
  })

  it("pins a teammate on the run's model and effort whatever the lead names, in the tour's folder only", async ({
    resources,
  }) => {
    const { tour, brief, home } = await readied(resources)
    brief()
    const policy = tour.openPolicy("lead")
    const at = tourFolder(home)
    expect(policy.pinned?.("pi", at)).toEqual({ model: "nova/gpt-6-luna", effort: "medium" })
    expect(policy.pinned?.("claude", at)).toBeUndefined()
    // One it opens outside the tour's folder keeps the person's own default.
    expect(policy.pinned?.("pi", "/h/code")).toBeUndefined()
  })

  it("starts the person's own pi where the lead opens one outside the tour's folder", async ({
    resources,
  }) => {
    const { tour, brief, home } = await readied(resources)
    brief()
    const policy = tour.openPolicy("lead")
    expect(policy.program?.("pi", "/h/code")).toBeUndefined()
    expect(policy.program?.("pi", join(tourFolder(home), "sub"))).toBe("novadeck-nova")
  })

  it("follows the run's folder, whichever of the tour's names it has", async ({ resources }) => {
    const home = await scratchHome(resources)
    await mkdir(tourFolder(home), { recursive: true })
    await writeFile(join(tourFolder(home), "mine.md"), "mine")
    const second = tourFolder(home, 2)
    const { tour } = tourIn(home, { cwds: { lead: second }, shown: ["lead"] })
    await tour.prepare()
    tour.brief("lead")
    expect(tour.isTours("lead")).toBe(true)
    expect(tour.openPolicy("lead").program).toBeDefined()
  })

  it.skipIf(process.platform === "win32")(
    "starts Nova for an agent that starts in the tour's folder by its real path, where the home is a link",
    async ({ resources }) => {
      const real = await scratchHome(resources)
      const linked = join(await scratchHome(resources), "home")
      await symlink(real, linked)
      const { tour } = tourIn(linked)
      await tour.prepare()
      tour.brief("lead")
      const policy = tour.openPolicy("lead")
      expect(policy.program?.("pi", join(real, ".novadeck", "tour"))).toBe("novadeck-nova")
      expect(tour.isTours("lead")).toBe(true)
    },
  )

  it("leaves a terminal elsewhere alone", async ({ resources }) => {
    const { tour, brief } = await readied(resources, {
      leads: { away: "lead" },
      cwds: { away: "/h/code" },
    })
    brief()
    expect(tour.openPolicy("away")).toEqual({})
  })
})

describe("which terminals are the tour's", () => {
  it("are those in its folder, and none elsewhere", async ({ resources }) => {
    const { tour } = await readied(resources, { cwds: { away: "/h/code" } })
    expect(tour.isTours("lead")).toBe(true)
    expect(tour.isTours("away")).toBe(false)
  })

  it("are none before a folder holds the marker", () => {
    const { tour } = tourIn("/h")
    expect(tour.isTours("lead")).toBe(false)
  })
})
