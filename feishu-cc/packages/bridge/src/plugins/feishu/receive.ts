// The `feishu` plugin's inlet of messages (spec §8.5 "交给谁", §5.5 item 16): what becomes of each message the long
// connection hands over (im.message.receive_v1), read by normalize.ts. A person's message of a one-to-one chat, in its
// main chat or a topic, goes to the core's entry, inbound.claim, called before anything is awaited, and Feishu is
// answered once claim returns. When claim throws, whether the kernel refused the call (a generation already disposed:
// STALE) or the core failed, the inlet logs it and throws, so that Feishu is not answered and sends the message again,
// which the entry then finds seen or registers. A message that paired the computer gets the bot's reply, sent after
// claim through the generation's own actions and never awaited: should the generation be gone, it is lost, and that
// does not matter, since the message is `handled` and `feishu-cc pair` sees how it came out. A group's message goes to
// the subscribers of feishu.inbound, and Feishu is answered at once; a bot's or a system message goes nowhere, and is
// answered. What follows the reading, `handOn` and `publish`, the fake `feishu` service of the tests does too
// (test/fake-feishu-service.ts), so that it hands a message on as the plugin does.

import { type Claimed, inbound, type Message } from '../../host/contract.ts'
import { feishuInbound, type GroupMessage } from './contract.ts'
import { type Normalized, readMessage } from './normalize.ts'
import type { FeishuCtx, FeishuEvent, Inlet, IntakeParts } from './plugin.ts'
import { published } from './publish.ts'

/** The reply to the message that paired the computer (spec §8.5 "配对", §16.3 "成功之后"). */
export const PAIRED_REPLY = '配对成功。以后在这里发的消息会交给你电脑上的 feishu-cc。'

/** The reply to the message that brought the pairing code when the allowlist could not be written (spec §16.3). */
export const PAIR_FAILED_REPLY = '配对没成功：写配置出错，详情记在日志里。请在电脑上重新运行 feishu-cc pair。'

/** The inlet of the messages of a generation, which reaches the core through its `ctx`. */
export function messageInlet(ctx: FeishuCtx, parts: IntakeParts): Inlet {
  return (event, connectedAt) => received(ctx, parts, event, connectedAt)
}

/**
 * What becomes of `event`, which came over the SDK instance that came up at `connectedAt`: settles once Feishu may be
 * answered, and rejects when it must not be.
 */
async function received(ctx: FeishuCtx, parts: IntakeParts, event: FeishuEvent, connectedAt: number): Promise<void> {
  const read = readMessage(event)
  if (read === undefined) return
  if (read.p2p) await handOn(ctx, parts, { ...read.message, connectedAt })
  else void publish(ctx, parts, { ...read.message, connectedAt, bots: read.bots })
}

/**
 * A one-to-one message handed to the core's entry through the generation's `ctx`, inbound.claim called at once: what
 * claim answered, once it returned. A message that paired the computer, or tried to, then gets the bot's reply in its
 * chat, never awaited. When claim throws, a line of the log and the error again.
 */
export async function handOn(ctx: FeishuCtx, parts: IntakeParts, message: Message): Promise<Claimed> {
  const claimed = await claim(ctx, parts, message)
  const reply = replyTo(claimed)
  if (reply !== undefined) void replied(parts, message, reply)
  return claimed
}

/**
 * `message` claimed through the generation's `ctx`, called at once: what claim answered; or, when it throws, a line of
 * the log and the error again.
 */
async function claim(ctx: FeishuCtx, parts: IntakeParts, message: Message): Promise<Claimed> {
  try {
    return await ctx.use(inbound).claim(message)
  } catch (error) {
    parts.log.write('warn', 'message.claim-failed', { error, detail: { messageId: message.messageId } })
    throw error
  }
}

/** What the bot replies in the chat to a message whose claim came out as `claimed`: only to one that paired, or tried. */
function replyTo(claimed: Claimed): string | undefined {
  if (claimed.outcome === 'paired') return PAIRED_REPLY
  if (claimed.outcome === 'pair-failed') return PAIR_FAILED_REPLY
  return undefined
}

/** Replies `text` to `message` in its chat through the generation's actions; a reply that fails is logged. */
async function replied(parts: IntakeParts, message: Normalized, text: string): Promise<void> {
  try {
    await parts.actions.reply(message.messageId, message.chatId, { text })
  } catch (error) {
    parts.log.write('warn', 'message.reply-failed', { error, detail: { messageId: message.messageId } })
  }
}

/**
 * Remembers the chat of `message` as a group (groups.ts), and tells the subscribers of feishu.inbound of it through the
 * generation's `ctx`, bounded (publish.ts):
 * settles once they took it, or once it was given up, never rejecting; a call that fails is logged as
 * `message.publish-failed`. The inlet does not wait for it: Feishu is answered at once.
 */
export function publish(ctx: FeishuCtx, parts: IntakeParts, message: GroupMessage): Promise<void> {
  parts.groups.heard(message.chatId)
  const call = (signal: AbortSignal) => ctx.call(feishuInbound.with({ signal }), message)
  const detail = { messageId: message.messageId, chatId: message.chatId }
  return published(parts.clock, parts.log, feishuInbound.id, call, { event: 'message.publish-failed', detail })
}
