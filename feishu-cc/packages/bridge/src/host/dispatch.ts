// The dispatch queue (spec §5.2 "调用约定", §2 "分发队列"): the host hands it an observation event and it sends it to
// the plugins. It sends only the host's own observation hooks: a plugin's are called by the plugin that publishes them,
// and the kernel refuses the host a call of one (NOT_OWNER). Each session has a serial queue of its own and the root
// another: an event is sent once the one before it on its queue has been handled or has run out of time, and queues do
// not wait for each other. An event for a session is sent on that session's scope, which the queue opens first when it
// is not open (spec §5.3 "开": opened when the host first sends an event there).
//
// Each call is bounded by DISPATCH_LIMIT_MS on the host's clock; the queue goes on to the next event then, while the
// handler that ran out of time may still run (prototype A, Q3; spec §5.5 item 9). Every result is caught: a call the
// kernel rejects, as one aborted by a plugin's upgrade (prototype A, Q4) or one that ran out of time, would otherwise be
// a process-level unhandled rejection, and neither reaches the kernel's onError; the queue records it in the recent
// problems itself. The calls run in an AsyncResource made when the bridge starts, so that a handler carries none of
// the context of whatever posted the event: one posted from inside a setup() would otherwise reach handlers inside
// that use(), and a lifecycle operation they asked for would be refused as REENTRANT (prototype A, Q3).
//
// An upgrade switches what a call reaches when it commits: the kernel takes the taps when a call starts, so an event
// sent before the commit reaches the old version and one sent after it the new one (prototype A, Q4).

import type { AsyncResource } from 'node:async_hooks'
import { type CallArgs, KernelError } from '@excitedjs/dreamux-kernel'
import type { Clock } from './clock.ts'
import { OBSERVED_AT, type Observed, type ObservedId } from './hooks.ts'
import type { Problems } from './problems.ts'
import type { HostScope, SessionScopes } from './session-scopes.ts'

/** How long one call of an observation hook may take before the queue goes on (spec §5.2 "调用约定"). */
export const DISPATCH_LIMIT_MS = 10_000

/** Where an event is sent: the root, or a session's scope. */
export type Where = 'root' | { readonly session: string }

export interface DispatchParts {
  readonly root: HostScope
  readonly scopes: SessionScopes
  readonly problems: Problems
  readonly clock: Clock
  /** Made when the bridge starts, outside any lifecycle operation. */
  readonly resource: AsyncResource
  /** Hears an error that is not the kernel's: a fault of the host's own (the bridge logs it and exits 1). */
  fault(error: unknown): void
}

/** One call of a hook on a scope, given the signal that bounds it. */
type Call = (scope: HostScope, signal: AbortSignal) => Promise<unknown>

export class Dispatch {
  private readonly parts: DispatchParts
  /** The last event queued on the root, settled once it was sent; never rejects. */
  private rootTail: Promise<void>
  /** The same by session, dropped once nothing waits behind it. */
  private readonly tails: Map<string, Promise<void>>
  /** Every event queued and not sent yet. */
  private readonly pending: Set<Promise<void>>
  /** The signals of the calls in flight, which stopping aborts. */
  private readonly inFlight: Set<AbortController>
  /** Set when the bridge stops: what was in flight is aborted, and no refusal is recorded any more. */
  private closed: boolean

  constructor(parts: DispatchParts) {
    this.parts = parts
    this.rootTail = Promise.resolve()
    this.tails = new Map()
    this.pending = new Set()
    this.inFlight = new Set()
    this.closed = false
  }

  /**
   * Queues a call of the host's observation hook `hook` with `args` on `where`: the root, or the session's scope, as
   * OBSERVED_AT says for that hook. It is sent after every event queued on the same queue before it, never before
   * this call returns. Any other hook, or the wrong scope for this one, is a fault of the host: thrown at once.
   */
  emit<H extends Observed>(hook: H, where: Where, ...args: CallArgs<H>): void {
    const id = checked(hook.id, where)
    void this.enqueue(where, async () =>
      this.send(id, where, (scope, signal) => scope.call(hook.with({ signal }), ...args)),
    )
  }

  /**
   * Once every event queued on the session's queue so far has been sent, runs `then`, unless more were queued behind
   * them meanwhile: so `then` runs only while the session's queue is empty (spec §5.3 "关": the session's dispatch queue
   * is empty), and a later event, which opens the session's scope again, waits for it. Nothing runs once the bridge is
   * stopping. A rejection of the kernel's is dropped; anything else `then` throws is a fault of the host.
   */
  whenDrained(session: string, then: () => Promise<void>): void {
    const self: { item?: Promise<void> } = {}
    self.item = this.enqueue({ session }, async () => {
      if (this.closed || this.tails.get(session) !== self.item) return
      try {
        await then()
      } catch (error) {
        if (!(error instanceof KernelError)) this.parts.fault(error)
      }
    })
  }

  /** Resolves once every queue is empty, events queued while it waits included. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending)
  }

  /**
   * The bridge is stopping, and closes the kernel's root right after: the calls in flight are aborted, so that it need
   * not wait for the kernel's drain, and neither they nor what is sent after (refused, as the root is closed) are
   * recorded.
   */
  close(): void {
    this.closed = true
    for (const controller of this.inFlight) controller.abort(new Error('the bridge is stopping'))
  }

  /**
   * Queues `run` on the queue of `where`, behind what is queued there, and tracks it until it ran; returns the promise
   * that settles then, which never rejects.
   */
  private enqueue(where: Where, run: () => Promise<void>): Promise<void> {
    let item: Promise<void>
    if (where === 'root') {
      item = this.queued(this.rootTail, run)
      this.rootTail = item
    } else {
      item = this.queued(this.tails.get(where.session) ?? Promise.resolve(), run)
      this.tails.set(where.session, item)
    }
    this.pending.add(item)
    void item.then(() => {
      this.pending.delete(item)
      if (where !== 'root' && this.tails.get(where.session) === item) this.tails.delete(where.session)
    })
    return item
  }

  /** `send` queued behind `tail`, run in the queue's AsyncResource; the promise returned settles once it ran, never rejects. */
  private queued(tail: Promise<void>, send: () => Promise<void>): Promise<void> {
    return tail.then(async () => this.parts.resource.runInAsyncScope(send))
  }

  /**
   * Sends one event of `hook`: on its scope, opened first for a session, with a signal the host's clock aborts with
   * TIMEOUT after DISPATCH_LIMIT_MS. A rejection is recorded, unless the bridge is stopping: what is sent then is
   * refused at once, as the kernel's root is closing (SCOPE_CLOSED).
   */
  private async send(hook: ObservedId, where: Where, call: Call): Promise<void> {
    const controller = new AbortController()
    this.inFlight.add(controller)
    try {
      const scope = where === 'root' ? this.parts.root : await this.parts.scopes.open(where.session)
      const cancel = this.limit(hook, where, controller)
      try {
        await call(scope, controller.signal)
      } finally {
        cancel()
      }
    } catch (error) {
      // The kernel rejects with its own errors only: anything else is a fault of the host.
      if (!(error instanceof KernelError)) this.parts.fault(error)
      else if (!this.closed) this.refused(hook, where, error)
    } finally {
      this.inFlight.delete(controller)
    }
  }

  /**
   * Starts the limit of one call, once its scope is open, so that a slow open does not count against the handlers: the
   * host's clock aborts `controller` with the kernel's TIMEOUT after DISPATCH_LIMIT_MS. Returns what cancels it.
   */
  private limit(hook: ObservedId, where: Where, controller: AbortController): () => void {
    return this.parts.clock.setTimeout(() => {
      const scope = where === 'root' ? 'root' : `root/session:${where.session}`
      controller.abort(
        new KernelError('TIMEOUT', `${hook} timed out after ${String(DISPATCH_LIMIT_MS)}ms`, {
          hook,
          scope,
          phase: 'call',
        }),
      )
    }, DISPATCH_LIMIT_MS)
  }

  /** Records a call the kernel refused, or that ran out of time, in the recent problems; it is no host notice. */
  private refused(hook: ObservedId, where: Where, error: KernelError): void {
    const { code, plugin } = error
    const by = plugin === undefined ? '' : `，插件 ${plugin} 在处理`
    const what =
      code === 'TIMEOUT'
        ? `超过 ${String(DISPATCH_LIMIT_MS / 1000)} 秒没有处理完${by}；接着发下一个`
        : `被拒绝（${code}${by}）：${error.message}`
    const scope = where === 'root' ? 'root' : where.session
    this.parts.problems.record('dispatch.refused', `观察钩子 ${hook} 在 ${scopeText(where)} 上的一次调用${what}`, {
      hook,
      scope,
      plugin: plugin ?? null,
      code,
    })
  }
}

/** Where an event is sent, in words the user reads. */
function scopeText(where: Where): string {
  return where === 'root' ? 'root' : `会话 ${where.session} 的作用域`
}

/** `id` as one of the host's observation hooks; throws unless it is one and `where` is a scope it is called on. */
function checked(id: string, where: Where): ObservedId {
  if (!isObserved(id)) throw new TypeError(`the dispatch queue sends only the host's observation hooks, not ${id}`)
  const at = OBSERVED_AT[id]
  const given = where === 'root' ? 'root' : 'session'
  if (at !== 'either' && at !== given)
    throw new TypeError(`${id} is called on the ${at} scope, not on the ${given} scope`)
  return id
}

function isObserved(id: string): id is ObservedId {
  return Object.hasOwn(OBSERVED_AT, id)
}
