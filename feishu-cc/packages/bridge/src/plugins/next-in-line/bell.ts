// Whether the phone is to ring for the queue (spec §12.3): is the person away from the computer, for sure, and did it
// ring since they left. The plugin's store holds when it last did: from here (`rung`), and for a session taken over, in
// its own topic (`heard`). A time away begins with the last touch, and ends when the person is found at work again.

import type { AwayAfter } from '../../host/config-schema.ts'
import type { Clock, PluginLog, Store } from '../../host/contract.ts'
import { type Away, awayOn, isSure, isThere, type Presence } from './stops.ts'

const RUNG = 'rung'
const HEARD = 'heard'

/** Whether the person is at the computer; rejects when that cannot be told. */
export type AskPresence = () => Promise<Presence>

/** Where the person is: at work; not known, or not for sure yet; or away, since the last touch. */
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
  /** The time away the person was last found in; undefined once they are at work. */
  private away: Away | undefined

  constructor(parts: BellParts) {
    this.parts = parts
  }

  /** Whether the person was away at the latest look: they are to be looked for until they are back. */
  get isAway(): boolean {
    return this.away !== undefined
  }

  async whereabouts(): Promise<Whereabouts> {
    const { clock, after } = this.parts
    const seen = after === 'off' ? undefined : await this.look()
    if (after === 'off' || (seen !== undefined && isThere(seen, after))) {
      this.away = undefined
      return 'there'
    }
    if (seen === undefined) return 'unsure'
    this.away = awayOn(this.away, seen, clock.now())
    return isSure(this.away) ? { since: this.away.since } : 'unsure'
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
