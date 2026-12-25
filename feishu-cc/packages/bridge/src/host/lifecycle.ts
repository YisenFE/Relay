// The host's lifecycle queue (spec §5.2, the table's "生命周期操作" row): the kernel's use, enable and disable are called
// only from items of this one queue, by the configuration driver and the fault boundary (ticket 31), one item at a
// time. Each item runs in an AsyncResource made when the bridge starts, so that it carries none of the context of
// whatever asked for it: a lifecycle operation asked for from inside a handler of another (a timer a setup() started,
// a write made in a setup()) would otherwise be refused by the kernel as REENTRANT (prototype B, R4).

import { AsyncResource } from 'node:async_hooks'

export class LifecycleQueue {
  private readonly resource: AsyncResource
  private readonly fault: (error: unknown) => void
  /** The last item queued, settled once it has run; never rejects. */
  private tail: Promise<boolean>

  /** `fault` hears what an item threw: a fault of the host, never of a plugin, which the kernel isolates. */
  constructor(fault: (error: unknown) => void) {
    this.resource = new AsyncResource('feishu-cc.lifecycle')
    this.fault = fault
    this.tail = Promise.resolve(true)
  }

  /**
   * Queues `item` behind every item queued before it; it never starts before this call returns. Resolves to whether it
   * ran without throwing; what it threw goes to the fault port.
   */
  run(item: () => Promise<void>): Promise<boolean> {
    const done = this.tail
      .then(async () => this.resource.runInAsyncScope(item))
      .then(succeeded, (error: unknown) => {
        this.fault(error)
        return false
      })
    this.tail = done
    return done
  }

  /** Resolves once the queue is empty, items queued while it waits included. */
  async idle(): Promise<void> {
    let seen: Promise<boolean>
    do {
      seen = this.tail
      await seen
    } while (seen !== this.tail)
  }
}

function succeeded(): boolean {
  return true
}
