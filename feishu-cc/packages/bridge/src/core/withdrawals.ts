// The moments the core took back a session's messages that nobody confirmed (`withdrawAll`, protocol rule 8; spec §4.3
// "撤回"), against the routes in flight (M6 core review): a message whose route began before such a moment, and that
// would be written to that session after it, is written taken back as the others were, with the same state and reason
// ("点中断那一刻，这个会话里排着的话就撤回"), so that a slash command still being classified as 中断 is pressed does not
// run after the interrupt while what was sent behind it was taken back. Moments are counted, not timed, so that a route
// begun after a withdrawal in the same millisecond is not taken for one before it. In memory only, lost on a restart
// like the interrupt itself: a message still `received` then is routed again from the start.

import type { Reason } from './model.ts'

/** A taking back of a session's messages: its count among all of them, and what the messages were moved to. */
export interface Withdrawal {
  readonly count: number
  readonly state: 'rejected' | 'failed'
  readonly reason: Reason
}

export class Withdrawals {
  /** How many takings back there have been. */
  private count: number
  /** The latest taking back of each session. */
  private readonly latest: Map<string, Withdrawal>
  /** The count when the route in flight of each key began. */
  private readonly began: Map<string, number>

  constructor() {
    this.count = 0
    this.latest = new Map()
    this.began = new Map()
  }

  /** The messages of `sessionId` nobody confirmed were taken back now, to `state` with `reason`. */
  took(sessionId: string, state: Withdrawal['state'], reason: Reason): void {
    this.count += 1
    this.latest.set(sessionId, { count: this.count, state, reason })
  }

  /** A route of `key` begins. */
  begin(key: string): void {
    this.began.set(key, this.count)
  }

  /** The route of `key` ended. */
  end(key: string): void {
    this.began.delete(key)
  }

  /** The taking back of `sessionId` made since the route in flight of `key` began, if any. */
  since(key: string, sessionId: string): Withdrawal | undefined {
    const began = this.began.get(key)
    const latest = this.latest.get(sessionId)
    return began !== undefined && latest !== undefined && latest.count > began ? latest : undefined
  }
}
