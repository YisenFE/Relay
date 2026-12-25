// What the pairing fixture's stand-in for the `feishu` plugin (pair-plugins/feishu) shares with the tests: what each of
// its setups reports, or the error it fails with, and the report port of its latest object, through which a test has
// it report something else. POST /admin/pair issues a code only while the plugin named `feishu` runs, and says how its
// connection stands when it is not connected (spec §16.3 "配对"). Reset by each pairing world.

import type { PluginReport } from '../../src/host/contract.ts'

/** What the real plugin reports once connected (spec §8.1 "连接状态"). */
export const CONNECTED: PluginReport = {
  message: '飞书连接：连着，09:00:00 连上',
  state: 'connected',
  at: '2026-12-09T08:00:00.000Z',
}

/** What the stand-in's timer throws (`breaker`), so that the fault boundary pauses it. */
export const BROKE = 'the stand-in broke'

export class PairFeishu {
  /** What each setup reports; nothing when undefined. */
  report: PluginReport | undefined = CONNECTED
  /** When set, the error each setup fails with, as the real plugin's does when it cannot read its secret. */
  fails: string | undefined = undefined
  /** Whether its factory throws, so that the plugin is never built. */
  unbuildable = false
  /** Whether its setup taps power.event, which no plugin publishes, so that the kernel has it degraded. */
  degraded = false
  /** The report port of the latest object. */
  tell: ((detail: PluginReport) => void) | undefined = undefined
  /** Sets a timer of the latest object on the bridge's clock, due at once, that throws BROKE from its own code. */
  breaker: (() => void) | undefined = undefined
  /** When set, what each object's dispose() waits for, so that the kernel settles its disable only once it resolves. */
  disposing: Promise<void> | undefined = undefined

  /** Connected, and failing nothing. */
  reset(): void {
    this.report = CONNECTED
    this.fails = undefined
    this.unbuildable = false
    this.degraded = false
    this.tell = undefined
    this.breaker = undefined
    this.disposing = undefined
  }
}

export const pairFeishu = new PairFeishu()
