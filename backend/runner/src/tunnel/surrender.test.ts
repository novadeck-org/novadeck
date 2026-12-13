import { describe, expect, it } from "../test.js"
import { digest, dropHash, snapshotOf, type PoolDrop } from "./graph.js"
import { SurrenderPages, type SurrenderPage } from "./surrender.js"

const id = (value: number): string => {
  const bytes = Buffer.alloc(16)
  bytes.writeUInt32BE(value, 12)
  return bytes.toString("base64url")
}
const runner = (value: number): string =>
  `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`
const key = (value: number): string => {
  const bytes = Buffer.alloc(32)
  bytes.writeUInt32BE(value)
  return bytes.toString("base64url")
}
const pages = (count = 2) => {
  const tx = id(9999)
  const slot = "b".repeat(26)
  const drops: PoolDrop[] = Array.from({ length: count }, (_, i) => ({
    slot,
    member: id(i + 10),
    runnerId: runner(i + 10),
    hostKey: key(i + 10),
  }))
  const snapshot = snapshotOf(
    {
      head: { slot, born: 1, founder: runner(4) },
      version: id(2),
      members: [{ runnerId: runner(4), member: id(4), name: "D", revision: 52, hostKey: key(4) }],
      edges: [],
      drops: count,
      dropHash: dropHash(drops),
    },
    drops,
  )
  const stage = new SurrenderPages({
    tx,
    hash: snapshot.hash,
    version: snapshot.roster.version,
    runnerId: runner(4),
  })
  const offer: Extract<SurrenderPage, { kind: "offer" }> = {
    kind: "offer",
    tx,
    roster: snapshot.roster,
    surrender: true,
  }
  const input = snapshot.drops.map((drop): Extract<SurrenderPage, { kind: "drop" }> => ({
    kind: "drop",
    tx,
    hash: snapshot.hash,
    ...drop,
  }))
  return { tx, snapshot, stage, offer, input }
}

describe("isolated surrender input pages", () => {
  it("requires every ordered exclusion and returns a detached canonical snapshot", () => {
    const app = pages()
    expect(app.stage.accept(app.offer)).toBe("kept")
    expect(app.stage.snapshot()).toBeUndefined()
    expect(app.stage.accept(app.input[0]!)).toBe("kept")
    expect(app.stage.snapshot()).toBeUndefined()
    expect(app.stage.accept(app.offer)).toBe("kept")
    expect(app.stage.accept(app.input[0]!)).toBe("kept")
    expect(app.stage.accept(app.input[1]!)).toBe("kept")
    const complete = app.stage.snapshot()!
    expect(complete).toEqual(app.snapshot)
    complete.roster.members[0]!.name = "changed"
    expect(app.stage.snapshot()).toEqual(app.snapshot)
  })

  it("completes zero exclusions and the full 1024-page bound", () => {
    for (const count of [0, 1024]) {
      const app = pages(count)
      expect(app.stage.accept(app.offer)).toBe("kept")
      for (const input of app.input) expect(app.stage.accept(input)).toBe("kept")
      expect(app.stage.snapshot()).toEqual(app.snapshot)
    }
  })

  it("refuses untagged, wrong-transaction, wrong-version and substituted commitments", () => {
    const app = pages()
    const { surrender: _surrender, ...untagged } = app.offer
    for (const offer of [
      untagged,
      { ...app.offer, tx: id(8) },
      { ...app.offer, roster: { ...app.offer.roster, version: id(8) } },
      { ...app.offer, roster: { ...app.offer.roster, dropHash: digest([]) } },
      {
        ...app.offer,
        roster: {
          ...app.offer.roster,
          members: [{ ...app.offer.roster.members[0]!, runnerId: runner(8) }],
        },
      },
    ])
      expect(app.stage.accept(offer)).toBe("conflict")
    expect(app.stage.snapshot()).toBeUndefined()
  })

  it("refuses drops before the offer, out of order, for another hash or with a contradictory replay", () => {
    const app = pages()
    expect(app.stage.accept(app.input[0]!)).toBe("conflict")
    expect(app.stage.accept(app.offer)).toBe("kept")
    expect(app.stage.accept({ ...app.input[0]!, hash: digest([]) })).toBe("conflict")
    expect(app.stage.accept(app.input[1]!)).toBe("kept")
    expect(app.stage.accept(app.input[0]!)).toBe("conflict")
    expect(app.stage.accept({ ...app.input[1]!, hostKey: key(99) })).toBe("conflict")
    expect(app.stage.snapshot()).toBeUndefined()
  })

  it("refuses an apparently complete history with a mismatching canonical digest", () => {
    const app = pages()
    expect(app.stage.accept(app.offer)).toBe("kept")
    expect(app.stage.accept({ ...app.input[0]!, hostKey: key(99) })).toBe("kept")
    expect(app.stage.accept(app.input[1]!)).toBe("conflict")
    expect(app.stage.snapshot()).toBeUndefined()
  })
})
