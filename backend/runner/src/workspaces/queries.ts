import type { DatabaseSync, SQLTagStore, StatementSync } from "node:sqlite"

/** The store's queries, written as `sql` templates the way node:sqlite's tag store takes them. */
export type Queries = Pick<SQLTagStore, "all" | "get" | "run"> & {
  /** Run an outer synchronous transaction with power-loss durable commits. */
  durable<T>(work: () => T): T
}

/**
 * Queries over `database`, each prepared the first time it runs and kept. Not node:sqlite's
 * createTagStore: on Node 24, the Node the runner ships on, the statements a tag store keeps
 * outlive close(), so the database, its log and its index stay open until the process ends
 * (and on Windows can't be removed). Statements from prepare() go with their database. A query
 * is one place in the code, so what is kept stays bounded without evicting any.
 */
export const queries = (database: DatabaseSync): Queries => {
  const statements = new Map<string, StatementSync>()
  let synchronous: StatementSync | undefined
  const statement = (strings: TemplateStringsArray): StatementSync => {
    const sql = strings.join("?")
    let prepared = statements.get(sql)
    if (!prepared) {
      prepared = database.prepare(sql)
      statements.set(sql, prepared)
    }
    return prepared
  }
  return {
    durable: (work) => {
      // SQLite cannot change synchronous inside a transaction. Refuse an external
      // transaction rather than acknowledge pool state committed with NORMAL sync.
      if (database.isTransaction)
        throw new Error("A durable pool transaction must be the outer transaction.")
      const previous = (synchronous ??= database.prepare("PRAGMA synchronous")).get()!
        .synchronous as number
      if (previous < 2) database.exec("PRAGMA synchronous = FULL")
      try {
        return work()
      } finally {
        if (previous < 2) database.exec(`PRAGMA synchronous = ${previous}`)
      }
    },
    all: (strings, ...values) => statement(strings).all(...values),
    get: (strings, ...values) => statement(strings).get(...values),
    run: (strings, ...values) => statement(strings).run(...values),
  }
}
