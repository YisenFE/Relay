// The session selector (spec §4.4 `awaiting_pick`, §15.3): the card a message of the main chat waits on until the person
// says which session it is for. It is the message's notice, and stays the card its later notices go on while it has no
// topic. A press answers at once: a session may still need its topic made, and the message its attachments downloaded.

import type {
  Binding,
  BindingsService,
  CardAction,
  CardAnswer,
  Clock,
  DeliveryService,
  Inbound,
  InboundService,
  PluginLog,
  Session,
  SessionsService,
  TakeoverService,
} from '../../host/contract.ts'
import { argument, brief } from '../../ui/card.ts'
import type { Card, FeishuService } from '../feishu/contract.ts'
import { lineCard } from '../inbound/cards.ts'
import { awaitsPick, unsupported } from '../inbound/contract.ts'
import { nameOf } from '../takeover/cards.ts'
import { type Drawn, type Listed, selectorCard } from './cards.ts'

export interface ChatParts {
  readonly clock: Clock
  readonly log: PluginLog
  /** The person whose chat it is; undefined before the computer is paired. */
  readonly user: string | undefined
  readonly feishu: FeishuService
  readonly inbound: InboundService
  readonly delivery: DeliveryService
  readonly sessions: SessionsService
  readonly bindings: BindingsService
  readonly takeover: TakeoverService
}

/** What a press on a selector whose message no longer waits is answered. */
export const PICKED: CardAnswer = { toast: { kind: 'warning', text: '这条消息的状态已经变了' } }

/** Every session, with whether it is taken over, and its topic. */
export function listing({
  sessions,
  takeover,
  bindings,
}: Pick<ChatParts, 'sessions' | 'takeover' | 'bindings'>): readonly Listed[] {
  return sessions.list().map((session) => {
    const { sessionId } = session
    return { session, takenOver: takeover.get(sessionId)?.enabled === true, topic: bindings.get(sessionId) }
  })
}

/** The page a button of a card goes to; the first for one that says none, as on a card of before there were pages. */
export function pageOf(value: CardAction['value']): number {
  const page = argument(value, 'page')
  return typeof page === 'number' ? page : 1
}

export class Selector {
  private readonly parts: ChatParts
  /** The messages whose selector is being posted: a state told again meanwhile posts no second one. */
  private readonly posting = new Set<string>()

  constructor(parts: ChatParts) {
    this.parts = parts
  }

  /** Brings the selector of the message `key` in line with it as it stands; a failure is logged. */
  async follow(key: string): Promise<void> {
    const row = this.parts.inbound.get(key)
    if (row === undefined || !awaitsPick(row) || row.noticeCard !== null || this.posting.has(key)) return
    this.posting.add(key)
    try {
      await (row.state === 'awaiting_pick' ? this.post(row) : this.close(row))
    } catch (error) {
      this.parts.log.write('warn', 'selector.failed', { error, detail: { key } })
    } finally {
      this.posting.delete(key)
    }
  }

  /** The button of a session: the message goes there. */
  pick({ value, cardId }: CardAction): CardAnswer {
    const row = this.waiting(value)
    const id = argument(value, 'sessionId')
    const session = typeof id === 'string' ? this.parts.sessions.get(id) : undefined
    if (row === undefined || session === undefined) return PICKED
    if (!this.parts.sessions.admits(session.cwd))
      return { card: this.cardOf(row, { trouble: '那个会话的目录已设为不进飞书。请选别的会话。' }) }
    void this.send(row, session, cardId)
    return { card: sentCard(row, session, this.parts.bindings.get(session.sessionId)) }
  }

  /** "刷新", and the buttons to the other pages: the sessions as they are now. */
  refresh({ value }: CardAction): CardAnswer {
    const row = this.waiting(value)
    return row === undefined ? PICKED : { card: this.cardOf(row, { page: pageOf(value) }) }
  }

  private waiting(value: CardAction['value']): Inbound | undefined {
    const key = argument(value, 'key')
    const row = typeof key === 'string' ? this.parts.inbound.get(key) : undefined
    return row?.state === 'awaiting_pick' ? row : undefined
  }

  private cardOf(row: Inbound, drawn: Omit<Drawn, 'at'> = {}): Card {
    return selectorCard(row, listing(this.parts), { ...drawn, at: this.parts.clock.now() })
  }

  /**
   * Posts the selector of `row`, or, for one no session can be given, why. A message that stopped waiting while it was
   * posted has it closed at once.
   */
  private async post(row: Inbound): Promise<void> {
    const { feishu, inbound, user } = this.parts
    if (user === undefined) return
    const refused = unsupported(row)
    const card = refused === undefined ? this.cardOf(row) : lineCard(row, refused)
    const { messageId } = await feishu.send({ user }, { card })
    if (!inbound.setNotice(row, messageId) && refused === undefined) await this.closeLate(row.key, messageId)
  }

  /** Closes the selector `cardId`, posted as the message `key` was taken back. */
  private async closeLate(key: string, cardId: string): Promise<void> {
    const now = this.parts.inbound.get(key)
    if (now?.state === 'discarded') await this.parts.feishu.patch(cardId, lineCard(now, endOf(now)))
  }

  /** The wait of `row` ended without a pick: its selector says so. */
  private async close(row: Inbound): Promise<void> {
    const { originCard } = row
    if (originCard === null) return
    if (unsupported(row) === undefined) await this.parts.feishu.patch(originCard, lineCard(row, endOf(row)))
    this.parts.inbound.setNotice(row, originCard)
  }

  /**
   * Sends `row` to the session picked, its topic made first when it has none, since a session with no topic takes no
   * message; the card, answered before there was one, then gets the way to it. When that fails, the message still waits,
   * and its selector comes back saying so.
   */
  private async send(row: Inbound, session: Session, cardId: string): Promise<void> {
    const { bindings, delivery, feishu, inbound, log } = this.parts
    const { sessionId } = session
    try {
      const made = bindings.get(sessionId) === undefined ? await bindings.ensure(sessionId) : undefined
      const { outcome } = await delivery.pick(row.key, sessionId)
      log.write('info', 'selector.picked', { session: sessionId, detail: { key: row.key, outcome } })
      if (made !== undefined && outcome === 'done') await feishu.patch(cardId, sentCard(row, session, made))
    } catch (error) {
      log.write('error', 'selector.pick-failed', { session: sessionId, error, detail: { key: row.key } })
      if (inbound.get(row.key)?.state !== 'awaiting_pick') return
      const trouble = '没能打开这个会话的话题，这句话还没有发出去。请再选一次。'
      await feishu.patch(cardId, this.cardOf(row, { trouble }))
    }
  }
}

/** What a selector becomes once `row` was sent to `session`: the way to its topic, when it has one yet. */
function sentCard(row: Inbound, session: Session, topic: Binding | undefined): Card {
  return lineCard(row, `已发给“${brief(nameOf(session), 40)}”，回复在它的话题里。`, topic)
}

/** Why a message stopped waiting for a pick: its 24 hours passed, or it was recalled. */
function endOf({ reason }: Inbound): string {
  return reason?.code === 'timed-out' ? '已过期：24 小时没有选会话，没有执行。' : '消息已撤回，不会执行。'
}
