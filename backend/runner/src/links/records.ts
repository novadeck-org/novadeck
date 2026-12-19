import type { Queries } from "../workspaces/queries.js"

/**
 * How two linked runners reach each other, as this one keeps it: it dials the other at `url`
 * with the credential the other gave it (`outbound`), or the other dials here with one this
 * runner gave, of which it keeps the id and the hash of the secret, never the secret.
 */
export type LinkReach =
  | { readonly dials: true; readonly url: string; readonly outbound: string }
  | { readonly dials: false; readonly keyId: string; readonly secretHash: Uint8Array }

/** A link as the store keeps it (`links` in the workspace schema). */
export type LinkRecord = {
  /** The other runner's identity id. */
  readonly runnerId: string
  /** Its own name, as it last said. */
  readonly name: string
  /** The short word it goes by here. */
  readonly word: string
  readonly reach: LinkReach
  readonly createdAt: number
  /** This exact credential was paired over the dialler's verified TLS connection. */
  readonly securePair?: true
  /**
   * When the person removed it here, while the other runner is yet to be told to forget it
   * too (`link.drop`): no longer a machine, it goes by its runner id meanwhile.
   */
  readonly removedAt?: number
}

type LinkRow = {
  readonly runnerId: string
  readonly name: string
  readonly word: string
  readonly url: string | null
  readonly outbound: string | null
  readonly keyId: string | null
  readonly secretHash: Uint8Array | null
  readonly createdAt: number
  readonly removedAt: number | null
  readonly securePair: number
}

const linkOf = (row: LinkRow): LinkRecord => ({
  runnerId: row.runnerId,
  name: row.name,
  word: row.word,
  reach:
    row.url !== null && row.outbound !== null
      ? { dials: true, url: row.url, outbound: row.outbound }
      : { dials: false, keyId: row.keyId!, secretHash: row.secretHash! },
  createdAt: row.createdAt,
  ...(row.securePair === 1 && { securePair: true }),
  ...(row.removedAt !== null && { removedAt: row.removedAt }),
})

// Each column of a reach, the other side's null.
const columns = (reach: LinkReach) =>
  reach.dials
    ? { url: reach.url, outbound: reach.outbound, keyId: null, secretHash: null }
    : { url: null, outbound: null, keyId: reach.keyId, secretHash: reach.secretHash }

/** The links table, over the store's queries. */
export class LinkRecords {
  constructor(private readonly queries: Queries) {}

  /** Keeps a new link. A runner already linked, or a word taken, throws. */
  add(link: LinkRecord): void {
    const { url, outbound, keyId, secretHash } = columns(link.reach)
    void this.queries.run`
      INSERT INTO links (runner_id, name, word, url, outbound, key_id, secret_hash, created_at, secure_pair)
      VALUES (${link.runnerId}, ${link.name}, ${link.word}, ${url}, ${outbound}, ${keyId},
        ${secretHash}, ${link.createdAt}, ${link.securePair === true ? 1 : 0})`
  }

  /** The link to `runnerId`. */
  find(runnerId: string): LinkRecord | undefined {
    const row = this.queries.get`
      SELECT runner_id AS runnerId, name, word, url, outbound, key_id AS keyId,
        secret_hash AS secretHash, created_at AS createdAt, removed_at AS removedAt,
        secure_pair AS securePair
      FROM links WHERE runner_id = ${runnerId}` as LinkRow | undefined
    return row && linkOf(row)
  }

  /** The link whose runner dials here with the credential of id `keyId`. */
  byKey(keyId: string): LinkRecord | undefined {
    const row = this.queries.get`
      SELECT runner_id AS runnerId, name, word, url, outbound, key_id AS keyId,
        secret_hash AS secretHash, created_at AS createdAt, removed_at AS removedAt,
        secure_pair AS securePair
      FROM links WHERE key_id = ${keyId}` as LinkRow | undefined
    return row && linkOf(row)
  }

  /** Every link, oldest first. */
  all(): LinkRecord[] {
    const rows = this.queries.all`
      SELECT runner_id AS runnerId, name, word, url, outbound, key_id AS keyId,
        secret_hash AS secretHash, created_at AS createdAt, removed_at AS removedAt,
        secure_pair AS securePair
      FROM links ORDER BY created_at, rowid` as LinkRow[]
    return rows.map(linkOf)
  }

  /** The words links go by here, as a new one's must differ. */
  words(): Set<string> {
    const rows = this.queries.all`SELECT word FROM links` as { word: string }[]
    return new Set(rows.map(({ word }) => word))
  }

  /** Gives the link a new way to reach, as pairing again does; whether there was one. */
  reach(runnerId: string, reach: LinkReach, securePair = false): boolean {
    const { url, outbound, keyId, secretHash } = columns(reach)
    const { changes } = this.queries.run`
      UPDATE links SET url = ${url}, outbound = ${outbound}, key_id = ${keyId},
        secret_hash = ${secretHash}, secure_pair = ${securePair ? 1 : 0}
      WHERE runner_id = ${runnerId}`
    return Number(changes) > 0
  }

  /** Keeps where a runner this one dials is now reached, its credential the same. */
  moved(runnerId: string, url: string): boolean {
    const { changes } = this.queries.run`
      UPDATE links SET url = ${url} WHERE runner_id = ${runnerId} AND url IS NOT NULL`
    return Number(changes) > 0
  }

  /** Missing or plaintext dial evidence permanently disqualifies this credential. */
  insecure(runnerId: string): void {
    void this.queries.run`UPDATE links SET secure_pair = 0 WHERE runner_id = ${runnerId}`
  }

  /** Keeps the name the other runner gave of itself; whether the link was there. */
  named(runnerId: string, name: string): boolean {
    const { changes } = this.queries.run`
      UPDATE links SET name = ${name} WHERE runner_id = ${runnerId}`
    return Number(changes) > 0
  }

  /** Changes the word a link goes by here. A word another link has throws. */
  rename(runnerId: string, word: string): boolean {
    const { changes } = this.queries.run`
      UPDATE links SET word = ${word} WHERE runner_id = ${runnerId}`
    return Number(changes) > 0
  }

  /** The roster the linked runner last told this one, as kept (JSON); null for none yet. */
  roster(runnerId: string): string | null {
    const row = this.queries.get`SELECT roster FROM links WHERE runner_id = ${runnerId}` as
      | { roster: string | null }
      | undefined
    return row?.roster ?? null
  }

  /** Keeps the roster the linked runner told this one, as JSON. */
  keepRoster(runnerId: string, roster: string): void {
    void this.queries.run`UPDATE links SET roster = ${roster} WHERE runner_id = ${runnerId}`
  }

  /** The devices revoked here whose revoke is yet to reach the linked runner, by id. */
  revokes(runnerId: string): string[] {
    const row = this.queries.get`SELECT revokes FROM links WHERE runner_id = ${runnerId}` as
      | { revokes: string | null }
      | undefined
    if (row?.revokes == null) return []
    try {
      const ids: unknown = JSON.parse(row.revokes)
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []
    } catch {
      return []
    }
  }

  /** Keeps the revokes yet to reach the linked runner; none forgets them. */
  keepRevokes(runnerId: string, ids: readonly string[]): void {
    const kept = ids.length === 0 ? null : JSON.stringify(ids)
    void this.queries.run`UPDATE links SET revokes = ${kept} WHERE runner_id = ${runnerId}`
  }

  /**
   * Keeps the link as removed at `at`, until the other runner is told: it goes by its runner id
   * meanwhile, which frees its word, and forgets the roster it heard.
   */
  leave(runnerId: string, at: number): boolean {
    const { changes } = this.queries.run`
      UPDATE links SET removed_at = ${at}, word = runner_id, roster = NULL
      WHERE runner_id = ${runnerId} AND removed_at IS NULL`
    return Number(changes) > 0
  }

  /** A removed link made again, before the other runner was told: a machine again, as `word`. */
  relink(runnerId: string, word: string): boolean {
    const { changes } = this.queries.run`
      UPDATE links SET removed_at = NULL, word = ${word} WHERE runner_id = ${runnerId}`
    return Number(changes) > 0
  }

  /** Deletes the link: a link made again is a new row. Whether there was one. */
  remove(runnerId: string): boolean {
    const { changes } = this.queries.run`DELETE FROM links WHERE runner_id = ${runnerId}`
    return Number(changes) > 0
  }
}
