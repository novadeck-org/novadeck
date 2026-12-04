import type { Machine } from "@novadeck/protocol"

import { context, describe, expect, it } from "../test"
import { scriptedRunner } from "../testing/scripted-server"

// How the app starts over a runner linked to another machine (architecture/multi-runner-frontend.md,
// step 3.5): with the Experimental Machines switch off, as on a build before machines; with it on,
// following them.

const vpsId = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
const vpsLink: Machine = {
  id: vpsId,
  name: "vps",
  word: "vps",
  url: "wss://vps.example.com/api/link",
  state: "connected",
  since: 1,
}

const start = async (on: boolean) => {
  const vps = scriptedRunner({
    terminals: 1,
    ids: 1_000,
    project: "Web",
    server: { id: vpsId, name: "vps" },
  })
  const here = scriptedRunner({
    terminals: 1,
    server: { id: "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60", name: "Laptop" },
    machines: [vpsLink],
  })
  const reached: string[] = []
  let asked = 0
  const connection = await here.connect(new AbortController().signal, {} as never, {
    transport: (machine) => {
      reached.push(machine)
      return vps.transport()
    },
    follow: async () => {
      asked += 1
      return on
    },
  })
  return { connection, reached, asked: () => asked, vps }
}

describe("starting over a runner linked to other machines", () => {
  context("with the Machines switch off", () => {
    it("reaches none, and the backend is the own runner's alone, as before machines", async () => {
      const { connection, reached, asked } = await start(false)
      const backend = connection.createBackend()
      expect(asked()).toBe(1)
      expect(reached).toEqual([])
      expect(backend.machines).toBeUndefined()
      connection.close()
    })
  })

  context("with the Machines switch on", () => {
    it("reaches each linked machine before the first render, and lists it", async () => {
      const { connection, reached } = await start(true)
      const backend = connection.createBackend()
      expect(reached).toEqual([vpsId])
      expect(backend.machines?.list.getSnapshot().map(({ word }) => word)).toContain("vps")
      // Preferences > Machines links the machines followed to each other.
      expect(backend.machines?.linking).toBeDefined()
      connection.close()
    })
  })
})
