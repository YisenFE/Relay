// The core's writes and what follows them (spec §4.3 "`core` 的事务", brief seam 1 "事件出口"): every action writes in
// a transaction on the store's one connection, and the events it raises reach the outlet only once the outermost
// transaction commits. A core action called inside a plugin's `transaction(fn)` runs in a savepoint, so its events
// wait for the plugin's commit, and go with its rollback. So do its effects: what a synchronous action starts once its
// change is committed, such as telling the agent adapter that what it may list changed.

import type { DatabaseSync } from 'node:sqlite'
import type { CoreEvent } from './model.ts'
import { transaction } from './transaction.ts'

/**
 * Where the events of a commit go, in the order they were raised: the host's dispatch queue (src/host/core-events.ts),
 * a collector in the core's tests.
 */
export type Outlet = (events: readonly CoreEvent[]) => void

export class Commits {
  private readonly db: DatabaseSync
  private readonly outlet: Outlet
  /** Told of what the outlet or an effect threw: the change is committed, so the caller is not. */
  private readonly fault: (error: unknown) => void
  /** The events raised by the transactions open now, oldest first. */
  private readonly pending: CoreEvent[] = []
  /** The effects the transactions open now asked for, oldest first. */
  private readonly effects: (() => void)[] = []

  constructor(db: DatabaseSync, outlet: Outlet, fault: (error: unknown) => void) {
    this.db = db
    this.outlet = outlet
    this.fault = fault
  }

  /**
   * Runs `fn` in a transaction (a savepoint inside another), as `transaction` does. When it throws, the events it
   * raised and the effects it asked for are dropped with its writes; when the outermost transaction commits, the
   * events of all of it go to the outlet, after the commit, and then its effects run, in order. The outlet or an effect
   * that throws holds back none of the others, and the caller, whose change is committed, gets its result: what was
   * thrown goes to `fault`.
   */
  run<T>(fn: () => T): T {
    const raised = this.pending.length
    const asked = this.effects.length
    const outermost = !this.db.isTransaction
    let result: T
    try {
      result = transaction(this.db, fn)
    } catch (error) {
      this.pending.length = raised
      this.effects.length = asked
      throw error
    }
    if (outermost) this.flush()
    return result
  }

  /** Raises `event` in the transaction open now; it reaches the outlet when that commits. */
  raise(event: CoreEvent): void {
    this.pending.push(event)
  }

  /** Runs `effect` once the transaction open now commits, after its events; never when it rolls back. */
  after(effect: () => void): void {
    this.effects.push(effect)
  }

  private flush(): void {
    const events = this.pending.splice(0)
    const effects = this.effects.splice(0)
    if (events.length > 0)
      this.guarded(() => {
        this.outlet(events)
      })
    for (const effect of effects) this.guarded(effect)
  }

  /** Runs `fn`, what it throws going to `fault`. */
  private guarded(fn: () => void): void {
    try {
      fn()
    } catch (error) {
      this.fault(error)
    }
  }
}
