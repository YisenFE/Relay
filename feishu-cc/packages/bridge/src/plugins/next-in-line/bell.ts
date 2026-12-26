// Whether the phone is to ring for the queue (spec §12.3): is the person away from the computer, for sure, and did it
// ring since they left. The plugin's store holds when it last did: from here (`rung`), and for a session taken over, whose
// every answer rings in its own topic (`heard`). A time away is told by when the computer was last touched.

import type { AwayAfter } from '../../host/config-schema.ts'
import type { Clock, PluginLog, Store } from '../../host/contract.ts'
import { awaySince, type Presence } from './stops.ts'

const RUNG = 'rung'
const HEARD = 'heard'

/** The person must look away for this long: on waking, a computer shows its lock screen to one who sits before it. */
export const SURE_MS = 15_000

/** Between two looks further apart nobody knows what was: the computer may have slept. */
export const GAP_MS = 75_000

/** Whether the person is at the computer; rejects when that cannot be told. */
export type AskPresence = () => Promise<Presence>

/** Where the person is: at the computer; not known, or not for sure yet; or away, since the last touch. */
export type Whereabouts = 'there' | 'unsure' | { readonly since: number }

export interface BellParts {
  readonly store: Store
  readonly clock: Clock
  readonly log: PluginLog
  readonly presence: AskPresence
  /** How long nothing is touched before the person is away; `off` for no ring at all. */
  readonly after: AwayAfter
  /** Aborted once the generation is disposed: its store answers no more. */
  readonly signal: AbortSignal
}

export class Bell {
  private readonly parts: BellParts
  /** The looks that found the person away, one after another: the first, and the latest. */
  private looks: { readonly first: number; readonly last: number } | undefined

  constructor(parts: BellParts) {
    this.parts = parts
  }

  async whereabouts(): Promise<Whereabouts> {
    const { clock, after } = this.parts
    if (after === 'off') return 'there'
    const seen = await this.look()
    if (seen === undefined) return 'unsure'
    const now = clock.now()
    const since = awaySince(seen, after, now)
    const { first, last } = this.looks ?? { first: now, last: now }
    this.looks = since === undefined ? undefined : { first: now - last > GAP_MS ? now : first, last: now }
    if (since === undefined) return 'there'
    return this.looks !== undefined && now - this.looks.first >= SURE_MS ? { since } : 'unsure'
  }

  /** Whether the phone rang since `since`, from here or for a session taken over. */
  rangSince(since: number): boolean {
    return [RUNG, HEARD].some((key) => Number(this.parts.store.get(key) ?? 0) >= since)
  }

  /** It rings from here now. */
  rung(detail: { readonly due: number; readonly waiting: number }): void {
    const { store, clock, log } = this.parts
    store.set(RUNG, clock.now())
    log.write('info', 'next-in-line.rang', { detail })
  }

  /** It rang at `at` for a session taken over. */
  heard(at: number): void {
    this.parts.store.set(HEARD, Math.max(at, Number(this.parts.store.get(HEARD) ?? 0)))
  }

  /** Writes down what can be told of the person here, once: what a LaunchAgent may read is not what a terminal may. */
  async tell(): Promise<void> {
    const seen = await this.look()
    if (seen !== undefined && !this.parts.signal.aborted)
      this.parts.log.write('info', 'next-in-line.presence', { detail: { ...seen } })
  }

  /** Undefined when it cannot be told: then nothing rings. */
  private async look(): Promise<Presence | undefined> {
    const { presence, log, signal } = this.parts
    try {
      return await presence()
    } catch (error) {
      if (!signal.aborted) log.write('warn', 'next-in-line.no-presence', { error })
      return undefined
    }
  }
}
