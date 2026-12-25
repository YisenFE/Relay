// The `feishu` plugin's inlet of recalls (spec §4.4 "撤回即取消"): a person took a message back in Feishu
// (im.message.recalled_v1), in the main chat or a topic. The event names the message alone, which is the key the core
// knows it by, so it goes to `delivery.withdraw` before anything is awaited (spec §5.5 item 16): a call the kernel
// refuses throws, and Feishu sends the event again. What the core did is then told through feishu.recalled, for the
// `inbound` plugin to say that a message was sent already; Feishu is answered without waiting for that.

import { delivery, type Withdrawn } from '../../host/contract.ts'
import { feishuRecalled } from './contract.ts'
import type { FeishuCtx, FeishuEvent, IntakeParts } from './plugin.ts'
import { published } from './publish.ts'

/** The event of a message a person, or an administrator, recalled. */
export const RECALL_EVENT = 'im.message.recalled_v1'

/** Hands a recall to the core, and tells what came of it; a message the core never registered is told of nowhere. */
export function recalled(ctx: FeishuCtx, parts: IntakeParts, event: FeishuEvent): Promise<void> {
  return Promise.try(() => {
    const messageId = event['message_id']
    if (typeof messageId === 'string') withdrawn(ctx, parts, messageId)
  })
}

/** The message `messageId` taken back through the generation's `ctx`: what the core did, told to feishu.recalled. */
export function withdrawn(ctx: FeishuCtx, parts: IntakeParts, messageId: string): Withdrawn {
  const taken = ctx.use(delivery).withdraw(messageId)
  const { outcome } = taken
  parts.log.write('info', 'message.recalled', { detail: { messageId, outcome } })
  const call = (signal: AbortSignal) => ctx.call(feishuRecalled.with({ signal }), { messageId, outcome })
  const failed = { event: 'message.publish-failed', detail: { messageId } }
  void published(parts.clock, parts.log, feishuRecalled.id, call, failed)
  return taken
}
