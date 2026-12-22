import {
  createTelemetryStore,
  setUsage,
  type TelemetryStore,
} from "@novadeck/core/agents/telemetry"
import { itemFixture } from "@novadeck/core/testing"
import type { AgentUsage } from "@novadeck/core/types"
import { testPhases } from "@novadeck/test-kit/phases"
import { render } from "@novadeck/test-kit/render"
import { WorkspaceApp } from "@novadeck/ui/app/App"
import { useWorkspaceServices, type WorkspaceServices } from "@novadeck/ui/app/controller/context"
import { WorkspaceProvider } from "@novadeck/ui/app/WorkspaceProvider"
import {
  act,
  createElement,
  StrictMode,
  useEffect,
  type ComponentProps,
  type ComponentType,
} from "react"
import { HashRouter } from "react-router"
import { afterEach, beforeAll, vi } from "vitest"

import { createSpecBackend } from "../support/backend"
import { context, describe, expect, it } from "../test"

// jsdom has no layout: a desktop-wide window (as `min-width` or a `width >` range asks) without
// motion preferences, and no resizes.
vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: /min-width|width >/.test(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  })
  // Nor a canvas: the terminals' emulator measures with the DOM.
  HTMLCanvasElement.prototype.getContext = () => null
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

// Renders counted per component, and per terminal for tabs and frames. Each mock wraps
// a props-only component, which renders exactly when the section above it does.
const { renders, counted } = vi.hoisted(() => {
  const counts = new Map<string, number>()
  const wrap = async <P extends object>(
    name: string,
    Component: ComponentType<P>,
    id?: (props: P) => string,
  ) => {
    const { createElement: element } = await import("react")
    return (props: P) => {
      const key = id ? `${name} ${id(props)}` : name
      counts.set(key, (counts.get(key) ?? 0) + 1)
      return element(Component, props)
    }
  }
  return { renders: counts, counted: wrap }
})

vi.mock("@novadeck/ui/shell/WorkspaceHeader", async (original) => {
  const actual = await original<typeof import("@novadeck/ui/shell/WorkspaceHeader")>()
  return { ...actual, WorkspaceHeader: await counted("header", actual.WorkspaceHeader) }
})
vi.mock("@novadeck/ui/shell/WorkspaceSidebar", async (original) => {
  const actual = await original<typeof import("@novadeck/ui/shell/WorkspaceSidebar")>()
  return { ...actual, WorkspaceSidebar: await counted("sidebar", actual.WorkspaceSidebar) }
})
vi.mock("@novadeck/ui/shell/WorkspacePanels", async (original) => {
  const actual = await original<typeof import("@novadeck/ui/shell/WorkspacePanels")>()
  return { ...actual, WorkspacePanels: await counted("app", actual.WorkspacePanels) }
})
vi.mock("@novadeck/ui/layouts/canvas/Canvas", async (original) => {
  const actual = await original<typeof import("@novadeck/ui/layouts/canvas/Canvas")>()
  return { ...actual, Canvas: await counted("stage", actual.Canvas) }
})
vi.mock("@novadeck/ui/terminals/TerminalTab", async (original) => {
  const actual = await original<typeof import("@novadeck/ui/terminals/TerminalTab")>()
  return {
    ...actual,
    TerminalTab: await counted("tab", actual.TerminalTab, (props) => props.terminal.id),
  }
})
vi.mock("@novadeck/ui/terminals/WindowShell", async (original) => {
  const actual = await original<typeof import("@novadeck/ui/terminals/WindowShell")>()
  return {
    ...actual,
    WindowShell: await counted("frame", actual.WindowShell, (props) => props.terminal.id),
  }
})
vi.mock("@novadeck/ui/terminals/WindowStats", async (original) => {
  const actual = await original<typeof import("@novadeck/ui/terminals/WindowStats")>()
  return {
    ...actual,
    WindowStats: await counted("stats", actual.WindowStats, (props) => props.stats.model ?? ""),
  }
})
// A props-less child the overlays draw unconditionally: counted, it renders whenever they do.
vi.mock("@novadeck/ui/app/NameOffer", async (original) => {
  const actual = await original<typeof import("@novadeck/ui/app/NameOffer")>()
  return { ...actual, NameOffer: await counted("overlays host", actual.NameOffer) }
})
vi.mock("@novadeck/ui/search/TerminalSearch", async (original) => {
  const actual = await original<typeof import("@novadeck/ui/search/TerminalSearch")>()
  return { ...actual, TerminalSearch: await counted("overlays", actual.TerminalSearch) }
})

// The demo's first two terminals of the storefront.
const first = "storefront-initial-01"
const second = "storefront-initial-02"

// Rendering the whole page in jsdom is slow on small CI runners, Windows in particular.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

// The mocks above wait on the real module, and a second import from the same module that
// arrives meanwhile is answered with the real one, unmocked. Slowly loading runners hit that
// when the page imports Canvas on demand twice at once, and Canvas then goes uncounted. Load
// them once here, alone, so every later import gets the mock. Grid, which the page
// preloads while it idles, loads here too, so a slow runner isn't still loading it once the
// file's environment has been torn down.
beforeAll(async () => {
  await import("@novadeck/ui/layouts/canvas/Canvas")
  await import("@novadeck/ui/layouts/grid/Grid")
  await import("@novadeck/ui/search/TerminalSearch")
})

const mounted = new Set<{ unmount: () => void }>()
afterEach(() => {
  // Unmount even when a test fails, so no page outlives its test.
  mounted.forEach((page) => page.unmount())
  mounted.clear()
})

// Hands the test the services the provider created.
const Grab = ({ found }: { readonly found: (services: WorkspaceServices) => void }): null => {
  const services = useWorkspaceServices()
  useEffect(() => found(services), [found, services])
  return null
}

// The whole workspace page over the default backend, or the one given, with its services
// in reach.
const open = async (
  createBackend = createSpecBackend,
  phase = testPhases("workspace render scope", () => Object.fromEntries(renders)),
  view: "canvas" | "grid" | "focus" = "canvas",
) => {
  window.location.hash = `#/projects/storefront/sessions/initial/${view}?terminal=${first}`
  let found!: (services: WorkspaceServices) => void
  const handedOver = new Promise<WorkspaceServices>((resolve) => {
    found = resolve
  })
  // StrictMode, as an entry renders it (entries/start.tsx): each render counts twice.
  phase("before synchronous render")
  const page = render(
    createElement(
      StrictMode,
      null,
      createElement(
        HashRouter,
        null,
        createElement(
          WorkspaceProvider,
          // The children follow as arguments.
          { createBackend } as ComponentProps<typeof WorkspaceProvider>,
          createElement(Grab, { found }),
          createElement(WorkspaceApp),
        ),
      ),
    ),
  )
  phase("after synchronous render")
  mounted.add(page)
  // Canvas and search load on demand; wait until they have and the provider handed over.
  const services = await act(async () => {
    phase("before Canvas import")
    await import("@novadeck/ui/layouts/canvas/Canvas")
    phase("after Canvas import")
    await import("@novadeck/ui/search/TerminalSearch")
    phase("after Search import")
    const handed = await handedOver
    phase("provider handed over")
    return handed
  })
  phase("after async act")
  return { page, services }
}

// The first render of the page loads the rest of its code on demand, and a Windows runner
// spent 34 s on it (8 s rendering, then 23 s with little CPU in the act that waits for the
// code to arrive), past the first test's 30 s. One render here, in a hook with a budget of
// its own, leaves the tests only the work they mean to time.
beforeAll(async () => {
  const page = await open(createSpecBackend, () => {})
  page.page.unmount()
  mounted.delete(page.page)
  renders.clear()
  // The cold cost is paid once, here, so this hook may take what three tests' budgets would.
}, 90_000)

// What rendered while `change` ran, by component.
const rendersDuring = (change: () => void): Record<string, number> => {
  renders.clear()
  act(change)
  return Object.fromEntries(renders)
}

const firstTarget = (services: WorkspaceServices) => {
  const { activeProjectId, projects } = services.workspace.getSnapshot()
  const project = projects.find((each) => each.id === activeProjectId)!
  return { projectId: project.id, workspaceSessionId: project.activeSessionId }
}

describe("workspace render scope", () => {
  context("when the page first renders", () => {
    it("renders every section", async () => {
      renders.clear()
      await open()
      expect([...renders.keys()]).toEqual(
        expect.arrayContaining([
          "app",
          "header",
          "sidebar",
          "stage",
          "overlays",
          `tab ${second}`,
          `frame ${second}`,
        ]),
      )
    })
  })

  context("when a rename keystroke changes the draft", () => {
    it("re-renders only the tab and the frame of the terminal being renamed", async () => {
      const { services } = await open()
      const terminal = services.workspace
        .getSnapshot()
        .projects.flatMap((project) => project.history)
        .flatMap((session) => session.state.roster.terminals)
        .find((each) => each.id === second)!
      act(() => services.commands.startRename(terminal, "sidebar"))
      const seen = rendersDuring(() => services.commands.changeRenameDraft(second, "Server"))
      expect(seen).toEqual({ [`tab ${second}`]: 2, [`frame ${second}`]: 2 })
    })
  })

  context("when something on one terminal's bar is shown again", () => {
    it("re-renders only that terminal's frame and its tab, which shows its bar", async () => {
      const { services } = await open()
      const target = firstTarget(services)
      const mine = itemFixture("mine", first)
      const theirs = itemFixture("theirs", second)
      act(() =>
        services.workspace.transact([
          { type: "item/upsert", target, item: mine },
          { type: "item/upsert", target, item: theirs },
          { type: "bar/open", target, terminalId: first, key: mine.id },
          { type: "bar/close", target, terminalId: first },
        ]),
      )
      const seen = rendersDuring(() =>
        services.workspace.dispatch({
          type: "item/upsert",
          target,
          item: { ...mine, version: 2 },
        }),
      )
      expect(seen).toEqual({ [`frame ${first}`]: 2, [`tab ${first}`]: 2 })
    })
  })

  context("when one terminal's agent starts working", () => {
    // Canvas places its windows again on any terminal's news, which once built every window
    // afresh, and every terminal's menu read the sessions' marks, which change as agents work:
    // with many agents, each status change cost every tab and window.
    it("draws no other terminal's tab or window again", async () => {
      const { services } = await open()
      const target = firstTarget(services)
      const seen = rendersDuring(() =>
        services.workspace.dispatch({
          type: "terminal/status",
          target,
          terminalId: first,
          status: { state: "running", agent: { working: true } },
        }),
      )
      expect(seen[`frame ${first}`]).toBeGreaterThan(0)
      const others = Object.keys(seen).filter(
        (key) => (key.startsWith("frame ") || key.startsWith("tab ")) && !key.endsWith(first),
      )
      expect(others).toEqual([])
    })

    // The sidebar keeps every panel mounted and the overlays every dialog, closed or not: both
    // once drew again whole for each agent's news, the tabs read from the tiles and the closed
    // search handed every tile.
    it.each(["canvas", "grid", "focus"] as const)(
      "wakes neither the sidebar and its panels nor the overlays in %s",
      async (view) => {
        const { services } = await open(createSpecBackend, undefined, view)
        const target = firstTarget(services)
        const seen = rendersDuring(() =>
          services.workspace.dispatch({
            type: "terminal/status",
            target,
            terminalId: first,
            status: { state: "running", agent: { working: true } },
          }),
        )
        expect(seen[`tab ${first}`]).toBeGreaterThan(0)
        expect(Object.keys(seen)).not.toEqual(
          expect.arrayContaining([expect.stringMatching(/^(sidebar|overlays)/)]),
        )
      },
    )
  })

  context("when one terminal's agent ends its turn", () => {
    // The Files panel reads its folders again as a turn ends, and only it hears of it.
    it("wakes neither the sidebar and its other panels nor the overlays", async () => {
      const { services } = await open()
      const target = firstTarget(services)
      act(() =>
        services.workspace.dispatch({
          type: "terminal/status",
          target,
          terminalId: first,
          status: { state: "running", agent: { working: true } },
        }),
      )
      const seen = rendersDuring(() =>
        services.workspace.dispatch({
          type: "terminal/status",
          target,
          terminalId: first,
          status: {
            state: "running",
            agent: { working: false, lastTurn: { outcome: "completed", at: Date.now() } },
          },
        }),
      )
      expect(seen[`tab ${first}`]).toBeGreaterThan(0)
      expect(Object.keys(seen)).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/^(sidebar|overlays)/)]),
      )
    })
  })

  context("when an agent's status line reports how full its context is", () => {
    // Each terminal's agent runs on its own model, which names its stats.
    const usage = (model: string, occupied: number): AgentUsage => ({
      context: { occupied, capacity: 200_000 },
      limits: [],
      model,
      effort: null,
    })
    // The telemetry, telling which of its readers each report wakes: a terminal's by its
    // id, and the whole of it as "whole".
    const watched = (woken: string[]): TelemetryStore => {
      const telemetry = createTelemetryStore()
      return {
        ...telemetry,
        subscribe: (listener) => telemetry.subscribe(() => (woken.push("whole"), listener())),
        entry: (key) => {
          const entry = telemetry.entry(key)
          return {
            getSnapshot: entry.getSnapshot,
            subscribe: (listener) =>
              entry.subscribe(() => (woken.push(key.terminalId), listener())),
          }
        },
      }
    }

    it("re-renders only that terminal's stats, and wakes only its readers", async () => {
      const woken: string[] = []
      const telemetry = watched(woken)
      const { services } = await open(() => ({ ...createSpecBackend(), telemetry }))
      const target = firstTarget(services)
      const session = `${target.projectId}/${target.workspaceSessionId}`
      act(() =>
        services.workspace.transact(
          [first, second].map((terminalId) => ({
            type: "terminal/status" as const,
            target,
            terminalId,
            status: { state: "running" as const, agent: { working: true } },
          })),
        ),
      )
      act(() =>
        telemetry.update((held) =>
          setUsage(
            setUsage(held, session, first, usage("a", 1_000)),
            session,
            second,
            usage("b", 1_000),
          ),
        ),
      )
      woken.length = 0
      const seen = rendersDuring(() =>
        telemetry.update((held) => setUsage(held, session, first, usage("a", 2_000))),
      )
      expect(seen).toEqual({ "stats a": 2 })
      // The footer, which reads the whole of it for the subscriptions, and that terminal's
      // window and tab, which reads its model and effort: no other terminal's reader.
      expect(woken.toSorted()).toEqual([first, first, "whole"].toSorted())
    })
  })
})
