// The pairing code (spec §16.3 "配对", §4.4 "入口" step 0): one code at a time, kept in the bridge's memory and never in
// the state store, so a restart loses it. The admin endpoint issues it and asks how it stands (POST /admin/pair, spec
// §7.2); the entry's step 0 (src/core/inbound.ts) pairs the sender of a message whose text is the code, which uses it
// up, and counts the tries of the people not on the allowlist. The host makes the one Pairing when the bridge starts
// and gives it to the core (CorePorts.pairing), so that a bridge with no core yet, stalled, still answers that a code
// it is asked about is gone.

import { randomInt } from 'node:crypto'
import type { Clock } from '../host/clock.ts'

/** How long a code is valid from when it is issued (spec §16.3 "配对"): 10 minutes. */
export const PAIR_CODE_MS = 600_000

/** How many tries void a code (spec §16.3 "“试”的算法"). */
export const PAIR_TRIES = 5

/** How many codes there are: six digits, leading zeros included. */
const CODES = 1_000_000

/** A text that tries the code: exactly six digits, nothing around them (spec §16.3 "“试”的算法"). */
const SIX_DIGITS = /^[0-9]{6}$/

/** A code as it is issued: its six digits, and when it expires (ISO 8601, UTC). */
export interface PairCode {
  readonly code: string
  readonly expiresAt: string
}

/**
 * How a code stands (spec §7.2 "`POST /admin/pair`"): it waits for its message; that message paired its sender
 * (`openId`); five tries voided it (`exhausted`); its 10 minutes passed (`expired`); its message came but the allowlist
 * could not be written (`failed`, with config.update's `reason`); or it is not the code issued last since the bridge
 * started (`gone`): another was issued after it, or the bridge restarted.
 */
export type PairState =
  | { readonly state: 'waiting' }
  | { readonly state: 'paired'; readonly openId: string }
  | { readonly state: 'exhausted' }
  | { readonly state: 'expired' }
  | { readonly state: 'failed'; readonly reason: string }
  | { readonly state: 'gone' }

/** How a code ended before it expired: its message paired, or failed to, or its tries voided it. */
export type PairEnd = Extract<PairState, { readonly state: 'paired' | 'failed' | 'exhausted' }>

/** A code issued, and what came of it so far. */
export interface Issued {
  readonly code: string
  /** When it expires, in ms on the injected clock: from then on it pairs nothing. */
  readonly expiresAt: number
  /** The messages that tried it, by id: a message Feishu sends again tries it once. */
  readonly tries: Set<string>
  /** How it ended; undefined while it has not, expired or not. */
  ended: PairEnd | undefined
}

export class Pairing {
  private readonly clock: Clock
  /** The code issued last since the bridge started; undefined before the first. */
  private issued: Issued | undefined

  constructor(clock: Clock) {
    this.clock = clock
  }

  /** A new code, valid for PAIR_CODE_MS from now; the one issued before it is gone, whatever came of it. */
  issue(): PairCode {
    const code = String(randomInt(CODES)).padStart(6, '0')
    const expiresAt = this.clock.now() + PAIR_CODE_MS
    this.issued = { code, expiresAt, tries: new Set(), ended: undefined }
    return { code, expiresAt: new Date(expiresAt).toISOString() }
  }

  /** How `code` stands. How it ended outlasts its expiry: a code its message paired says so after 10 minutes too. */
  ask(code: string): PairState {
    const { issued } = this
    if (issued?.code !== code) return { state: 'gone' }
    if (issued.ended !== undefined) return issued.ended
    return this.expired(issued) ? { state: 'expired' } : { state: 'waiting' }
  }

  /**
   * The code in effect, when `text` is exactly it, so that the message that brings it uses it up (`end`); undefined
   * otherwise, and while no code is in effect: none issued, or the last one ended or expired.
   */
  match(text: string): Issued | undefined {
    const live = this.live()
    return live?.code === text ? live : undefined
  }

  /**
   * A message of someone not on the allowlist whose text is not the code (spec §16.3 "“试”的算法"): a try when a code is
   * in effect and the text is six digits, counted once per message. True when it is the try that voids the code: the
   * fifth.
   */
  tried(messageId: string, text: string): boolean {
    const live = this.live()
    if (live === undefined || !SIX_DIGITS.test(text)) return false
    live.tries.add(messageId)
    if (live.tries.size < PAIR_TRIES) return false
    live.ended = { state: 'exhausted' }
    return true
  }

  /**
   * `code`, which a message matched, ended `as` said: it pairs nothing more, and asking about it says so. It ends the
   * code that message matched, whatever the clock says now: a code that expires while its message is taken in still
   * says how it ended.
   */
  end(code: Issued, as: PairEnd): void {
    code.ended = as
  }

  /** The code in effect: the one issued last, while it has not ended or expired. */
  private live(): Issued | undefined {
    const { issued } = this
    if (issued === undefined || issued.ended !== undefined || this.expired(issued)) return undefined
    return issued
  }

  private expired(issued: Issued): boolean {
    return this.clock.now() >= issued.expiresAt
  }
}
