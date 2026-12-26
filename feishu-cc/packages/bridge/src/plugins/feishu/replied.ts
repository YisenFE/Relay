// What the `feishu` plugin tells of a message it put into a topic, through feishu.replied: the phone rings for a new
// message, never for a card changed in place, so that this is when a topic last had it ring (spec §12.3). Whoever sent
// it is answered without waiting for that.

import type { Clock, PluginLog } from '../../host/contract.ts'
import { feishuReplied, type InTopic } from './contract.ts'
import type { FeishuCtx } from './plugin.ts'
import { published } from './publish.ts'

/** Tells feishu.replied, through the generation's `ctx`, of each message it is given. */
export function replier(ctx: FeishuCtx, clock: Clock, log: PluginLog): (message: Omit<InTopic, 'at'>) => void {
  return ({ messageId, threadId }) => {
    const message = { messageId, threadId, at: clock.now() }
    const call = (signal: AbortSignal) => ctx.call(feishuReplied.with({ signal }), message)
    const failed = { event: 'message.publish-failed', detail: { messageId } }
    void published(clock, log, feishuReplied.id, call, failed)
  }
}
