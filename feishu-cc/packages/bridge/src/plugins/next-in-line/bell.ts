// Whether the phone is to ring for the queue (spec §12.3): is the person away from the computer, for sure, and did it
// ring since they left. The plugin's store holds when it last did: from here (`rung`), and for a session taken over, in
// its own topic (`heard`). A time away begins with the last touch, and ends when the person is found at work again: from
// the first look that finds them away they are looked for every LOOK_MS, whatever else the plugin waits for.

import type { AwayAfter } from '../../host/config-schema.ts'
import type { Clock, PluginLog, Store } from '../../host/contract.ts'
import { type Away, awayOn, isSure, isThere, type Presence } from './stops.ts'

const RUNG = 'rung'
const HEARD = 'heard'

/** How often the person is looked for while they are away. */
export const LOOK_MS = 15_000

/** So long after the last touch what rings is still heard at the computer: they sit and read it. */
export const LEAVING_MS = 60_000

/** Whether the person is at the computer; rejects when that cannot be told. */
export type AskPresence = () => Promise<Presence>

/** Where the person is: at work; not known, or not for sure yet; or away, since the last touch, and gone by `goneAt`. */
export type Whereabouts = 'there' | 'unsure' | { readonly since: number; readonly goneAt: number }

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
  /** Cancels the next look. */
  private next: (() => void) | undefined

  constructor(parts: BellParts) {
    this.parts = parts
  }

  /** Looks where the person is, and from then on, until they are back. */
  async whereabouts(): Promise<Whereabouts> {
    const { clock, after } = this.parts
    if (after === 'off') return 'there'
    const seen = await this.look()
    if (seen !== undefined) this.away = isThere(seen, after) ? undefined : awayOn(this.away, seen, clock.now())
    if (this.away !== undefined) this.watch()
    if (seen === undefined) return 'unsure'
    if (this.away === undefined) return 'there'
    const { since } = this.away
    return isSure(this.away) ? { since, goneAt: since + LEAVING_MS } : 'unsure'
  }

  private watch(): void {
    if (this.parts.signal.aborted) return
    this.next ??= this.parts.clock.setTimeout(() => {
      this.next = undefined
      void this.whereabouts()
    }, LOOK_MS)
  }

  stop(): void {
    this.next?.()
  }

  /** Whether it rang from here in the time away that began at `since`. */
  rungSince(since: number): boolean {
    return this.at(RUNG) >= since
  }

  /** Whether the phone rang for a session taken over once the person had gone, at `goneAt`. */
  heardSince(goneAt: number): boolean {
    return this.at(HEARD) >= goneAt
  }

  /** It rings from here now. */
  rung(detail: { readonly due: number; readonly waiting: number }): void {
    const { store, clock, log } = this.parts
    store.set(RUNG, clock.now())
    log.write('info', 'next-in-line.rang', { detail })
  }

  /** It rang at `at` for a session taken over. From then on they are looked for, if they are away: it rang once. */
  heard(at: number): void {
    this.parts.store.set(HEARD, Math.max(at, this.at(HEARD)))
    void this.whereabouts()
  }

  private at(key: string): number {
    return Number(this.parts.store.get(key) ?? 0)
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
