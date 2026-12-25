// A choice made on the card a command was answered with (`Answer.choices`, spec §7.5): `/model` and its like, sent
// without what to change to. The button sends the command whole, as a message of the person's own in the session's
// topic, so that it waits, runs and is told of as any other does.

import type {
  BindingsService,
  CardAction,
  CardAnswer,
  Clock,
  InboundService,
  PluginLog,
  TakeoverService,
} from '../../host/contract.ts'
import { argument } from '../../ui/card.ts'
import { chosenCard } from './cards.ts'

/** What the key of such a message begins with: it is no message of Feishu's. */
export const CHOICE = 'choice:'

export interface ChooseParts {
  readonly log: PluginLog
  readonly clock: Clock
  readonly inbound: InboundService
  readonly bindings: BindingsService
  readonly takeover: TakeoverService
}

/** Sends the command of the button `action` names; a card takes one choice, and the next is made on another. */
export function choose(parts: ChooseParts, { cardId, operator, value }: CardAction): CardAnswer {
  const sessionId = argument(value, 'sessionId')
  const command = argument(value, 'command')
  if (typeof sessionId !== 'string' || typeof command !== 'string') return GONE
  const topic = parts.bindings.get(sessionId)
  if (topic === undefined || parts.takeover.get(sessionId)?.enabled !== true) return GONE
  const { chatId, threadId } = topic
  const messageId = `${CHOICE}${cardId}`
  const made = parts.inbound.get(messageId)
  if (made !== undefined) return { card: chosenCard(made.text), toast: { kind: 'warning', text: '这张卡片已经选过了' } }
  const createTime = parts.clock.now()
  const message = { messageId, sender: operator, chatId, threadId, createTime, attachments: [] }
  // The press came just now, whenever the connection did.
  void parts.inbound.claim({ ...message, connectedAt: 0, text: command }).catch((error: unknown) => {
    parts.log.write('error', 'choice.failed', { error, detail: { sessionId, command } })
  })
  return { card: chosenCard(command) }
}

const GONE: CardAnswer = { toast: { kind: 'warning', text: '这个会话现在没有接管，没有切换' } }
