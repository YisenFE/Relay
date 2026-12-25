// What the status fixtures (status-plugins/) share with test/status.test.ts: the core's services as the fake agent
// reaches them through the kernel, set by each of its setups, so the latest bridge's; and the hook two of them tap on
// one key, so that the check after loading disables both.

import { hook } from '@excitedjs/dreamux-kernel'
import type { BindingsService, InboundService, SessionsService, TakeoverService } from '../../src/host/contract.ts'

/** The agent kind the fake agent taps `agent.adapter` for. */
export const STATUS_AGENT = 'status-agent'

/** The core's services, as the fake agent got them in its setup. */
export interface Reached {
  readonly sessions: SessionsService
  readonly bindings: BindingsService
  readonly takeover: TakeoverService
  readonly inbound: InboundService
}

export const reached: { via: Reached | undefined } = { via: undefined }

/** The keyed hook hub publishes; left and right both tap it on the key `home`. */
export const hubRoute = hook.first<[path: string], string>('status-hub/route', { keyed: true })
