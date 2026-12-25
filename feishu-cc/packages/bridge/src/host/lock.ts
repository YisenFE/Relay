// The single-instance lock (spec §3.4, "只有一个"): an exclusive transaction on run/lock.db, held until the process
// ends. However the holder ends, SIGKILL included, the lock goes with it, so there is never a stale lock to judge.

import { DatabaseSync } from 'node:sqlite'
import { SQLITE_BUSY, sqliteCode } from '../core/store.ts'

/** Takes the lock and holds it; undefined when another process (or another connection of this one) holds it. */
export function acquireLock(path: string): DatabaseSync | undefined {
  const db = new DatabaseSync(path)
  try {
    db.exec('BEGIN EXCLUSIVE')
    return db
  } catch (error) {
    db.close()
    if (sqliteCode(error) === SQLITE_BUSY) return undefined
    throw error
  }
}

export function releaseLock(db: DatabaseSync): void {
  db.exec('ROLLBACK')
  db.close()
}
