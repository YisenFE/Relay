// What the `next-in-line` plugin offers the others (spec §12.4): the way back from a session's topic to the queue.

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
}

/** The token of the service; a plugin that uses it lists it in `optional`, so that it works with the queue off. */
export const nextInLine = service<NextInLineService>('next-in-line', { back: true })
