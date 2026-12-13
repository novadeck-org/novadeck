import { createHash } from "node:crypto"

import {
  linkTunnelInput,
  poolDeviceRevoke,
  poolHandoffReceipt,
  type LinkTunnelAnswer,
  type LinkTunnelHandoff,
  type PoolDeviceRevoke,
  type PoolHandoffReceipt,
  type PoolRevokes,
  type PoolRoster,
} from "@novadeck/protocol"

import type { Queries } from "../workspaces/queries.js"
import { completePool } from "./pruning.js"

type Phase = PoolHandoffReceipt["phase"]

/** The recorded input identities, including the side keeping the input slot after a cut. */
export type HandoffContext = {
  readonly tx: string
  readonly digest: string
  readonly slot: string | null
  readonly voter: string
  readonly recipient: string | null
  readonly members: readonly string[]
  readonly survivors: readonly string[]
}

export type PoolHandoffsOptions = {
  readonly runner: string
  readonly signal?: AbortSignal
  /** Synchronous, nestable transaction; apply must use the same database. */
  readonly atomic: <T>(work: () => T) => T
  /** Resolves saved proposals, including decisions whose ordinary routes have retired. */
  readonly context: (page: LinkTunnelHandoff) => HandoffContext | undefined
  /** Applies real revokes and durably queues onward delivery to every named survivor. */
  readonly apply: (items: readonly PoolDeviceRevoke[], survivors: readonly string[]) => void
  readonly send: (recipient: string, page: LinkTunnelHandoff) => Promise<LinkTunnelAnswer>
}

type Header = {
  readonly tx: string
  readonly digest: string
  readonly slot: string
  readonly by: string
  readonly recipient: string
  readonly phase: Phase
  readonly count: number
  readonly hash: string
  readonly revokeCut: number
}

type Page = { readonly index: number; readonly payload: string }

const ordered = (items: readonly PoolDeviceRevoke[]): PoolDeviceRevoke[] =>
  items.map((item) => {
    const parsed = poolDeviceRevoke.parse(item)
    return {
      device: { id: parsed.device.id, name: parsed.device.name },
      revoke: true,
      key: {
        kind: "revoke",
        slot: parsed.key.slot,
        origin: parsed.key.origin,
        epoch: parsed.key.epoch,
        publicKey: parsed.key.publicKey,
        pairedBy: parsed.key.pairedBy,
      },
    }
  })

/** Hashes exact records in device-id order, independent of object insertion order. */
export const revokeSummary = (items: readonly PoolDeviceRevoke[]): PoolRevokes => {
  const records = ordered(items).toSorted((a, b) => (a.device.id < b.device.id ? -1 : 1))
  if (new Set(records.map((item) => item.device.id)).size !== records.length)
    throw new Error("A revoke batch contains a duplicate device.")
  return {
    count: records.length,
    hash: createHash("sha256").update(JSON.stringify(records)).digest("base64url"),
  }
}

/** A cut keeps evidence on the smallest surviving input member, or its smallest participant. */
export const handoffRecipient = (
  before: PoolRoster,
  after: readonly PoolRoster[],
  participants: readonly string[],
): string | null => {
  if (before.head === null) return null
  const members = before.members.map((member) => member.runnerId)
  const survivors = after
    .filter((roster) => roster.head?.slot === before.head?.slot)
    .flatMap((roster) => roster.members.map((member) => member.runnerId))
    .filter((member) => members.includes(member) && participants.includes(member))
  return (
    [
      ...(survivors.length === 0 ? members.filter((id) => participants.includes(id)) : survivors),
    ].toSorted()[0] ?? null
  )
}

const receiptOf = (header: Header): PoolHandoffReceipt => ({
  tx: header.tx,
  digest: header.digest,
  slot: header.slot,
  voter: header.by,
  recipient: header.recipient,
  phase: header.phase,
  count: header.count,
  hash: header.hash,
})

export const handoffReceiptMatches = (
  value: unknown,
  expected: PoolHandoffReceipt,
): value is PoolHandoffReceipt => {
  const parsed = poolHandoffReceipt.safeParse(value)
  return (
    parsed.success &&
    Object.entries(expected).every(
      ([key, field]) => parsed.data[key as keyof PoolHandoffReceipt] === field,
    )
  )
}

/** Durable, immutable revocation evidence. Sending is deliberately outside receive handlers. */
export class PoolHandoffs {
  private readonly sending = new Set<string>()

  constructor(
    private readonly queries: Queries,
    private readonly options: PoolHandoffsOptions,
  ) {}

  /** Called in the same transaction as a real revoke, never for local cleanup. */
  record(item: PoolDeviceRevoke): void {
    const [record] = ordered([item])
    const payload = JSON.stringify(record)
    const previous = this.queries.get`
      SELECT payload FROM tunnel_revokes WHERE slot = ${item.key.slot} AND id = ${item.device.id}`
    if (previous !== undefined) {
      const saved = poolDeviceRevoke.parse(JSON.parse(previous.payload as string))
      // Same-slot revokes survive historical origins, epochs and pairing-runner departures.
      // Preserve the first exact record and compare the permanent public key identity.
      if (saved.key.publicKey !== record!.key.publicKey)
        throw new Error("A device revoke changed its key.")
      return
    }
    void this.queries.run`
      INSERT INTO tunnel_revokes (slot, id, payload) VALUES (${item.key.slot}, ${item.device.id}, ${payload})`
  }

  /** Journal rows stay immutable and are never deleted while a vote cutoff can reference them. */
  journal(slot: string): PoolDeviceRevoke[] {
    return this.queries.all`
      SELECT payload FROM tunnel_revokes WHERE slot = ${slot} ORDER BY id`.map((row) =>
      poolDeviceRevoke.parse(JSON.parse(row.payload as string)),
    )
  }

  /** Freeze inside the vote or decision transaction. Duplicate calls replay the first batch. */
  freeze(context: HandoffContext, phase: Phase, items?: readonly PoolDeviceRevoke[]): PoolRevokes {
    if (context.slot === null) {
      if (items !== undefined && items.length !== 0)
        throw new Error("A voter without an input slot cannot export revokes.")
      return revokeSummary([])
    }
    return this.options.atomic(() => {
      const existing = this.header(context.tx, context.slot!, context.voter, phase)
      if (existing !== undefined) {
        this.checkContext(existing, context)
        return { count: existing.count, hash: existing.hash }
      }
      if (context.recipient === null) throw new Error("A slot needs a handoff recipient.")
      let records = ordered(items ?? this.journal(context.slot!))
      if (phase === "final" && items === undefined) {
        const vote = this.header(context.tx, context.slot!, context.voter, "vote")
        if (vote === undefined) throw new Error("A final handoff needs its frozen vote.")
        records = this.queries.all`
          SELECT payload FROM tunnel_revokes WHERE slot = ${context.slot!} AND rowid > ${vote.revokeCut}
          ORDER BY id`.map((row) => poolDeviceRevoke.parse(JSON.parse(row.payload as string)))
      }
      records = records.toSorted((a, b) => (a.device.id < b.device.id ? -1 : 1))
      const summary = revokeSummary(records)
      const header: Header = {
        tx: context.tx,
        digest: context.digest,
        slot: context.slot!,
        by: context.voter,
        recipient: context.recipient,
        phase,
        revokeCut: this.queries.get`SELECT coalesce(max(rowid), 0) AS cut FROM tunnel_revokes`!
          .cut as number,
        ...summary,
      }
      this.checkContext(header, context)
      if (!records.every((item) => this.validItem(item, context)))
        throw new Error("A revoke does not belong to the input roster.")
      this.keepHeader(header)
      for (let index = 0; index < Math.max(1, records.length); index += 64)
        this.keepPage(header, index, records.slice(index, index + 64))
      return summary
    })
  }

  pages(tx: string, slot: string, voter: string, phase: Phase): LinkTunnelHandoff[] {
    const header = this.header(tx, slot, voter, phase)
    if (header === undefined) return []
    return this.savedPages(header).map((page) => ({
      kind: "handoff",
      tx,
      digest: header.digest,
      slot,
      by: voter,
      phase,
      count: header.count,
      hash: header.hash,
      index: page.index,
      items: ordered(JSON.parse(page.payload) as PoolDeviceRevoke[]),
    }))
  }

  /** Checks the caller's authenticated input membership before touching durable evidence. */
  receive(peer: string, value: LinkTunnelHandoff): LinkTunnelAnswer {
    const parsed = linkTunnelInput.safeParse(value)
    if (!parsed.success || parsed.data.kind !== "handoff") return { result: "conflict" }
    const page = parsed.data
    const context = this.options.context(page)
    if (
      context === undefined ||
      !context.members.includes(peer) ||
      context.recipient !== this.options.runner ||
      !page.items.every((item) => this.validItem(item, context))
    )
      return { result: "conflict" }
    const header: Header = {
      tx: page.tx,
      digest: page.digest,
      slot: page.slot,
      by: page.by,
      recipient: this.options.runner,
      phase: page.phase,
      count: page.count,
      hash: page.hash,
      revokeCut: 0,
    }
    try {
      return this.options.atomic(() => {
        this.checkContext(header, context)
        const previous = this.header(page.tx, page.slot, page.by, page.phase)
        if (
          previous !== undefined &&
          JSON.stringify(receiptOf(previous)) !== JSON.stringify(receiptOf(header))
        )
          throw new Error("A handoff changed its frozen metadata.")
        this.keepHeader(header)
        this.keepPage(header, page.index, page.items)
        const items = this.items(page.tx, page.slot, page.by, page.phase)
        if (items === undefined) return { result: "pending" }
        if (this.receipt(page.tx, page.slot, page.by, page.phase) === undefined) {
          this.options.apply(items, context.survivors)
          for (const item of items) this.record(item)
          void this.queries.run`
            INSERT INTO tunnel_handoff_applied (tx, slot, by, phase)
            VALUES (${page.tx}, ${page.slot}, ${page.by}, ${page.phase}) ON CONFLICT DO NOTHING`
          this.keepReceipt(receiptOf(header))
        }
        return { result: "kept", ...receiptOf(header) }
      })
    } catch {
      return { result: "conflict" }
    }
  }

  /** Replay immutable pages; a lost acknowledgement never changes the batch or its receipt. */
  async deliver(
    tx: string,
    slot: string,
    voter: string,
    phase: Phase,
  ): Promise<PoolHandoffReceipt | undefined> {
    const saved = this.receipt(tx, slot, voter, phase)
    if (saved !== undefined) return saved
    const header = this.header(tx, slot, voter, phase)
    const key = JSON.stringify([tx, slot, voter, phase])
    if (header === undefined || this.sending.has(key)) return undefined
    this.sending.add(key)
    try {
      const expected = receiptOf(header)
      for (const page of this.pages(tx, slot, voter, phase)) {
        const answer =
          header.recipient === this.options.runner
            ? this.receive(this.options.runner, page)
            : // eslint-disable-next-line no-await-in-loop -- Bound page delivery; each reply can finish the batch.
              await this.options.send(header.recipient, page)
        if (this.options.signal?.aborted) return undefined
        if (answer.result === "kept") {
          const { result: _result, ...receipt } = answer
          if (!handoffReceiptMatches(receipt, expected)) return undefined
          this.options.atomic(() => this.keepReceipt(expected))
          return expected
        }
        if (answer.result !== "pending") return undefined
      }
      return undefined
    } catch {
      return undefined
    } finally {
      this.sending.delete(key)
    }
  }

  async replay(): Promise<void> {
    const headers = this.queries.all`
      SELECT tx, slot, by, phase FROM tunnel_handoffs WHERE by = ${this.options.runner}` as Pick<
      Header,
      "tx" | "slot" | "by" | "phase"
    >[]
    await Promise.all(
      headers.map((header) => this.deliver(header.tx, header.slot, header.by, header.phase)),
    )
  }

  receipt(tx: string, slot: string, voter: string, phase: Phase): PoolHandoffReceipt | undefined {
    const row = this.queries.get`
      SELECT tx, digest, slot, voter, recipient, phase, count, hash FROM tunnel_handoff_receipts
      WHERE tx = ${tx} AND slot = ${slot} AND voter = ${voter} AND phase = ${phase}`
    return row === undefined ? undefined : poolHandoffReceipt.parse(row)
  }

  /** The frozen count and digest are available before the recipient acknowledges delivery. */
  summary(context: HandoffContext, phase: Phase): PoolRevokes | undefined {
    if (context.slot === null) return revokeSummary([])
    const header = this.header(context.tx, context.slot, context.voter, phase)
    if (header === undefined) return undefined
    this.checkContext(header, context)
    return { count: header.count, hash: header.hash }
  }

  /** A prepared reply needs the exact vote receipt, including for an empty batch. */
  evidence(
    context: HandoffContext,
    phase: Phase = "vote",
  ): { readonly revokes: PoolRevokes; readonly handoff: PoolHandoffReceipt | null } | undefined {
    if (context.slot === null) return { revokes: revokeSummary([]), handoff: null }
    const header = this.header(context.tx, context.slot, context.voter, phase)
    if (header === undefined) return undefined
    this.checkContext(header, context)
    const receipt = this.receipt(context.tx, context.slot, context.voter, phase)
    return receipt === undefined
      ? undefined
      : {
          revokes: { count: header.count, hash: header.hash },
          handoff: receipt,
        }
  }

  /** Route retirement waits for the local final batch's durable receipt. */
  complete(context: HandoffContext): boolean {
    return this.evidence(context, "final") !== undefined
  }

  private header(tx: string, slot: string, voter: string, phase: Phase): Header | undefined {
    return this.queries.get`
      SELECT tx, digest, slot, by, recipient, phase, count, hash, revoke_cut AS revokeCut FROM tunnel_handoffs
      WHERE tx = ${tx} AND slot = ${slot} AND by = ${voter} AND phase = ${phase}` as
      | Header
      | undefined
  }

  private savedPages(header: Header): Page[] {
    return this.queries.all`
      SELECT page_index AS "index", payload FROM tunnel_handoff_pages
      WHERE tx = ${header.tx} AND slot = ${header.slot} AND by = ${header.by} AND phase = ${header.phase}
      ORDER BY page_index` as Page[]
  }

  private items(
    tx: string,
    slot: string,
    voter: string,
    phase: Phase,
  ): PoolDeviceRevoke[] | undefined {
    const header = this.header(tx, slot, voter, phase)
    if (header === undefined) return undefined
    const pages = this.savedPages(header)
    if (pages.length === 0) return undefined
    const items: PoolDeviceRevoke[] = []
    for (const page of pages) {
      if (page.index !== items.length) return undefined
      items.push(...ordered(JSON.parse(page.payload) as PoolDeviceRevoke[]))
    }
    if (items.length !== header.count) return undefined
    if (
      items.some((item, index) => index > 0 && items[index - 1]!.device.id >= item.device.id) ||
      revokeSummary(items).hash !== header.hash
    )
      throw new Error("A handoff does not match its whole-batch digest.")
    return items
  }

  private validItem(item: PoolDeviceRevoke, context: HandoffContext): boolean {
    return item.key.slot === context.slot
  }

  private checkContext(header: Header, context: HandoffContext): void {
    if (
      header.tx !== context.tx ||
      header.digest !== context.digest ||
      header.slot !== context.slot ||
      header.by !== context.voter ||
      header.recipient !== context.recipient ||
      !context.members.includes(context.voter) ||
      !context.members.includes(header.recipient)
    )
      throw new Error("A handoff differs from its recorded input identities.")
  }

  private keepHeader(header: Header): void {
    void this.queries.run`
      INSERT INTO tunnel_handoffs (tx, slot, by, phase, digest, recipient, count, hash, revoke_cut)
      VALUES (${header.tx}, ${header.slot}, ${header.by}, ${header.phase}, ${header.digest},
        ${header.recipient}, ${header.count}, ${header.hash}, ${header.revokeCut}) ON CONFLICT DO NOTHING`
    if (header.phase === "final") completePool(this.queries, header.tx)
  }

  private keepPage(header: Header, index: number, items: readonly PoolDeviceRevoke[]): void {
    const payload = JSON.stringify(ordered(items))
    const previous = this.savedPages(header)
    for (const page of previous) {
      if (page.index === index) {
        if (page.payload !== payload) throw new Error("A handoff page changed on replay.")
        return
      }
      const length = (JSON.parse(page.payload) as unknown[]).length
      if (index < page.index + length && page.index < index + items.length)
        throw new Error("Handoff pages overlap.")
    }
    void this.queries.run`
      INSERT INTO tunnel_handoff_pages (tx, slot, by, phase, page_index, digest, count, hash, payload)
      VALUES (${header.tx}, ${header.slot}, ${header.by}, ${header.phase}, ${index}, ${header.digest},
        ${header.count}, ${header.hash}, ${payload})`
  }

  private keepReceipt(receipt: PoolHandoffReceipt): void {
    const previous = this.receipt(receipt.tx, receipt.slot, receipt.voter, receipt.phase)
    if (previous !== undefined && !handoffReceiptMatches(previous, receipt))
      throw new Error("A handoff receipt changed on replay.")
    // Recheck before writing too: an older build may already have stamped this unfinished work.
    completePool(this.queries, receipt.tx)
    void this.queries.run`
      INSERT INTO tunnel_handoff_receipts (tx, slot, voter, recipient, phase, count, hash, digest)
      VALUES (${receipt.tx}, ${receipt.slot}, ${receipt.voter}, ${receipt.recipient}, ${receipt.phase},
        ${receipt.count}, ${receipt.hash}, ${receipt.digest}) ON CONFLICT DO NOTHING`
    completePool(this.queries, receipt.tx)
  }
}
