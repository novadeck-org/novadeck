// Where linked computers come in through a relay (architecture/tunnel-design.md): a slot of this
// computer's own on each relay it was linked through, beside the one phones pair on. A phone's slot
// is shared among linked computers, moved as they come to share one, and given up by "Forget paired
// devices"; the links that carry those very changes can't hang on it. So a link stays at the relay
// and the address it was made at until it is removed, whatever is set for phones since.
//
// A relay with one address for all (the single layout) has room for one slot: there a link shares
// the phones' own, keys and all, and comes in on the tunnel's connection while that is on. It ends
// as the relay moves to another slot (Forget, or a change of who shares phones), so it carries no
// sharing of phones itself (links/links.ts, `dial`).
import { maxStamp, type RelayAddress } from "@novadeck/protocol"
import type { Channel } from "@novadeck/wire"
import type { Session } from "@novadeck/wire/server"

import { inviteMs, type Links } from "../links/links.js"
import { logs } from "../log.js"
import type { Queries } from "../workspaces/queries.js"
import { newKeys } from "./keys.js"
import type { TunnelRecord } from "./records.js"
import { Tunnel, type TunnelOptions } from "./tunnel.js"

// How long an invite waits for the relay to admit this computer.
const addressMs = 20_000
// How long a place is held for an invite: its own time, and the moment it took to make.
const holdMs = inviteMs + 30_000
// How long a place nothing needs is still held: the other computer may yet be told that its link
// is over, and tidy up after it.
const leaveMs = 2 * 60_000
// How often it looks for links that ended with no word, as one removed whose computer never came.
const lookMs = 60 * 60_000

/** A relay linked computers come through, as the store keeps it. */
type Kept = {
  readonly relay: string
  /** Whether it has one address for all, and so the phones' slot. */
  readonly single: boolean
  readonly slotKey: Uint8Array
  readonly hostKey: Uint8Array
  readonly secret: string | null
  readonly createdAt: number
  /** The machines that come through it, by id. */
  readonly links: readonly string[]
}

const bytes = (value: unknown): Uint8Array | undefined => {
  const read = typeof value === "string" ? Buffer.from(value, "base64url") : undefined
  return read?.length === 32 ? read : undefined
}

const keptOf = (value: unknown): Kept | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const { relay, single, slotKey, hostKey, secret, createdAt, links } = value as Record<
    string,
    unknown
  >
  const keys = { slotKey: bytes(slotKey), hostKey: bytes(hostKey) }
  if (typeof relay !== "string" || !keys.slotKey || !keys.hostKey) return undefined
  return {
    relay,
    single: single === true,
    slotKey: keys.slotKey,
    hostKey: keys.hostKey,
    secret: typeof secret === "string" ? secret : null,
    createdAt: typeof createdAt === "number" ? Math.min(createdAt, maxStamp) : 0,
    links: Array.isArray(links) ? links.filter((id): id is string => typeof id === "string") : [],
  }
}

type Keys = Pick<Kept, "slotKey" | "hostKey">
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(b)

// One relay, and this computer's connection to it. It keeps the connection's record as a tunnel's
// own store would: on while something needs it, and nothing of phones.
class LinkRelay {
  on = false
  // Invites being made or still good, each with the end of its hold once it is made.
  readonly holders = new Map<object, NodeJS.Timeout | undefined>()
  // The end of the time it is held with nothing needing it.
  leaving: NodeJS.Timeout | undefined
  // The phones' own rebind, where it takes over their slot before they do.
  rebind: TunnelRecord["rebind"] = null
  readonly tunnel: Tunnel
  constructor(
    public kept: Kept,
    private readonly save: () => void,
    options: Omit<TunnelOptions, "records">,
  ) {
    this.tunnel = new Tunnel({
      ...options,
      records: {
        get: () => this.record(),
        set: ({ secret, rebind }) => {
          if (secret !== undefined) this.change({ secret })
          if (rebind !== undefined) this.rebind = rebind
        },
        keys: () => {},
        admitted: () => "links",
        automatic: () => false,
        manual: () => false,
        control: () => {},
        manage: () => {},
        rotation: () => undefined,
        started: () => {},
      },
    })
  }

  private record(): TunnelRecord {
    const { relay, slotKey, hostKey, secret, createdAt } = this.kept
    return {
      relay,
      slotKey,
      hostKey,
      secret,
      secretRelay: secret === null ? null : relay,
      createdAt,
      enabled: this.on,
      founder: null,
      origin: null,
      epoch: null,
      rebind: this.rebind,
    }
  }

  change(change: Partial<Kept>): void {
    this.kept = { ...this.kept, ...change }
    this.save()
  }

  turn(on: boolean): void {
    if (this.on === on) return
    this.on = on
    if (on) this.tunnel.start()
    else this.tunnel.suspend()
  }

  close(): void {
    for (const timer of this.holders.values()) clearTimeout(timer)
    this.holders.clear()
    clearTimeout(this.leaving)
    this.tunnel.close()
  }
}

export type LinkRelaysOptions = {
  readonly queries: Queries
  /** The phones' tunnel, whose relay an invite is made at. */
  readonly main: Pick<Tunnel, "chosen" | "keys" | "onChange" | "serving" | "address">
  readonly links: () => Pick<Links, "verify" | "arrived" | "comes">
  readonly tunnel: Pick<
    TunnelOptions,
    "runnerId" | "sessions" | "link" | "snapshotBytes" | "socket" | "fetch"
  > & { readonly devices: Pick<TunnelOptions["devices"], "verify"> }
  /** Whether they may run now (the person's Machines switch, where it gates them). */
  readonly allowed?: () => boolean
  readonly now?: () => number
}

/** This computer's connections to the relays that linked computers reach it through. */
export class LinkRelays {
  private readonly relays = new Map<string, LinkRelay>()
  // Relays being read for the first time: none is connected to before its layout is known.
  private readonly opening = new Map<string, Promise<LinkRelay>>()
  // Which relay each link's session came through.
  private readonly came = new WeakMap<Session, LinkRelay>()
  private readonly log = logs.for("tunnel")
  private readonly now: () => number
  private off: (() => void) | undefined
  private look: NodeJS.Timeout | undefined
  private started = false
  private closed = false

  constructor(private readonly options: LinkRelaysOptions) {
    this.now = options.now ?? Date.now
    for (const kept of this.read()) this.relays.set(kept.relay, this.make(kept))
  }

  /** Comes up for the links there are. */
  start(): void {
    this.started = true
    this.off ??= this.options.main.onChange(() => this.settle())
    this.look ??= setInterval(() => this.settle(), lookMs).unref()
    this.settle()
  }

  close(): void {
    this.started = false
    this.closed = true
    this.off?.()
    clearInterval(this.look)
    for (const relay of this.relays.values()) relay.close()
  }

  /**
   * This computer's address on the relay the person chose, for an invite another links to it with.
   * It is kept connected there while the invite is good, and for as long as a machine linked
   * through it remains (`paired`).
   */
  async address(signal: AbortSignal = AbortSignal.timeout(addressMs)): Promise<RelayAddress> {
    const { main } = this.options
    const { relay: url, secret } = main.chosen()
    const holder = {}
    const relay = await this.hold(url, secret, holder)
    try {
      // One the relay refused, or that waits to try again, starts over: the person asks now.
      if (!relay.tunnel.status().connected) relay.turn(false)
      this.settle()
      const address = await (this.shared(relay) ? main : relay.tunnel).address(signal)
      relay.holders.set(holder, setTimeout(() => this.release(relay, holder), holdMs).unref())
      return address
    } catch (error) {
      this.release(relay, holder)
      throw error
    }
  }

  /** The linked computers' way in on the phones' tunnel, which a relay with one slot shares. */
  readonly onMain = (): NonNullable<ReturnType<NonNullable<TunnelOptions["links"]>>> =>
    this.door(() => [...this.relays.values()].find((relay) => this.shared(relay)))

  /** The machine `runnerId` paired with this one, or came in, on `session`: by a relay or not. */
  paired(runnerId: string, session: Session): void {
    const through = this.came.get(session)
    for (const relay of this.relays.values()) {
      const { links } = relay.kept
      if (links.includes(runnerId) === (relay === through)) continue
      relay.change({
        links: relay === through ? [...links, runnerId] : links.filter((id) => id !== runnerId),
      })
    }
    this.settle()
  }

  /** Looks again at which relays are still needed, and turns each on or off by it. */
  settle(): void {
    if (!this.started) return
    const { links, main, allowed } = this.options
    const { relay: url, secret } = main.chosen()
    const chosen = this.relays.get(url)
    if (secret !== null && chosen !== undefined && chosen.kept.secret !== secret)
      chosen.tunnel.set({ secret })
    for (const relay of this.relays.values()) {
      this.follow(relay)
      const left = relay.kept.links.filter((id) => links().comes(id))
      if (left.length < relay.kept.links.length) relay.change({ links: left })
      const needed = left.length > 0 || relay.holders.size > 0
      if (needed) {
        clearTimeout(relay.leaving)
        relay.leaving = undefined
      } else if (relay.on)
        relay.leaving ??= setTimeout(() => {
          relay.leaving = undefined
          relay.turn(false)
          this.settle()
        }, leaveMs).unref()
      // The slot phones use is theirs to keep: the next link there takes it as it then is.
      else if (relay.kept.single && relay.leaving === undefined) {
        relay.close()
        this.relays.delete(relay.kept.relay)
        this.save()
        continue
      }
      relay.turn(
        (needed || relay.leaving !== undefined) && (allowed?.() ?? true) && !this.shared(relay),
      )
    }
  }

  // Once a relay with one address took the phones' new slot, the one links were made at is gone
  // from it, and they with it: the next are made at the new one. Until then the old one is served.
  private follow(relay: LinkRelay): void {
    const at = this.options.main.serving()
    if (!relay.kept.single || !at?.admitted || at.relay !== relay.kept.relay) return
    const { slotKey, hostKey }: Keys = at
    if (same(slotKey, relay.kept.slotKey) && same(hostKey, relay.kept.hostKey)) return
    relay.turn(false)
    relay.rebind = null
    relay.change({ slotKey, hostKey, links: [] })
  }

  // Whether the phones' tunnel is on at this very slot, and so serves it.
  private shared({ kept }: LinkRelay): boolean {
    const at = this.options.main.serving()
    return kept.single && at?.relay === kept.relay && same(at.slotKey, kept.slotKey)
  }

  private release(relay: LinkRelay, holder: object): void {
    clearTimeout(relay.holders.get(holder))
    relay.holders.delete(holder)
    this.settle()
  }

  private door(
    relay: () => LinkRelay | undefined,
  ): NonNullable<ReturnType<NonNullable<TunnelOptions["links"]>>> {
    return {
      verify: (token) => this.options.links().verify(token),
      came: (session) => {
        const through = relay()
        if (through !== undefined) this.came.set(session, through)
      },
      arrived: (half: Channel, session: Session) => {
        const { principal } = session
        // Kept at pairing too: here for a store that missed it.
        if (principal !== undefined && "link" in principal)
          this.paired(principal.link.runnerId, session)
        this.options.links().arrived(half, session)
      },
    }
  }

  // The relay at `url`, held by `holder`: known, or read for the first time.
  private async hold(url: string, secret: string | null, holder: object): Promise<LinkRelay> {
    const known = this.relays.get(url)
    if (known === undefined && !this.opening.has(url))
      this.opening.set(
        url,
        this.open(url, secret).finally(() => this.opening.delete(url)),
      )
    const relay = known ?? (await this.opening.get(url)!)
    relay.holders.set(holder, undefined)
    this.relays.set(url, relay)
    if (known === undefined) this.save()
    return relay
  }

  private async open(url: string, secret: string | null): Promise<LinkRelay> {
    const relay = this.make({
      relay: url,
      single: false,
      ...newKeys(),
      secret,
      createdAt: this.now(),
      links: [],
    })
    try {
      const single = (await relay.tunnel.readLayout()) === "single"
      if (this.closed) throw new Error("The runner is closing.")
      if (single) {
        const { slotKey, hostKey, rebind } = this.options.main.keys()
        relay.kept = { ...relay.kept, single, slotKey, hostKey }
        relay.rebind = rebind
      }
      return relay
    } catch (error) {
      relay.close()
      throw error
    }
  }

  private make(kept: Kept): LinkRelay {
    const { tunnel, allowed, now } = this.options
    const relay: LinkRelay = new LinkRelay(kept, () => this.save(), {
      ...tunnel,
      // No phone pairs here, or is known.
      devices: {
        verify: tunnel.devices.verify,
        keyOf: () => undefined,
        admitKey: () => false,
        seenKey: () => {},
        signInKey: () => ({ refused: "code" }),
        signOutKey: () => false,
        revokeKeys: () => 0,
        onEnded: () => () => {},
        list: () => [],
      },
      links: () => this.door(() => relay),
      ...(allowed !== undefined && { allowed }),
      ...(now !== undefined && { now }),
    })
    return relay
  }

  private read(): Kept[] {
    const row = this.options.queries.get`SELECT value FROM settings WHERE key='tunnel.links'`
    if (row === undefined) return []
    try {
      const all: unknown = JSON.parse(String(row.value))
      return Array.isArray(all) ? all.map(keptOf).filter((kept) => kept !== undefined) : []
    } catch (err) {
      this.log.warn("tunnel.links", "The relays kept for linked computers can't be read.", { err })
      return []
    }
  }

  private save(): void {
    const text = JSON.stringify(
      [...this.relays.values()].map(({ kept }) => ({
        ...kept,
        slotKey: Buffer.from(kept.slotKey).toString("base64url"),
        hostKey: Buffer.from(kept.hostKey).toString("base64url"),
      })),
    )
    void this.options.queries.run`INSERT INTO settings(key,value) VALUES ('tunnel.links',${text})
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  }
}
