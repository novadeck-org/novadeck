import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, posix } from "node:path"

import { describe, expect, it } from "./test"

// It reads every package under frontend/ and apps/, by the names it lists: CI sees it by those in
// package.json's novadeck.reads, as the reach fence (scripts/workspace/reach.ts) can't follow the
// names.
// oxlint-disable novadeck/reach

// Every source file belongs to a layer: a folder ("shell/") or a single file
// ("test.ts"). Each layer lists what it may import from src. What the package graph
// holds (which package may import which: the core, the runner adapter, the demo and the
// rest are packages of their own) is not repeated here. The model is `@novadeck/core`, and
// its files are named below as `core/<file>.ts`, so the layers that may reach only some of it
// still say so; inside the core its files import one another by relative path.
// theme/ (the theme file and how its scheme is applied) is open to every layer that
// composes the page; it imports nothing but itself and the core's types, for the scheme
// preference they hold. Backends never read it: what they paint outside CSS, such as the
// terminal emulator, takes the page's theme from the entry, as the port's `ThemeSource`.
// The packages that were folders of src are named as layers of their own (see `modules`):
// toolkit/ is `@novadeck/toolkit`, the controls and the sidebar item, whose own rules are its
// package.json's; items/ is `@novadeck/items`, the companion pane, the undocked window and the
// bar drag; chat/ is `@novadeck/chat`, the chat view, its store and its commands; requests/ is
// `@novadeck/requests`, an agent's request drawn and answered, which the chat and the Inbox
// share, so it is the base's; tour/ is `@novadeck/tour`, the onboarding tour, which only the app
// composes. Test helpers from other packages are testing/
// (`@novadeck/core/testing` and `@novadeck/test-kit`).
const base = ["core/", "interaction/", "toolkit/", "requests/", "theme/", "sounds/"]
// The workspace's frame: terminals/, and the items and the chat that live in its terminals.
const frame = ["terminals/", "items/", "chat/"]
// The features are the leaves that the shell and the app compose. A feature imports the base
// and itself, never another feature: what two of them share belongs to the base. The frame and
// `layouts/` are not features. The chat and the items are packages, denied to a feature by its
// allow-list, and no rule keys on them: a key that matches no file fails the dead-layer check.
const features = [
  "feedback/",
  "inbox/",
  // The page a runner serves a browser, before the app: its gate and sign-in screen.
  "page/",
  "preferences/",
  "projects/",
  "search/",
  "sidebar/",
  "voice/",
]
// The chat's parts a feature draws as the chat does, each named: the Inbox's sheet draws an
// agent's context with your prompt and a run of tool lines, and its card's clock, which need no
// chat store or provider. Nothing else of the chat.
const chatParts: Readonly<Record<string, readonly string[]>> = {
  "inbox/": ["chat/PersonWords.ts", "chat/ToolCalls.ts", "chat/Fact.ts"],
}
const rules: Record<string, readonly string[]> = {
  "theme/": ["theme/", "core/types.ts", "core/sounds.ts"],
  // The notice sounds: their files, and the registry that reads them and the theme.
  "sounds/": ["sounds/", "core/", "theme/"],
  "interaction/": ["interaction/", "core/"],
  ...Object.fromEntries(
    features.map((layer) => [layer, [...base, layer, ...(chatParts[layer] ?? [])]]),
  ),
  "terminals/": [...base, ...frame],
  "layouts/": [...base, "layouts/", ...frame],
  "shell/": [...base, "shell/", "sidebar/", ...frame, "layouts/", "projects/", "inbox/"],
  "app/": ["app/", ...base, ...features, ...frame, "layouts/", "shell/", "tour/"],
  // Commands are plain functions over the stores: no React, no DOM libraries.
  "app/commands/": [
    "app/commands/",
    "app/routing.ts",
    "app/ui-store.ts",
    "app/selectors.ts",
    // The feature flags' names, which commands turn on and off.
    "app/feature-flags.ts",
    "core/",
    // The keymap's types only: commands never touch the DOM contracts in interaction/dom.ts.
    "interaction/keymap.ts",
    "shell/shell-state.ts",
    "terminals/rename-state.ts",
    // Where a terminal moves and what the toast says of it, by its pure functions.
    "terminals/move-state.ts",
    // Which window is the project's, whose file names it.
    "terminals/project-window.ts",
    // Unread finishes, which the Inbox reads.
    "terminals/unread-state.ts",
    // The switcher's arrangement, which commands change by its pure functions.
    "projects/project-arrangement.ts",
    "terminals/recent.ts",
    // The chat's store and commands, which the app composes; its pure helpers are theirs.
    "chat/state.ts",
    "chat/commands.ts",
    // The item store, which commands use by its type, and the actions they
    // implement, which they declare they satisfy.
    "items/store.ts",
    "items/actions.ts",
    "layouts/canvas/types.ts",
    // The dictation contract's types, which keys call.
    "voice/dictation-control.ts",
  ],
  // Each app's entry: it renders the app with the backend it chose, which is the app's own
  // package (the desktop and browser entries take the runner adapter, see `vendors`).
  // One entry never reaches another's, only how they all start.
  "entries/": ["entries/start.tsx", "app/", "core/port.ts", "theme/", "styles.css"],
  // The helper that builds the app's commands for tests: the real stores, navigator and commands.
  "test/": [
    "test/",
    "test.ts",
    "testing/",
    "core/",
    "app/commands/",
    "app/routing.ts",
    "app/ui-store.ts",
    "layouts/canvas/types.ts",
    // The chat store that the helper puts in the command context.
    "chat/state.ts",
  ],
  "test.ts": [],
}
// Packages are denied unless listed here or owned through `vendors`; test code (the test
// layers and every layer's tests) may use any other package too. theme/, interaction/ and
// app/commands/ use none.
const everywherePackages = new Set(["react", "lucide-react"])
const typeOnlyPackages: Record<string, readonly string[]> = {
  "theme/": [],
  "app/commands/": [],
  "interaction/": [],
}
const testLayers = new Set(["test/", "test.ts"])
const vendors: Record<string, readonly string[]> = {
  "@xyflow/react": ["layouts/canvas/"],
  allotment: ["shell/"],
  // A phone's pairing code, drawn as a QR in Preferences > Machines.
  uqr: ["preferences/TunnelQr.tsx"],
  // Terminals' tabs, windows and taskbars, the footer's subscriptions, the rail's toggles and
  // the project switcher's projects and its pins, which reorder as the taskbar's icons do;
  // Grid's tiles, which drag to reorder the tabs; and the Sessions panel's sessions.
  "@dnd-kit": [
    "terminals/",
    "layouts/grid/Grid.tsx",
    "inbox/InboxList.tsx",
    "shell/SubscriptionUsage.tsx",
    "shell/SidebarRail.tsx",
    "projects/PinsBar.tsx",
    "projects/ProjectList.tsx",
    "projects/ProjectRow.tsx",
    "sidebar/SessionsPanel.tsx",
  ],
  "react-router": ["app/", "shell/"],
  "react-dom": ["layouts/transition.ts", "entries/start.tsx", "sidebar/useTreeScroll.ts"],
}

// The packages that hold what used to be folders of src, named as the layers above know them.
const modules: Record<string, string> = {
  "@novadeck/toolkit/": "toolkit/",
  "@novadeck/items/": "items/",
  "@novadeck/chat/": "chat/",
  "@novadeck/requests/": "requests/",
  "@novadeck/tour/": "tour/",
  "@novadeck/core/testing": "testing/core.ts",
  "@novadeck/test-kit/": "testing/test-kit/",
}

const src = join(import.meta.dirname)
const files = (readdirSync(src, { recursive: true }) as string[])
  .map((file) => file.split("\\").join("/"))
  .filter((file) => /\.tsx?$/.test(file))
const source = (file: string): string => readFileSync(join(src, file), "utf8")
const importPattern =
  /(?:^(?:import|export)(\s+type)?\b[^"']*?\bfrom|^import|\bimport\()\s*(["'])([^"']+)\2/gm
const imports = (file: string) =>
  [...source(file).matchAll(importPattern)].map((match) => ({
    specifier: match[3]!,
    typeOnly: Boolean(match[1]),
  }))
const coreSpecifier = "@novadeck/core/"
const isCoreSpecifier = (specifier: string): boolean => specifier.startsWith(coreSpecifier)
// The layer file a specifier of another package names, among the layers above.
const moduleOf = (specifier: string): string | undefined => {
  const bare = specifier.replace(/\?.*$/, "")
  if (isCoreSpecifier(bare) && bare !== "@novadeck/core/testing")
    return `core/${bare.slice(coreSpecifier.length)}.ts`
  const owner = Object.keys(modules).find((name) => bare === name || bare.startsWith(name))
  if (!owner) return undefined
  return owner.endsWith("/") ? `${modules[owner]}${bare.slice(owner.length)}.ts` : modules[owner]
}
const resolveFile = (file: string, specifier: string): string | undefined => {
  // Vite query suffixes such as `?worker` or `?raw` name the same file.
  const bare = specifier.replace(/\?.*$/, "")
  const isFile = (path: string): boolean =>
    existsSync(join(src, path)) && statSync(join(src, path)).isFile()
  const target = posix.normalize(posix.join(posix.dirname(file), bare))
  const candidates = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map(
    (suffix) => `${target}${suffix}`,
  )
  return candidates.find(isFile)
}
// Tests and the helpers beside them (`*.test-support.ts`).
const isTest = (file: string): boolean => /\.test(-support)?\.tsx?$/.test(file)
const rootTest = (file: string): boolean => isTest(file) && !file.includes("/")
// The most specific layer wins.
const layerOf = (file: string): string | undefined =>
  Object.keys(rules).reduce<string | undefined>(
    (found, layer) =>
      file.startsWith(layer) && layer.length > (found?.length ?? 0) ? layer : found,
    undefined,
  )
const allowedFor = (file: string, layer: string): readonly string[] => [
  ...rules[layer]!,
  ...(isTest(file) ? ["test/", "test.ts", "testing/"] : []),
]
const packageName = (specifier: string): string =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/")
const vendorOf = (specifier: string): string | undefined =>
  Object.keys(vendors)
    .filter((name) => specifier === name || specifier.startsWith(`${name}/`))
    .reduce<string | undefined>(
      (found, name) => (name.length > (found?.length ?? 0) ? name : found),
      undefined,
    )

const importViolation = (file: string, layer: string | undefined) => {
  const allowed = layer ? allowedFor(file, layer) : []
  return ({ specifier, typeOnly }: { specifier: string; typeOnly: boolean }): string[] => {
    const named = moduleOf(specifier)
    if (!specifier.startsWith(".") && named === undefined) {
      if (isTest(file) || (layer && testLayers.has(layer))) return []
      const limited = layer ? typeOnlyPackages[layer] : undefined
      const ok = limited
        ? limited.includes(packageName(specifier)) && typeOnly
        : everywherePackages.has(packageName(specifier)) || Boolean(vendorOf(specifier))
      return ok ? [] : [`${file} -> ${specifier}`]
    }
    const target = named ?? resolveFile(file, specifier)
    if (!target) return [`${file} -> ${specifier} (unresolved)`]
    // Root-level tests exercise the root modules beside them.
    if (!layer)
      return target.includes("/") &&
        !["test/", "testing/", "core/"].some((open) => target.startsWith(open))
        ? [`${file} -> ${target}`]
        : []
    const ok = allowed.some((entry) => target === entry || target.startsWith(entry))
    return ok ? [] : [`${file} -> ${target}`]
  }
}

describe("UI architecture", () => {
  it("reads the source of every folder", () => {
    expect(files).toEqual(
      expect.arrayContaining([
        "app/App.tsx",
        "entries/start.tsx",
        "theme/apply.ts",
        "terminals/TerminalTabs.tsx",
      ]),
    )
  })

  it("places every source file in a layer", () => {
    expect(files.filter((file) => !layerOf(file) && !rootTest(file))).toEqual([])
  })

  it("keeps each layer to the layers it may import", () => {
    const found = files.flatMap((file) =>
      imports(file).flatMap(importViolation(file, layerOf(file))),
    )
    expect(found).toEqual([])
  })

  it("keeps vendor libraries inside their layers", () => {
    const found = files.flatMap((file) =>
      imports(file).flatMap(({ specifier }) => {
        const vendor = vendorOf(specifier)
        return !vendor || vendors[vendor]!.some((owner) => file.startsWith(owner))
          ? []
          : [`${file} -> ${specifier}`]
      }),
    )
    expect(found).toEqual([])
  })

  it("has no rule that matches nothing", () => {
    const deadLayers = Object.keys(rules).filter(
      (layer) => !files.some((file) => file.startsWith(layer)),
    )
    const deadVendors = Object.entries(vendors).flatMap(([vendor, owners]) =>
      owners
        .filter(
          (owner) =>
            !files.some(
              (file) =>
                file.startsWith(owner) &&
                imports(file).some(({ specifier }) => vendorOf(specifier) === vendor),
            ),
        )
        .map((owner) => `${vendor} in ${owner}`),
    )
    expect([...deadLayers, ...deadVendors]).toEqual([])
  })

  it("keeps each feature to the base and itself", () => {
    // No feature imports another: what two share is the base's. The chat and the items
    // package are packages, which no feature's allow-list names, but for the chat's parts it
    // names one by one.
    for (const feature of features)
      expect(rules[feature], feature).toEqual([...base, feature, ...(chatParts[feature] ?? [])])
    expect(
      Object.values(chatParts)
        .flat()
        .every((part) => part.startsWith("chat/")),
    ).toBe(true)
    // No nested key gives a feature's file more than the feature has.
    expect(
      Object.keys(rules).filter(
        (layer) =>
          !features.includes(layer) && features.some((feature) => layer.startsWith(feature)),
      ),
    ).toEqual([])
    expect(
      Object.keys(rules).filter((layer) => layer.startsWith("chat/") || layer.startsWith("items/")),
    ).toEqual([])
  })

  it("keeps imports statically resolvable", () => {
    expect(files.filter((file) => /\bimport\(\s*[^"'\s]/.test(source(file)))).toEqual([])
  })

  it("lets the entries export nothing but how they start", () => {
    const exported = files.flatMap((file) =>
      !file.startsWith("entries/")
        ? []
        : [
            ...[
              ...source(file).matchAll(/^export\s+(?:const|let|function|class|type)\s+(\w+)/gm),
            ].map((match) => `${file} ${match[1]}`),
            ...(/^export\s*(?:\*|\{|default)/m.test(source(file)) ? [`${file} *`] : []),
          ],
    )
    expect(exported).toEqual(["entries/start.tsx start"])
    expect(files).toEqual(expect.arrayContaining(["entries/start.tsx"]))
  })

  it("names hook contracts instead of inferring them from the hook", () => {
    expect(files.filter((file) => /ReturnType<typeof use[A-Z]/.test(source(file)))).toEqual([])
  })
})

// What the UI package exports: the few modules the apps start from, and for the specs those
// they drive the whole UI through. Anything else is internal, and only the specs may reach a
// module that isn't public.
describe("the UI's exports", () => {
  const publicSubpaths = [
    "./app/App",
    // The desktop's floating window renders the Stop control without starting the workspace.
    "./app/ComputerUseWidget",
    // The page's theme with the hue Messages draws handles in, which the runner backend's terminals read.
    "./app/page-theme",
    "./styles.css",
    "./theme/source",
    "./entries/start",
    // The desktop app reads the Machines switch from it before the UI boots, to follow machines.
    "./preferences/preferences-storage",
    // The browser entry and the previews put the app behind the page's sign-in (step 3b).
    "./page/PageGate",
    // The desktop app finds the UI's folder through its manifest.
    "./package.json",
  ]
  const root = join(src, "..", "..", "..")
  const packagesOf = (folder: string): string[] =>
    readdirSync(join(root, folder)).map((name) => `${folder}/${name}`)
  const sourcesOf = (dir: string): { file: string; text: string }[] =>
    !existsSync(join(root, dir, "src"))
      ? []
      : (readdirSync(join(root, dir, "src"), { recursive: true }) as string[])
          .map((file) => file.split("\\").join("/"))
          .filter((file) => /\.(?:tsx?|css)$/.test(file))
          .map((file) => ({
            file: `${dir}/src/${file}`,
            text: readFileSync(join(root, dir, "src", file), "utf8"),
          }))
  const reach = [...packagesOf("frontend"), ...packagesOf("apps")]
    .filter((dir) => dir !== "frontend/ui")
    .flatMap((dir) =>
      sourcesOf(dir).flatMap(({ file, text }) =>
        [...text.matchAll(/(["'])@novadeck\/ui(\/[^"'?]+)(?:\?[^"']*)?\1/g)].map((match) => ({
          dir,
          file,
          subpath: `.${match[2]!}`,
        })),
      ),
    )
  const manifest = JSON.parse(readFileSync(join(src, "..", "package.json"), "utf8")) as {
    exports: Record<string, string>
  }

  it("reads the other packages' sources, the specs' among them", () => {
    expect(reach.some(({ dir }) => dir === "frontend/specs")).toBe(true)
    expect(reach.some(({ dir }) => dir === "apps/try")).toBe(true)
  })

  it("lets only the specs import what isn't public", () => {
    expect(
      reach
        .filter(({ dir, subpath }) => dir !== "frontend/specs" && !publicSubpaths.includes(subpath))
        .map(({ file, subpath }) => `${file} -> ${subpath}`),
    ).toEqual([])
  })

  it("exports what is imported, and nothing else", () => {
    const used = new Set([...publicSubpaths, ...reach.map(({ subpath }) => subpath)])
    expect(Object.keys(manifest.exports).toSorted()).toEqual([...used].toSorted())
  })
})
