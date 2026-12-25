// The host's hooks the core calls and waits for (spec §5.2 "调用约定", §5.4 "拦截", "分派"), never through the dispatch
// queue: interception, bounded by the same limit as an observation call on the host's clock (spec §5.5 item 12), and the
// keyed dispatch hooks, whose outcome the caller gets back whatever the handler did. Both are called on the root
// (src/core/parts.ts, HookCaller).

import { KernelError } from '@excitedjs/dreamux-kernel'
import type { Clock } from '../host/clock.ts'
import { DISPATCH_LIMIT_MS } from '../host/dispatch.ts'
import type { Log } from '../host/log.ts'
import type { Dispatched } from './model.ts'

/**
 * How long `inbound.rewrite` may take: the `inbound` plugin downloads a message's attachments in it, each given 60
 * seconds by the open API port, with a retry's wait to spare (plan M7 item 3).
 */
export const REWRITE_LIMIT_MS = 70_000

/** How long a call of the hook `hook` the core waits for may take. */
export function limitOf(hook: string): number {
  return hook === 'inbound.rewrite' ? REWRITE_LIMIT_MS : DISPATCH_LIMIT_MS
}

/**
 * Makes the call of the hook `hook` that `call` makes with the signal it is given, and resolves to what it gives,
 * bounded by the hook's limit (`limitOf`) on the host's clock: at the limit the signal aborts with the kernel's TIMEOUT, which the
 * kernel then rejects the call with, blamed on the plugin handling it, as for its own timeout (whose timer is Node's,
 * which a fake clock does not move). Rejects as the call does: a handler that throws (HANDLER), or the call aborted
 * otherwise (ABORTED, as when a reload retires the plugin handling it past the drain).
 */
export async function bounded<T>(clock: Clock, hook: string, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const limitMs = limitOf(hook)
  const cancel = clock.setTimeout(() => {
    const message = `${hook} timed out after ${String(limitMs)}ms`
    controller.abort(new KernelError('TIMEOUT', message, { hook, scope: 'root', phase: 'call' }))
  }, limitMs)
  try {
    return await call(controller.signal)
  } finally {
    cancel()
  }
}

/**
 * Makes the call `call` of the keyed dispatch hook `hook` by `key` (spec §5.4 "分派") and resolves to what came of it,
 * never rejecting: handled, with what the handler returned; unhandled, when no handler taps `key` or the one that does
 * returned nothing; or failed, with the error the call rejected with, logged. A handler's error so reaches its caller
 * as a result: it is no unhandled rejection, which the fault boundary would count (spec §5.2 "故障边界").
 */
export async function dispatchKeyed<R>(
  log: Pick<Log, 'write'>,
  hook: string,
  key: string,
  call: () => Promise<R | undefined>,
): Promise<Dispatched<R>> {
  try {
    const result = await call()
    return result === undefined ? { outcome: 'unhandled' } : { outcome: 'handled', result }
  } catch (error) {
    log.write('error', 'core.dispatch-failed', { error, detail: { hook, key } })
    return { outcome: 'failed', error }
  }
}
