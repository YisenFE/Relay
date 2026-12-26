// What the `next-in-line` plugin offers the others: the way back from a session's topic to the queue (spec §12.4). And
// what it is told by them: that the phone rang in such a topic, which only the plugin that sent the message knows (§12.3).

import { service } from '@excitedjs/dreamux-kernel'
import type { Topic } from '../../ui/card.ts'

/** The way back to the queue. */
export interface Back {
  readonly topic: Topic
  /** How many other sessions wait for the person. */
  readonly waiting: number
}

export interface NextInLineService {
  /** The way back for one who is done with `sessionId`; undefined when no other session waits. */
  back(sessionId: string): Back | undefined
  /**
   * The phone rang at `at` for what `sessionId` now waits with: a new message in its topic showed its answer, or asked
   * what it is held up on. A card that was there already and is changed in place rings for nobody.
   */
  rang(sessionId: string, at: number): void
}

/** The token of the service; a plugin that uses it lists it in `optional`, so that it works with the queue off. */
export const nextInLine = service<NextInLineService>('next-in-line', { back: true, rang: true })
