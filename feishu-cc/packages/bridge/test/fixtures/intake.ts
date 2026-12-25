// The intake the `feishu` fixture plugin gives each of its generations (src/plugins/feishu/plugin.ts, `MakeIntake`):
// the plugin's own (its messages, ticket 30), with one event type more, PROBE, whose inlet calls a read action of the
// core through the generation's ctx, as the plugin's own inlets hand events to the core, and records what it was
// handed, through which generation (its App ID) and with which moment. A generation the kernel disposed is refused that
// call (STALE), and the inlet throws before it records. `onAbort` runs when a generation's setup signal aborts, its
// disposal begun, while its connections are still open. It keeps the parts the latest generation's intake was given
// (`parts`), so that a test asks them as the intake would. One per test file, as a module is; each test resets it
// first.

import { inbound } from '../../src/host/contract.ts'
import {
  type FeishuCtx,
  type FeishuEvent,
  feishuIntake,
  type Intake,
  type IntakeParts,
  type MakeIntake,
} from '../../src/plugins/feishu/plugin.ts'

/** The type of the event the probe takes. */
export const PROBE = 'probe.event'

/** An event a generation's inlet was handed. */
export interface Handed {
  /** The App ID of the generation. */
  readonly appId: string
  readonly connectedAt: number
  readonly event: FeishuEvent
}

export class Probe {
  /** The events handed over, in order. */
  readonly handed: Handed[] = []
  /** Run, with the generation's App ID, once a generation's setup signal aborts. */
  onAbort: ((appId: string) => void) | undefined = undefined
  /** The parts the latest generation's intake was given; none before the first. */
  parts: IntakeParts | undefined = undefined

  /** Forgets what was handed and the parts, and runs nothing on abort. */
  reset(): void {
    this.handed.length = 0
    this.onAbort = undefined
    this.parts = undefined
  }

  /** The intake of the generations of the App ID `appId`. */
  intake(appId: string): MakeIntake {
    return (ctx, parts) => {
      ctx.signal.addEventListener('abort', () => {
        this.onAbort?.(appId)
      })
      this.parts = parts
      const own: Intake = feishuIntake(ctx, parts)
      return {
        events: { ...own.events, [PROBE]: (event, connectedAt) => this.hand(ctx, appId, event, connectedAt) },
        cardAction: own.cardAction,
      }
    }
  }

  /** Reads an inbound message through the kernel, as an inlet reaches the core, and records `event` once it could. */
  private hand(ctx: FeishuCtx, appId: string, event: FeishuEvent, connectedAt: number): Promise<void> {
    ctx.use(inbound).get('om_probe')
    this.handed.push({ appId, connectedAt, event })
    return Promise.resolve()
  }
}

export const probe = new Probe()
