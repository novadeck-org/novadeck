import type { Project } from "@novadeck/core/types"
import { render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement, useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { fullPath } from "./OpenOnMachineDialog"
import { moveProject, noArrangement, pinLimit, togglePin } from "./project-arrangement"
import { WorkspaceSwitcher } from "./WorkspaceSwitcher"

// dnd-kit watches sizes as soon as it loads, which jsdom can't.
vi.hoisted(() => {
  Object.assign(globalThis, {
    ResizeObserver: class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  })
})

const projects: Project[] = Array.from({ length: pinLimit + 1 }, (_, index) => `p-${index}`).map(
  (name) => ({
    id: name,
    name,
    directory: `~/projects/${name}`,
  }),
)

const Harness = (): React.JSX.Element => {
  const [arrangement, setArrangement] = useState(noArrangement)
  return createElement(WorkspaceSwitcher, {
    projects,
    current: projects[0]!,
    statuses: {},
    asks: {},
    arrangement,
    dotIgnores: [],
    onSelect: () => {},
    onMove: (id, index) => setArrangement((before) => moveProject(projects, before, id, index)),
    onStep: () => {},
    onTogglePin: (id) => setArrangement((before) => togglePin(projects, before, id)),
  })
}

let rendered: Rendered | undefined
afterEach(() => {
  rendered?.unmount()
  rendered = undefined
})

const button = (label: string): HTMLButtonElement =>
  document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!

describe("WorkspaceSwitcher pinning", () => {
  it("lets projects be pinned up to the limit and disables pinning one more", async () => {
    rendered = render(createElement(Harness))
    await act(async () => button("Switch workspace").click())

    await act(async () => {
      for (const project of projects.slice(0, pinLimit)) button(`Pin ${project.name}`).click()
    })

    const [first, extra] = [projects[0]!, projects[pinLimit]!]
    expect(button(`Pin ${extra.name}`).disabled).toBe(true)
    expect(button(`Unpin ${first.name}`).disabled).toBe(false)
    expect(document.body.querySelectorAll("hr")).toHaveLength(1)
  })
})

describe("WorkspaceSwitcher on several machines", () => {
  const vps = { id: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a", word: "vps" }
  const switcher = (
    props: Partial<Parameters<typeof WorkspaceSwitcher>[0]> = {},
  ): React.JSX.Element =>
    createElement(WorkspaceSwitcher, {
      projects,
      current: projects[0]!,
      statuses: {},
      asks: {},
      arrangement: noArrangement,
      dotIgnores: [],
      onSelect: () => {},
      onMove: () => {},
      onStep: () => {},
      onTogglePin: () => {},
      onOpenFolder: () => {},
      ...props,
    })
  const byText = (text: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (each) => each.textContent === text,
    )
  const type = async (value: string) => {
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Folder on vps"]',
    )!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      set.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  it("offers no other machine where none is given, as with one", async () => {
    rendered = render(switcher())
    await act(async () => button("Switch workspace").click())
    expect(byText("Open folder…")).toBeDefined()
    expect(document.body.textContent).not.toContain("Open folder on")
  })

  it("opens the folder typed on another machine, refusing a path that isn't full", async () => {
    const onOpenOn = vi.fn<(machine: string, directory: string) => Promise<void>>(() =>
      Promise.resolve(),
    )
    rendered = render(switcher({ openOn: [vps], onOpenOn }))
    await act(async () => button("Switch workspace").click())
    await act(async () => byText("Open folder on vps…")!.click())
    expect(document.body.textContent).toContain("Open a folder on vps")
    await type("~/api")
    await act(async () => byText("Open")!.click())
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(
      "Type the folder's full path on vps, from / or a drive.",
    )
    expect(onOpenOn).not.toHaveBeenCalled()
    await type("/srv/api")
    await act(async () => byText("Open")!.click())
    expect(onOpenOn).toHaveBeenCalledWith(vps.id, "/srv/api")
  })

  it("says why a folder there couldn't open, and stays open", async () => {
    const onOpenOn = () => Promise.reject(new Error("Novadeck can't reach that machine now."))
    rendered = render(switcher({ openOn: [vps], onOpenOn }))
    await act(async () => button("Switch workspace").click())
    await act(async () => byText("Open folder on vps…")!.click())
    await type("/srv/api")
    await act(async () => byText("Open")!.click())
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(
      "Novadeck can't reach that machine now.",
    )
    expect(document.body.textContent).toContain("Open a folder on vps")
  })

  it("can't be cancelled while vps makes the project, which would open it anyway", async () => {
    let made = (): void => {}
    const onOpenOn = () => new Promise<void>((resolve) => (made = resolve))
    rendered = render(switcher({ openOn: [vps], onOpenOn }))
    await act(async () => button("Switch workspace").click())
    await act(async () => byText("Open folder on vps…")!.click())
    await type("/srv/api")
    await act(async () => byText("Open")!.click())
    expect(byText("Cancel")!.disabled).toBe(true)
    await act(async () => made())
  })
})

describe("a folder's path typed for another machine", () => {
  it("is full from the root, a drive or a share, never from home or nowhere", () => {
    expect(["/srv/api", "C:\\code", "d:/code", "\\\\srv\\code"].map(fullPath)).toEqual([
      true,
      true,
      true,
      true,
    ])
    expect(["~/api", "api", "./api", ""].map(fullPath)).toEqual([false, false, false, false])
  })
})
