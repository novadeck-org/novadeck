import type { MachineAccess } from "@novadeck/protocol/bridge"
import { vi } from "vitest"

import { describe, expect, it } from "../../test"
import type { CredentialStore } from "./credentials.js"
import { machineLinks, type Mint } from "./links.js"

const memoryStore = (): CredentialStore & { held: Map<string, string> } => {
  const held = new Map<string, string>()
  return {
    held,
    get: async (id) => held.get(id),
    set: async (id, credential) => void held.set(id, credential),
    drop: async (id) => void held.delete(id),
  }
}

const refusal = (code: string) => Object.assign(new Error(code), { code })

const setup = (mint: Mint) => {
  const store = memoryStore()
  const links = machineLinks({ store, mint })
  const heard: Readonly<Record<string, MachineAccess>>[] = []
  links.watch((access) => heard.push(access))
  return { store, links, heard }
}

describe("a machine's credential", () => {
  it("is minted once for windows that ask together, then kept", async () => {
    let finish!: (minted: { credential: string }) => void
    const mint = vi.fn<Mint>(() => new Promise((resolve) => (finish = resolve)))
    const { links, store } = setup(mint)
    const both = Promise.all([links.credential("m"), links.credential("m")])
    await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(1))
    finish({ credential: "c1" })
    expect(await both).toEqual(["c1", "c1"])
    expect(store.held.get("m")).toBe("c1")
    expect(await links.credential("m")).toBe("c1")
    expect(mint).toHaveBeenCalledTimes(1)
    expect(mint).toHaveBeenCalledWith("m", false)
  })

  it("is minted on one machine while another's is under way", async () => {
    const mint = vi.fn<Mint>(async (machine) => ({ credential: `for-${machine}` }))
    const { links } = setup(mint)
    expect(await Promise.all([links.credential("a"), links.credential("b")])).toEqual([
      "for-a",
      "for-b",
    ])
  })
})

describe("a machine's access", () => {
  it("is signed out when the mint answers null, and isn't minted again unasked", async () => {
    const mint = vi.fn<Mint>(async () => ({ credential: null }))
    const { links, heard } = setup(mint)
    expect(await links.credential("m")).toBeUndefined()
    expect(links.access()).toEqual({ m: "signed-out" })
    expect(heard).toEqual([{ m: "signed-out" }])
    expect(await links.credential("m")).toBeUndefined()
    expect(mint).toHaveBeenCalledTimes(1)
  })

  it("is signed out when a relayed handshake is refused as revoked, and isn't minted again", async () => {
    const mint = vi.fn<Mint>(async () => ({ credential: "c1" }))
    const { links, store } = setup(mint)
    await links.credential("m")
    await links.refused("m", "revoked", "c1")
    expect(store.held.size).toBe(0)
    expect(links.access()).toEqual({ m: "signed-out" })
    expect(await links.credential("m")).toBeUndefined()
    expect(mint).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, "expired"])(
    "drops the credential for a refusal with reason %s, and mints again",
    async (reason) => {
      let count = 0
      const mint = vi.fn<Mint>(async () => ({ credential: `c${(count += 1)}` }))
      const { links, store } = setup(mint)
      expect(await links.credential("m")).toBe("c1")
      await links.refused("m", reason, "c1")
      expect(store.held.size).toBe(0)
      expect(links.access()).toEqual({})
      expect(await links.credential("m")).toBe("c2")
    },
  )

  it("keeps a credential minted since the one refused, as another window's sign-in made", async () => {
    let count = 0
    const mint = vi.fn<Mint>(async () => ({ credential: `c${(count += 1)}` }))
    const { links, store } = setup(mint)
    await links.credential("m")
    await links.refused("m", undefined, "c1")
    expect(await links.credential("m")).toBe("c2")
    // A late refusal of the first, from a window still on it.
    await links.refused("m", "revoked", "c1")
    expect(store.held.get("m")).toBe("c2")
    expect(links.access()).toEqual({})
  })

  it("signs in again when the person asks, and clears signed-out", async () => {
    const answers = [{ credential: null }, { credential: "c2" }]
    const mint = vi.fn<Mint>(async () => answers.shift()!)
    const { links, heard } = setup(mint)
    await links.credential("m")
    expect(await links.signIn("m")).toBe(true)
    expect(mint).toHaveBeenLastCalledWith("m", true)
    expect(links.access()).toEqual({})
    expect(heard).toEqual([{ m: "signed-out" }, {}])
    expect(await links.credential("m")).toBe("c2")
  })

  it("stays signed out when the person's sign-in is answered null", async () => {
    const { links } = setup(async () => ({ credential: null, refused: "signed-out" }))
    expect(await links.signIn("m")).toBe(false)
    expect(links.access()).toEqual({ m: "signed-out" })
  })

  it("is unreachable or outdated as the mint says why it has none, and cleared by the next good mint", async () => {
    const outcomes: (() => ReturnType<Mint>)[] = [
      () => Promise.resolve({ credential: null, refused: "unreachable" }),
      () => Promise.resolve({ credential: null, refused: "outdated" }),
      // That machine's own refusal, in its words.
      () => Promise.reject(refusal("CONFLICT")),
      () => Promise.resolve({ credential: "c1" }),
    ]
    const { links } = setup(() => outcomes.shift()!())
    expect(await links.credential("m")).toBeUndefined()
    expect(links.access()).toEqual({ m: "unreachable" })
    expect(await links.credential("m")).toBeUndefined()
    expect(links.access()).toEqual({ m: "outdated" })
    expect(await links.credential("m")).toBeUndefined()
    expect(links.access()).toEqual({ m: "unreachable" })
    expect(await links.credential("m")).toBe("c1")
    expect(links.access()).toEqual({})
  })

  it("is none for a machine that isn't linked", async () => {
    const { links } = setup(() => Promise.reject(refusal("NOT_FOUND")))
    expect(await links.credential("m")).toBeUndefined()
    expect(links.access()).toEqual({})
  })

  it("tells nothing twice", async () => {
    const { links, heard } = setup(async () => ({ credential: null, refused: "unreachable" }))
    await links.credential("m")
    await links.credential("m")
    expect(heard).toEqual([{ m: "unreachable" }])
  })
})
