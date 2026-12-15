import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, posix } from "node:path"

import { describe, expect, it } from "vitest"

import { fromPath, installed } from "../libraries/graph.ts"

// The boundaries the package graph holds now that each part is a package of its own (step 5):
// what an app or a frontend package may depend on, which the import rules used to say. pnpm
// resolves only what a package declares (the root's own dependencies aside, which resolve from
// anywhere and which the import fence refuses by name in libraries and browser code alone), so
// these edges are the whole of what it can reach;
// scripts/libraries/graph.test.ts holds the libraries' side (no app package, only their order).

type Manifest = {
  readonly name: string
  readonly dependencies?: Readonly<Record<string, string>>
  readonly devDependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
  readonly optionalDependencies?: Readonly<Record<string, string>>
}

const root = join(import.meta.dirname, "..", "..")
const trees = [
  "apps",
  "frontend",
  "backend",
  "contract",
  "tools",
  "libraries",
  "harnesses",
  "engines",
]

/** Every workspace package in the trees above, by its folder. */
const packages = new Map<string, Manifest>(
  trees
    .filter((tree) => existsSync(join(root, tree)))
    .flatMap((tree) =>
      readdirSync(join(root, tree))
        .map((name) => `${tree}/${name}`)
        .filter((folder) => existsSync(join(root, folder, "package.json")))
        .map((folder): [string, Manifest] => [
          folder,
          JSON.parse(readFileSync(join(root, folder, "package.json"), "utf8")) as Manifest,
        ]),
    ),
)
const byName = new Map([...packages].map(([folder, manifest]) => [manifest.name, folder]))

const manifest = (folder: string): Manifest => {
  const found = packages.get(folder)
  if (!found) throw new Error(`No package at ${folder}`)
  return found
}

const kinds = {
  shipped: ["dependencies", "peerDependencies", "optionalDependencies"],
  any: ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"],
} as const

/** The workspace packages a package names, by folder, an alias by what it installs. */
const named = (folder: string, kind: keyof typeof kinds): readonly string[] => {
  const each = manifest(folder)
  return kinds[kind]
    .flatMap((list) => Object.entries(each[list] ?? {}))
    .flatMap(([key, spec]) => {
      const found = byName.get(installed(key, spec))
      return found ? [found] : []
    })
}

/**
 * Every workspace package a package's code can reach: what it names in any kind of
 * dependency, as a bundle or a test takes them all, then through what each of those ships.
 */
const reaches = (folder: string): ReadonlySet<string> => {
  const seen = new Set<string>()
  const visit = (next: string): void => {
    if (seen.has(next)) return
    seen.add(next)
    for (const further of named(next, "shipped")) visit(further)
  }
  for (const first of named(folder, "any")) visit(first)
  return seen
}

// What step 3 called a backend: the adapters the UI is kept from, and the backend itself.
const backends = new Set([
  "frontend/runner-adapter",
  "frontend/demo",
  "frontend/demo-debug",
  "contract/runner-client",
  "backend/runner",
  "backend/computer-use",
  "backend/relay",
  "backend/tour",
])

describe("the package graph", () => {
  it("finds the packages it holds to", () => {
    for (const folder of [
      "apps/desktop",
      "apps/mobile",
      "apps/try",
      "frontend/ui",
      "frontend/toolkit",
      "frontend/items",
      "frontend/chat",
      "frontend/requests",
      "frontend/tour",
      "frontend/demo",
      "frontend/demo-debug",
      "frontend/runner-adapter",
      "contract/runner-client",
      "backend/tour",
      "harnesses/core",
    ])
      expect(packages.has(folder), folder).toBe(true)
  })

  it("keeps the tour's runner side off the runner, which builds it with what it needs (its host)", () => {
    expect(reaches("backend/tour").has("backend/runner")).toBe(false)
  })

  it("names no workspace package by a path, which pnpm installs whatever its name", () => {
    expect(
      [...packages].flatMap(([folder, each]) =>
        kinds.any.flatMap((list) =>
          Object.entries(each[list] ?? {})
            .filter(([, spec]) => fromPath(spec))
            .map(([key]) => `${folder} ${list} ${key}`),
        ),
      ),
    ).toEqual([])
  })

  it("keeps the desktop app off the demo and its debug panel", () => {
    expect(
      ["frontend/demo", "frontend/demo-debug"].filter((folder) =>
        reaches("apps/desktop").has(folder),
      ),
    ).toEqual([])
  })

  it("keeps the mobile app off every workspace package, the build's and the tests' too", () => {
    // The shell lists computers and holds no key: it runs none of Novadeck's UI, speaks no
    // protocol of the runner's, and builds with nothing of the workspace's. Its native code is
    // outside this graph; apps/mobile's own tests hold that side.
    expect([...reaches("apps/mobile")].map((folder) => `apps/mobile -> ${folder}`)).toEqual([])
  })

  it("keeps the tunnel's client out of the mobile app, by its name and by where it comes from", () => {
    // The client is a release tarball, not a workspace package, so no edge above can see it.
    // A computer's own page speaks the tunnel; the shell never does.
    const each = manifest("apps/mobile")
    expect(
      kinds.any
        .flatMap((list) => Object.entries(each[list] ?? {}))
        .filter(([key, spec]) =>
          [key, spec, installed(key, spec)].some((text) => /link-client|novadeck-link/.test(text)),
        )
        .map(([key]) => key),
    ).toEqual([])
  })

  it("gives the desktop app the runner adapter as its only adapter", () => {
    const adapters = named("apps/desktop", "any").filter((folder) =>
      ["frontend/runner-adapter", "frontend/demo", "frontend/demo-debug"].includes(folder),
    )
    expect(adapters).toEqual(["frontend/runner-adapter"])
  })

  it("lets the try app reach none of the runner's adapter, its client or the debug panel", () => {
    const reached = reaches("apps/try")
    expect(
      ["frontend/runner-adapter", "contract/runner-client", "frontend/demo-debug"].filter(
        (folder) => reached.has(folder),
      ),
    ).toEqual([])
  })

  it("keeps the UI and what it reaches off every backend", () => {
    const reached = reaches("frontend/ui")
    expect([...backends].filter((folder) => reached.has(folder))).toEqual([])
  })

  it("keeps the adapters and the terminal views, and what they reach, off the app's chrome", () => {
    expect(
      ["frontend/runner-adapter", "frontend/demo", "frontend/demo-debug", "frontend/terminal-views"]
        .filter((folder) => reaches(folder).has("frontend/ui"))
        .map((folder) => `${folder} -> frontend/ui`),
    ).toEqual([])
  })

  it("keeps the toolkit off every other frontend package, its tests' render helpers aside", () => {
    // The toolkit is what every feature draws with, so nothing of the app may sit under it.
    // The test kit is the one exception, as a dev dependency of its tests: what it ships (the
    // model, for its fixtures) is the tests' reach, not the toolkit's.
    const own = named("frontend/toolkit", "any").filter((folder) => folder !== "frontend/test-kit")
    const shipped = new Set<string>()
    const visit = (next: string): void => {
      if (shipped.has(next)) return
      shipped.add(next)
      for (const further of named(next, "shipped")) visit(further)
    }
    for (const folder of own) visit(folder)
    expect(
      [...shipped]
        .filter((folder) => folder.startsWith("frontend/"))
        .map((f) => `frontend/toolkit -> ${f}`),
    ).toEqual([])
    expect(named("frontend/toolkit", "shipped").filter((f) => f.startsWith("frontend/"))).toEqual(
      [],
    )
  })

  it("keeps the items package off the app's chrome and every backend", () => {
    // The items package is a part the UI composes: it reaches the core, the toolkit and the
    // viewers, and nothing that composes it, nor the chat beside it, nor a backend.
    const reached = reaches("frontend/items")
    expect(
      ["frontend/ui", "frontend/chat", ...backends]
        .filter((folder) => reached.has(folder))
        .map((f) => `frontend/items -> ${f}`),
    ).toEqual([])
  })

  it("keeps the chat off the app's chrome, the items package, every backend and every harness", () => {
    // The chat view is a part the UI composes: it reaches the core, the toolkit and
    // the terminal library (for its paste helpers), and nothing
    // that composes it, nor the items package beside it, nor a backend, nor a harness (the contract
    // test is the one that renders it over them).
    const reached = reaches("frontend/chat")
    const harnesses = [...packages.keys()].filter((folder) => folder.startsWith("harnesses/"))
    expect(harnesses.length).toBeGreaterThan(0)
    expect(
      ["frontend/ui", "frontend/items", ...backends, ...harnesses]
        .filter((folder) => reached.has(folder))
        .map((f) => `frontend/chat -> ${f}`),
    ).toEqual([])
  })

  it("keeps the requests package off the chat, the app's chrome, the items package, every backend and every harness", () => {
    // An agent's request, drawn and answered, is a part the chat and the UI compose: it reaches
    // the core (and the toolkit, where it needs it), and nothing that composes it, nor the items
    // package, nor a backend, nor a harness.
    const reached = reaches("frontend/requests")
    const harnesses = [...packages.keys()].filter((folder) => folder.startsWith("harnesses/"))
    expect(harnesses.length).toBeGreaterThan(0)
    expect(
      ["frontend/ui", "frontend/chat", "frontend/items", ...backends, ...harnesses]
        .filter((folder) => reached.has(folder))
        .map((f) => `frontend/requests -> ${f}`),
    ).toEqual([])
    // Of the frontend, what it ships with names the core and the toolkit alone.
    expect(
      named("frontend/requests", "shipped").filter(
        (folder) =>
          folder.startsWith("frontend/") &&
          folder !== "frontend/core" &&
          folder !== "frontend/toolkit",
      ),
    ).toEqual([])
  })

  it("keeps the tour off the UI, the chat, the items package, every backend and every harness", () => {
    // The tour is handed what it needs of the app (its host) at its provider: it reaches the
    // core and the toolkit, and nothing that composes it.
    const reached = reaches("frontend/tour")
    const harnesses = [...packages.keys()].filter((folder) => folder.startsWith("harnesses/"))
    expect(harnesses.length).toBeGreaterThan(0)
    expect(
      ["frontend/ui", "frontend/chat", "frontend/items", ...backends, ...harnesses]
        .filter((folder) => reached.has(folder))
        .map((f) => `frontend/tour -> ${f}`),
    ).toEqual([])
    expect(
      named("frontend/tour", "shipped").filter(
        (folder) =>
          folder.startsWith("frontend/") &&
          folder !== "frontend/core" &&
          folder !== "frontend/toolkit",
      ),
    ).toEqual([])
  })

  it("keeps shipped code of the toolkit, the items package, the chat and the requests package off the test kit, which only their tests may import", () => {
    // How many shipped files each holds at the least, so a folder read wrong fails.
    for (const [folder, least] of [
      ["frontend/toolkit", 10],
      ["frontend/items", 10],
      ["frontend/chat", 10],
      ["frontend/requests", 5],
    ] as const) {
      const src = join(root, folder, "src")
      const shipped = (readdirSync(src, { recursive: true }) as string[])
        .map((file) => file.split("\\").join("/"))
        .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      expect(shipped.length, folder).toBeGreaterThan(least)
      expect(
        shipped.filter((file) =>
          readFileSync(join(src, file), "utf8").includes("@novadeck/test-kit"),
        ),
        folder,
      ).toEqual([])
    }
  })

  it("keeps every frontend package's relative imports inside its own folder", () => {
    // A relative path into a sibling package (a path into the UI, say) would reach it without a
    // dependency, which the manifests above can't see. Only a package name may cross.
    const specifier = /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.\.?\/[^"']*)\1/g
    const leaving: string[] = []
    const folders = [...packages.keys()].filter((folder) => folder.startsWith("frontend/"))
    for (const folder of folders) {
      const base = join(root, folder)
      const files = (
        existsSync(join(base, "src"))
          ? (readdirSync(join(base, "src"), { recursive: true }) as string[])
          : []
      )
        .map((file) => `src/${file.split("\\").join("/")}`)
        .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
      for (const file of files) {
        const text = readFileSync(join(base, file), "utf8")
        for (const [, , target] of text.matchAll(specifier)) {
          const resolved = posix.normalize(posix.join(posix.dirname(file), target!))
          if (resolved === ".." || resolved.startsWith("../"))
            leaving.push(`${folder}/${file} -> ${target}`)
        }
      }
    }
    expect(folders.length).toBeGreaterThan(5)
    expect(leaving).toEqual([])
  })

  it("keeps CodeMirror in the items package's editors, where it loads lazily", () => {
    // A Markdown document's editor and the plan's, around it, load through `lazy()`, and
    // the plans' merge through `import()`; a static import of CodeMirror, of the markdown
    // viewer, of the merge or of either editor anywhere else would pull CodeMirror into the
    // first chunk.
    const src = join(root, "frontend", "items", "src")
    const editors = ["document/editor/", "kinds/plan/plan-editor/"]
    const files = (readdirSync(src, { recursive: true }) as string[])
      .map((file) => file.split("\\").join("/"))
      .filter((file) => /\.tsx?$/.test(file) && !editors.some((folder) => file.startsWith(folder)))
    expect(files.length).toBeGreaterThan(10)
    // Each static import or re-export, but those of types alone, by what it names.
    const imports = /^(?:import|export)\s+(?!type\s)(?:[^"']*?\s+from\s+)?["']([^"']+)["']/gm
    const eager = (file: string, target: string): boolean =>
      target.startsWith("@codemirror/") ||
      target === "@novadeck/viewers/markdown" ||
      target === "@novadeck/viewers/sync" ||
      (target.startsWith(".") &&
        editors.some((folder) =>
          posix.normalize(posix.join(posix.dirname(file), target)).startsWith(folder),
        ))
    expect(
      files.flatMap((file) =>
        [...readFileSync(join(src, file), "utf8").matchAll(imports)]
          .filter(([, target]) => eager(file, target!))
          .map(([, target]) => `${file} -> ${target}`),
      ),
    ).toEqual([])
  })

  it("keeps the data tree, and YAML with it, where it loads lazily", () => {
    // A data file's preview loads its viewer through `lazy()`; a static import of the tree,
    // of its parsers or of that viewer anywhere else would pull them into the first chunk.
    const src = join(root, "frontend", "items", "src")
    const viewer = "kinds/file/DataViewer"
    const files = (readdirSync(src, { recursive: true }) as string[])
      .map((file) => file.split("\\").join("/"))
      .filter((file) => /\.tsx?$/.test(file) && !file.startsWith(viewer))
    const imports = /^(?:import|export)\s+(?!type\s)(?:[^"']*?\s+from\s+)?["']([^"']+)["']/gm
    const eager = (file: string, target: string): boolean =>
      target === "yaml" ||
      target === "@novadeck/viewers/tree" ||
      (target.startsWith(".") &&
        posix.normalize(posix.join(posix.dirname(file), target)) === viewer)
    expect(
      files.flatMap((file) =>
        [...readFileSync(join(src, file), "utf8").matchAll(imports)]
          .filter(([, target]) => eager(file, target!))
          .map(([, target]) => `${file} -> ${target}`),
      ),
    ).toEqual([])
  })

  it("keeps each harness, and what it reaches, off the runner and the other adapters", () => {
    const harnesses = [...packages.keys()].filter((folder) => folder.startsWith("harnesses/"))
    // Nova is agent pi: harnesses/nova adds its pin, launcher and model to pi's adapter, which
    // never reaches back.
    const builtOn = (folder: string, dependency: string) =>
      folder === "harnesses/nova" && dependency === "harnesses/pi"
    const offending = harnesses.flatMap((folder) =>
      [...reaches(folder)]
        .filter(
          (dependency) =>
            dependency.startsWith("backend/") ||
            (dependency.startsWith("harnesses/") &&
              dependency !== "harnesses/core" &&
              !builtOn(folder, dependency)),
        )
        .map((dependency) => `${folder} -> ${dependency}`),
    )
    expect(offending).toEqual([])
  })
})
