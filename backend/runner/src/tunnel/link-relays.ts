// Where linked computers come in through a relay (architecture/tunnel-design.md): a slot of this
// computer's own on each relay it was linked through, beside the one phones pair on. A phone's slot
// is shared among linked computers, moved as they come to share one, and given up by "Forget paired
// devices"; the links that carry those very changes can't hang on it. So a link stays at the relay
// and the address it was made at until it is removed, whatever is set for phones since.
//
// A relay with one address for all (the single layout) has room for one slot: there a link shares
// the phones' own, keys and all, and comes in on the tunnel's connection while that is on.
import { maxStamp, type RelayAddress } from "@novadeck/protocol"
import type { Channel } from "@novadeck/wire"
import type { Session } from "@novadeck/wire/server"

import { inviteMs, type Links } from "../links/links.js"
import { logs } from "../log.js"
import type { Queries } from "../workspaces/queries.js"
import { newKeys, slotKeyOf, slotOf } from "./keys.js"
import type { TunnelRecord } from "./records.js"
import { Tunnel, type TunnelOptions } from "./tunnel.js"

// How long an invite waits for the relay to admit this computer.
const addressMs = 20_000
// How often it looks for links that ended with no word, as one removed whose computer never came.
const lookMs = 60 * 60_000

/** A relay linked computers come through, as the store keeps it. */
type Kept = {
  readonly relay: string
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
  const { relay, slotKey, hostKey, secret, createdAt, links } = value as Record<string, unknown>
  const keys = { slotKey: bytes(slotKey), hostKey: bytes(hostKey) }
  if (typeof relay !== "string" || !keys.slotKey || !keys.hostKey) return undefined
  return {
    relay,
    slotKey: keys.slotKey,
    hostKey: keys.hostKey,
    secret: typeof secret === "string" ? secret : null,
    createdAt: typeof createdAt === "number" ? Math.min(createdAt, maxStamp) : 0,
    links: Array.isArray(links) ? links.filter((id): id is string => typeof id === "string") : [],
  }
}

// One relay, and this computer's connection to it. It keeps the connection's record as a tunnel's
// own store would: on while something needs it, and nothing of phones.
class LinkRelay {
  on = false
  readonly holders = new Map<object, NodeJS.Timeout>()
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
        set: ({ secret }) => {
          if (secret !== undefined) this.change({ secret })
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

  get slot(): string {
    return slotOf(slotKeyOf(this.kept.slotKey).publicKey)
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
      rebind: null,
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
  // Which relay each link's session came through.
  private readonly came = new WeakMap<Session, LinkRelay>()
  private readonly log = logs.for("tunnel")
  private readonly now: () => number
  private off: (() => void) | undefined
  private look: NodeJS.Timeout | undefined
  private started = false

  constructor(private readonly options: LinkRelaysOptions) {
    this.now = options.now ?? Date.now
    for (const kept of this.read()) this.add(kept)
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
    this.off?.()
    clearInterval(this.look)
    for (const { holders, tunnel } of this.relays.values()) {
      for (const timer of holders.values()) clearTimeout(timer)
      tunnel.close()
    }
  }

  /**
   * This computer's address on the relay the person chose, for an invite another links to it with.
   * It is kept connected there while the invite is good, and for as long as a machine linked
   * through it remains (`paired`).
   */
  async address(signal: AbortSignal = AbortSignal.timeout(addressMs)): Promise<RelayAddress> {
    const { main } = this.options
    const { relay: url, secret } = main.chosen()
    const relay =
      this.relays.get(url) ??
      this.add({ relay: url, ...newKeys(), secret, createdAt: this.now(), links: [] })
    const holder = {}
    relay.holders.set(holder, setTimeout(() => this.release(relay, holder), inviteMs).unref())
    try {
      if ((await relay.tunnel.readLayout()) === "single") {
        const { slotKey, hostKey } = main.keys()
        // Other keys than it had: the relay serves the phones' slot now, and the one that links
        // were made at is gone.
        if (!Buffer.from(slotKey).equals(relay.kept.slotKey)) {
          relay.turn(false)
          relay.change({ slotKey, hostKey, links: [] })
        }
      }
      this.settle()
      return await (this.shared(relay) ? main : relay.tunnel).address(signal)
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
      const left = relay.kept.links.filter((id) => links().comes(id))
      if (left.length < relay.kept.links.length) relay.change({ links: left })
      relay.turn(
        (left.length > 0 || relay.holders.size > 0) && (allowed?.() ?? true) && !this.shared(relay),
      )
    }
  }

  // Whether the phones' tunnel is on at this very slot, and so serves it.
  private shared(relay: LinkRelay): boolean {
    const main = this.options.main.serving()
    return main !== undefined && main.relay === relay.kept.relay && main.slot === relay.slot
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

  private add(kept: Kept): LinkRelay {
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
    this.relays.set(kept.relay, relay)
    this.save()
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
