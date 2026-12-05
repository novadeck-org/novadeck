import { vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { machineKeeper, type AskTicket } from "./keeper"

// How the page reaches the other machines: a ticket asked for each time it dials, kept nowhere.

const vps = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"

const asking = () => {
  let count = 0
  return vi.fn<AskTicket>(async () => {
    count += 1
    return { credential: `ticket-${count}` }
  })
}

describe("the page's tickets", () => {
  it("asks for a new one each time it dials", async () => {
    const ask = asking()
    const keeper = machineKeeper({ ask })
    expect(await keeper.ticket(vps)).toBe("ticket-1")
    expect(await keeper.ticket(vps)).toBe("ticket-2")
    expect(ask).toHaveBeenCalledWith(vps, false)
  })

  context("on a machine that signed this browser out", () => {
    it("asks for none until the person signs in again, then dials with the one that got", async () => {
      const ask = asking()
      const keeper = machineKeeper({ ask })
      const seen: unknown[] = []
      keeper.watch((access) => seen.push(access))
      keeper.refused(vps, "revoked")
      expect(keeper.access()).toEqual({ [vps]: "signed-out" })
      expect(await keeper.ticket(vps)).toBeUndefined()
      expect(ask).not.toHaveBeenCalled()
      expect(await keeper.signIn(vps)).toBe(true)
      expect(ask).toHaveBeenLastCalledWith(vps, true)
      expect(keeper.access()).toEqual({})
      // The ticket the sign-in got is the next dial's, not asked for twice.
      expect(await keeper.ticket(vps)).toBe("ticket-1")
      expect(ask).toHaveBeenCalledTimes(1)
      expect(seen).toEqual([{ [vps]: "signed-out" }, {}])
    })
  })

  it("hands the ticket a sign-in got to the dial its access change starts, asking once", async () => {
    const ask = asking()
    const keeper = machineKeeper({ ask })
    keeper.refused(vps, "revoked")
    // As following does: the access change reaches the machine again at once.
    const dialled: Promise<string | undefined>[] = []
    keeper.watch((access) => {
      if (access[vps] === undefined) dialled.push(keeper.ticket(vps))
    })
    expect(await keeper.signIn(vps)).toBe(true)
    expect(await Promise.all(dialled)).toEqual(["ticket-1"])
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it("forgets every sign-out once the page signs in anew, as another device", async () => {
    const ask = asking()
    const keeper = machineKeeper({ ask })
    keeper.refused(vps, "revoked")
    keeper.forget()
    expect(keeper.access()).toEqual({})
    expect(await keeper.ticket(vps)).toBe("ticket-1")
  })

  it("asks again after any other refusal, as a spent ticket", async () => {
    const keeper = machineKeeper({ ask: asking() })
    keeper.refused(vps, undefined)
    keeper.refused(vps, "ticket")
    expect(keeper.access()).toEqual({})
    expect(await keeper.ticket(vps)).toBe("ticket-1")
  })

  it("says why where the own runner gives none", async () => {
    const keeper = machineKeeper({
      ask: async () => ({ credential: null, refused: "outdated" }),
    })
    expect(await keeper.ticket(vps)).toBeUndefined()
    expect(keeper.access()).toEqual({ [vps]: "outdated" })
  })

  it("says a machine can't be reached while the own runner can't be asked", async () => {
    const keeper = machineKeeper({
      ask: async () => {
        throw Object.assign(new Error("Not connected."), { code: "DISCONNECTED" })
      },
    })
    expect(await keeper.ticket(vps)).toBeUndefined()
    expect(keeper.access()).toEqual({ [vps]: "unreachable" })
  })

  it("says nothing of a machine the own runner no longer links", async () => {
    const keeper = machineKeeper({
      ask: async () => {
        throw Object.assign(new Error("Not linked."), { code: "NOT_FOUND" })
      },
    })
    expect(await keeper.ticket(vps)).toBeUndefined()
    expect(keeper.access()).toEqual({})
  })
})
