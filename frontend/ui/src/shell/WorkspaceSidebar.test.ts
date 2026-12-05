import type { Machine } from "@novadeck/core/machines"

import { describe, expect, it } from "../test"
import { machineItems } from "./WorkspaceSidebar"

const laptop: Machine = { id: "laptop-id", word: "laptop", name: "laptop", state: "connected" }
const vps: Machine = { id: "vps-id", word: "vps", name: "vps", state: "connected" }

const items = (elsewhere?: string) => {
  const picked: (string | null)[] = []
  const list = machineItems({
    here: laptop.id,
    list: [laptop, vps],
    on: elsewhere === undefined ? undefined : vps.id,
    ...(elsewhere !== undefined && { elsewhere }),
    onCreateOn: (machine) => picked.push(machine),
  })
  return { list, picked }
}

describe('"+ Terminal"\'s machine menu', () => {
  it("offers this computer for a project that lives here", () => {
    const { list, picked } = items()
    expect(list.map((item) => [item.label, item.disabled ?? false])).toEqual([
      ["laptop", false],
      ["vps", false],
    ])
    list[0]!.onSelect()
    expect(picked).toEqual([null])
  })

  it("greys this computer, with why, for a project that lives on another machine", () => {
    const { list } = items("api")
    expect(list[0]).toMatchObject({
      label: "laptop",
      disabled: true,
      detail: "api has no folder on this computer",
    })
    expect(list[1]!.disabled).toBe(false)
  })
})
