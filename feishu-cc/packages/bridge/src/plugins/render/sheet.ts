// One card of a turn as it is on Feishu (spec §8.3, §10.4): streamed while the turn runs, then closed; or, a card sent
// whole and one an earlier run of the bridge left, put in place whole each time. And what a failure of the `feishu`
// service means here: come back later, or Feishu will not have this card.

import { KernelError } from '@excitedjs/dreamux-kernel'
import {
  type Card,
  FeishuError,
  type FeishuErrorKind,
  type FeishuService,
  type StreamHandle,
} from '../feishu/contract.ts'

/** A card a turn is shown on. */
export interface Sheet {
  readonly messageId: string
  /** Whether an earlier run of the bridge sent it: whether Feishu takes a new card there is to be seen. */
  readonly restored: boolean
  /** Shows `card`; `frozen` when nothing more is to come on it soon. */
  show(card: Card, frozen: boolean): Promise<void>
}

/** A card that `handle` streams. */
export function streamedSheet(handle: StreamHandle): Sheet {
  const show = (card: Card, frozen: boolean): Promise<void> => (frozen ? handle.close(card) : handle.write(card))
  return { messageId: handle.messageId, restored: false, show }
}

/** The card `messageId`, put in place whole. */
export function patchedSheet(feishu: FeishuService, messageId: string, restored: boolean): Sheet {
  const show = async (card: Card): Promise<void> => {
    await feishu.patch(messageId, card)
  }
  return { messageId, restored, show }
}

/** How a call of the `feishu` service failed: the kernel wraps the service's own error, a stream's handle does not. */
export function failureOf(error: unknown): FeishuErrorKind | undefined {
  const own = error instanceof KernelError ? error.cause : error
  return own instanceof FeishuError ? own.kind : undefined
}

/** Whether Feishu refused what was sent, so that sending it again would do no good. */
export function refused(error: unknown): boolean {
  const kind = failureOf(error)
  return kind === 'permanent' || kind === 'too-large' || kind === 'streaming'
}
