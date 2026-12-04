import { render } from "@novadeck/test-kit/render"
import type { DialogProps } from "@novadeck/toolkit/Dialog"
import { act, createElement } from "react"
import { vi } from "vitest"

import { describe, expect, it } from "../test"
import { OpenOnMachineDialog } from "./OpenOnMachineDialog"

// The toolkit's dialog, stood in for to see what this one does with a close Ark asks for (on
// Escape or a click outside): a controlled `open` hides it in a rendered dialog.
const asked = vi.hoisted(() => ({ props: undefined as unknown }))
vi.mock("@novadeck/toolkit/Dialog", async (original) => {
  const real = await original<typeof import("@novadeck/toolkit/Dialog")>()
  return {
    ...real,
    Dialog: (props: DialogProps) => {
      asked.props = props
      return real.Dialog(props)
    },
  }
})

describe("the dialog that opens a folder on another machine", () => {
  it("can't be closed while the machine makes the project, which would open it anyway", async () => {
    let made = (): void => {}
    const onCancel = vi.fn<() => void>()
    const page = render(
      createElement(OpenOnMachineDialog, {
        machine: { id: "vps", word: "vps" },
        onOpen: () => new Promise<void>((resolve) => (made = resolve)),
        onCancel,
      }),
    )
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Folder on vps"]',
    )!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      set.call(input, "/srv/api")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const open = [...document.body.querySelectorAll("button")].find(
      (each) => each.textContent === "Open",
    )!
    await act(async () => open.click())
    await act(async () => (asked.props as DialogProps).onOpenChange(false))
    expect(onCancel).not.toHaveBeenCalled()
    await act(async () => made())
    await act(async () => (asked.props as DialogProps).onOpenChange(false))
    expect(onCancel).toHaveBeenCalledOnce()
    page.unmount()
  })
})
