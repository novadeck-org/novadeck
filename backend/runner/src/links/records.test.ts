import { randomUUID } from "node:crypto"

import { linkCredential, mintCredential, secretHash } from "../devices/credential.js"
import { describe, expect, it } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import type { LinkRecord } from "./records.js"

// A link this runner was dialled on, with a credential it gave.
const dialledHere = (word: string, createdAt: number): LinkRecord => {
  const credential = mintCredential(linkCredential)
  return {
    runnerId: randomUUID(),
    name: word,
    word,
    reach: {
      dials: false,
      keyId: credential.id,
      secretHash: new Uint8Array(secretHash(credential, linkCredential)),
    },
    createdAt,
  }
}

// A link this runner dials, with the credential the other gave it.
const dialsOut = (word: string, createdAt: number): LinkRecord => ({
  runnerId: randomUUID(),
  name: word,
  word,
  reach: {
    dials: true,
    url: `wss://${word}.example:7300/api/link`,
    outbound: mintCredential(linkCredential).token,
  },
  createdAt,
})

describe("the runner's links", () => {
  it("keeps a link either way, and finds it by its runner or by its credential's id", () => {
    const { links } = new WorkspaceStore()
    const here = dialledHere("ubuntu", 1)
    const out = dialsOut("mac", 2)
    links.add(here)
    links.add(out)
    expect(links.all()).toEqual([here, out])
    expect(links.find(out.runnerId)).toEqual(out)
    expect(links.byKey((here.reach as { keyId: string }).keyId)).toEqual(here)
    expect(links.byKey("x".repeat(22))).toBeUndefined()
    expect(links.find(randomUUID())).toBeUndefined()
  })

  it("refuses a second link to one runner, or a word another link goes by", () => {
    const { links } = new WorkspaceStore()
    const first = dialledHere("ubuntu", 1)
    links.add(first)
    expect(() => links.add({ ...dialsOut("other", 2), runnerId: first.runnerId })).toThrow()
    expect(() => links.add(dialsOut("ubuntu", 2))).toThrow()
    const second = dialsOut("mac", 3)
    links.add(second)
    expect(() => links.rename(second.runnerId, "ubuntu")).toThrow()
    expect(links.words()).toEqual(new Set(["ubuntu", "mac"]))
  })

  it("refuses a link that both dials and is dialled, or neither, or with half a credential", () => {
    const { links } = new WorkspaceStore()
    expect(() =>
      links.add({
        ...dialledHere("a", 1),
        reach: { dials: true, url: "wss://a/api/link", outbound: "" },
      }),
    ).toThrow()
    expect(() =>
      links.add({
        ...dialledHere("b", 1),
        reach: { dials: false, keyId: "short", secretHash: new Uint8Array(32) },
      }),
    ).toThrow()
    expect(() =>
      links.add({
        ...dialledHere("c", 1),
        reach: { dials: false, keyId: "k".repeat(22), secretHash: new Uint8Array(31) },
      }),
    ).toThrow()
    expect(links.all()).toEqual([])
  })

  it("takes a new way to reach when paired again, dropping the earlier credential", () => {
    const { links } = new WorkspaceStore()
    const link = dialledHere("ubuntu", 1)
    links.add(link)
    const earlier = (link.reach as { keyId: string }).keyId
    const again = dialsOut("ubuntu", 5).reach
    expect(links.reach(link.runnerId, again)).toBe(true)
    expect(links.find(link.runnerId)).toEqual({ ...link, reach: again })
    expect(links.byKey(earlier)).toBeUndefined()
    expect(links.reach(randomUUID(), again)).toBe(false)
  })

  it("keeps secure evidence only for the exact newly paired credential", () => {
    const { links } = new WorkspaceStore()
    const first = { ...dialledHere("ubuntu", 1), securePair: true as const }
    links.add(first)
    expect(links.find(first.runnerId)?.securePair).toBe(true)
    links.insecure(first.runnerId)
    expect(links.find(first.runnerId)?.securePair).toBeUndefined()
    const fresh = dialledHere("ubuntu", 2).reach
    links.reach(first.runnerId, fresh, true)
    expect(links.find(first.runnerId)?.securePair).toBe(true)
    links.reach(first.runnerId, dialsOut("ubuntu", 3).reach)
    expect(links.find(first.runnerId)?.securePair).toBeUndefined()
  })

  it("keeps the name the other gives itself apart from the word it goes by here", () => {
    const { links } = new WorkspaceStore()
    const link = dialsOut("ubuntu", 1)
    links.add(link)
    expect(links.named(link.runnerId, "Ubuntu Desktop")).toBe(true)
    expect(links.rename(link.runnerId, "desk")).toBe(true)
    expect(links.find(link.runnerId)).toMatchObject({ name: "Ubuntu Desktop", word: "desk" })
    expect(links.named(randomUUID(), "x")).toBe(false)
  })

  it("removes a link, which made again is a new one", () => {
    const { links } = new WorkspaceStore()
    const link = dialledHere("ubuntu", 1)
    links.add(link)
    expect(links.remove(link.runnerId)).toBe(true)
    expect(links.remove(link.runnerId)).toBe(false)
    expect(links.all()).toEqual([])
    links.add({ ...link, createdAt: 9 })
    expect(links.find(link.runnerId)?.createdAt).toBe(9)
  })
})
