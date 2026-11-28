import type { db } from "@/db"

export type Db = typeof db
/** A Drizzle transaction handle of the app database. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0]
/** Either the app db or a transaction. */
export type Executor = Db | Tx

/** Runs `fn` in `tx` when given, else in a new transaction. */
export async function inTransaction<T>(database: Db, tx: Tx | undefined, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (tx) return fn(tx)
  return database.transaction(fn)
}
