import type { Machine } from "@novadeck/core/machines"
import { createStore } from "@novadeck/core/store"
import { WireError } from "@novadeck/wire"
import { vi } from "vitest"

import { describe, expect, it } from "../test"
import { machinePlacing } from "./placing"

// What the person is told where vps doesn't make the project typed for it: always in Novadeck's
// words, never the wire's.

const project = { id: "p1", name: "api", directory: "/srv/api" }
const placingWith = (
  create: () => Promise<unknown>,
  options: { placed?: boolean; reached?: boolean } = {},
) => {
  const place = vi.fn<(projectId: string, machine: string) => boolean>(() => options.placed ?? true)
  const placing = machinePlacing({
    composite: { projectOf: () => undefined, place, backendOf: () => undefined },
    reached: () =>
      options.reached === false ? [] : [{ id: "vps", runner: { projects: { create } } as never }],
    machines: createStore<readonly Machine[]>([
      { id: "vps", word: "vps", name: "vps", state: "connected" },
    ]),
  })
  return { placing, place }
}

describe("putting a project on another machine", () => {
  it("routes it there once made", async () => {
    const { placing, place } = placingWith(() => Promise.resolve({}))
    await placing.place(project, "vps")
    expect(place).toHaveBeenCalledWith("p1", "vps")
  })

  it("says vps can't be reached where it isn't, or its link drops or closes", async () => {
    const unreached = "Novadeck can't reach vps now. Try again once it can."
    await expect(
      placingWith(() => Promise.resolve({}), { reached: false }).placing.place(project, "vps"),
    ).rejects.toThrow(unreached)
    await Promise.all(
      ["DISCONNECTED", "CLOSING", "CLOSED"].map(async (code) => {
        const { placing, place } = placingWith(() => Promise.reject(new WireError(code, "gone")))
        await expect(placing.place(project, "vps")).rejects.toThrow(unreached)
        expect(place).not.toHaveBeenCalled()
      }),
    )
  })

  it("names a missing folder, and says what vps said otherwise", async () => {
    await expect(
      placingWith(() =>
        Promise.reject(new WireError("INVALID_DIRECTORY", "no such directory")),
      ).placing.place(project, "vps"),
    ).rejects.toThrow("There's no folder /srv/api on vps. Check the path.")
    await expect(
      placingWith(() =>
        Promise.reject(new WireError("RESOURCE_LIMIT", "Too many projects.")),
      ).placing.place(project, "vps"),
    ).rejects.toThrow("vps didn't open that folder. Too many projects.")
  })

  it("says it shows up later where vps drops once it has made it", async () => {
    await expect(
      placingWith(() => Promise.resolve({}), { placed: false }).placing.place(project, "vps"),
    ).rejects.toThrow("vps dropped as the project opened. It shows up here once vps is back.")
  })
})
