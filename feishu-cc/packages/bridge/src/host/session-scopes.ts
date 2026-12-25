// Opening and closing session scopes (spec §5.3): a port of the host's, which the core uses to open a session's scope
// and close it again (when, the core decides: src/core/scopes.ts, src/host/core-events.ts); the dispatch queue opens
// one before it sends an event there. Plugins get no way to open or close a scope: the kernel gives them none, and this
// port is the host's own.
//
// A session scope is named by its session's ID, and the kernel refuses a second open of a name while the first is open
// or still opening (CONFLICT; spec §5.3). So every open and close of one session waits for the one before it: an open
// finds the scope the one before opened and gives it back, and a close after it closes that scope. A scope closed is
// opened again by the next open, and the plugins build their fragments in it afresh (prototype A, Q7).

import type { Scope } from '@excitedjs/dreamux-kernel'
import type { host } from './contract.ts'
import { session } from './hooks.ts'

/** A scope of the host's kernel. */
export type HostScope = Scope<typeof host.members>

export class SessionScopes {
  private readonly root: HostScope
  /** The open scopes, by session. */
  private readonly scopes = new Map<string, HostScope>()
  /** By session, the last open or close asked for, settled once it has run; dropped once nothing waits behind it. */
  private readonly turns = new Map<string, Promise<void>>()

  constructor(root: HostScope) {
    this.root = root
  }

  /**
   * The scope of the session `id`, opened when it is not open; once the opens and closes of it asked for before have
   * run. Rejects as the kernel's open does: SCOPE_CLOSED once the bridge is stopping.
   */
  open(id: string): Promise<HostScope> {
    return this.turn(id, async () => this.opened(id))
  }

  /** Closes the scope of the session `id`, if it is open, once the opens and closes of it asked for before have run. */
  close(id: string): Promise<void> {
    return this.turn(id, async () => this.closed(id))
  }

  private async opened(id: string): Promise<HostScope> {
    const known = this.scopes.get(id)
    if (known !== undefined) return known
    const opened = await this.root.open(session, { id }, id)
    this.scopes.set(id, opened)
    return opened
  }

  private async closed(id: string): Promise<void> {
    const known = this.scopes.get(id)
    if (known === undefined) return
    this.scopes.delete(id)
    await known.close()
  }

  /** Runs `op` once every open and close of the session `id` asked for before has run. */
  private turn<T>(id: string, op: () => Promise<T>): Promise<T> {
    const before = this.turns.get(id) ?? Promise.resolve()
    const result = before.then(op)
    const settled = result.then(nothing, nothing)
    this.turns.set(id, settled)
    void settled.then(() => {
      if (this.turns.get(id) === settled) this.turns.delete(id)
    })
    return result
  }
}

function nothing(): void {
  // Only that it settled matters.
}
