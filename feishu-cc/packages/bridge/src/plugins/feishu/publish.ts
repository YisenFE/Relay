// How the `feishu` plugin calls the observation hooks it publishes (spec §5.4: feishu.connection, feishu.inbound): a
// publisher bounds its own calls, as the dispatch queue bounds the host's (spec §5.2 "调用约定"), on the plugin's clock,
// since the kernel's own timeout runs on Node's, which a fake clock does not move; and nothing a subscriber does, nor
// the kernel refusing the call, reaches whoever published: it is logged.

import { KernelError } from '@excitedjs/dreamux-kernel'
import type { Clock, PluginLog } from '../../host/contract.ts'

/** How long one call of a hook the plugin publishes may take before the plugin goes on without it. */
export const PUBLISH_LIMIT_MS = 10_000

/** The line a call that failed is logged as, at warn: its event, and what it was about. */
export interface Failed {
  readonly event: string
  readonly detail: Readonly<Record<string, unknown>>
}

/**
 * Makes the call of the hook `hook` that `call` makes with the signal it is given: aborted with the kernel's TIMEOUT
 * once PUBLISH_LIMIT_MS have passed on `clock`. A call that rejects, or that the kernel refuses at once, is logged as
 * `failed` says, with its error; it never rejects.
 */
export async function published(
  clock: Clock,
  log: PluginLog,
  hook: string,
  call: (signal: AbortSignal) => Promise<unknown>,
  failed: Failed,
): Promise<void> {
  const controller = new AbortController()
  const cancel = clock.setTimeout(() => {
    const frame = { plugin: 'feishu', hook, scope: 'root', phase: 'call' } as const
    controller.abort(new KernelError('TIMEOUT', `${hook} timed out after ${String(PUBLISH_LIMIT_MS)}ms`, frame))
  }, PUBLISH_LIMIT_MS)
  try {
    await call(controller.signal)
  } catch (error) {
    log.write('warn', failed.event, { error, detail: failed.detail })
  } finally {
    cancel()
  }
}
