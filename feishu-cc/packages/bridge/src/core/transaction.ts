// The core's transaction (spec §4.3, "`core` 的事务"): synchronous, on the state store's one connection, so that what
// a plugin writes to its store and what the core's actions write commit or roll back together.

import type { DatabaseSync } from 'node:sqlite'

/** Why a transaction whose function returned a Promise was rolled back. */
export const ASYNC_REFUSED =
  'transaction(fn) takes a synchronous fn: it returned a Promise, and what it wrote is rolled back'

/**
 * Runs `fn` in a transaction on `db` and returns what it returned. When `fn` throws, everything it wrote is rolled
 * back and the error is thrown on. When it returns a Promise (a thenable), what it wrote before returning is rolled
 * back and a TypeError is thrown: what it writes after its first `await` runs outside any transaction and cannot be
 * stopped from here.
 *
 * Called inside another transaction (one is open on `db`), it runs in a savepoint: its failure rolls back only what it
 * wrote, and the outer one decides about the rest. SQLite takes the latest savepoint of a name, so one name serves
 * every depth.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  const nested = db.isTransaction
  db.exec(nested ? 'SAVEPOINT nested' : 'BEGIN IMMEDIATE')
  try {
    const result = fn()
    if (isThenable(result)) throw new TypeError(ASYNC_REFUSED)
    db.exec(nested ? 'RELEASE nested' : 'COMMIT')
    return result
  } catch (error) {
    // SQLite may have rolled the whole transaction back by itself (a full disk, say); then there is nothing to undo.
    if (db.isTransaction) db.exec(nested ? 'ROLLBACK TO nested; RELEASE nested' : 'ROLLBACK')
    throw error
  }
}

function isThenable(value: unknown): boolean {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false
  return 'then' in value && typeof value.then === 'function'
}
