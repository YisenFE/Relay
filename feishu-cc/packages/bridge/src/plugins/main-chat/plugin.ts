// The `main-chat` plugin's constructor (spec §15.3): what the one-to-one chat with the bot answers. Its text commands
// (`/list`, `/status`, `/help`); the selector of any other message there (selector.ts); the button that leads from a
// session to its topic; and the notices of the host. Everything goes to the first person of the allowlist, and nothing
// before the computer is paired.

import {
  bindings,
  type CardAction,
  type CardAnswer,
  delivery,
  type FactoryInput,
  host,
  type HostNotice,
  inbound,
  sessions,
  takeover,
} from '../../host/contract.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { argument } from '../../ui/card.ts'
import { type Card, feishu } from '../feishu/contract.ts'
import { ACTIONS, helpCard, hostNoticeCard, listCard, statusCard } from './cards.ts'
import { type ChatParts, listing, pageOf, PICKED, Selector } from './selector.ts'

/** How long the same host notice is not sent again: a plugin that fails is tried again every minute. */
export const NOTICE_REPEAT_MS = 3_600_000

/** The main chat: what it says by itself, and what its buttons but the selector's do. */
class MainChat {
  private readonly parts: ChatParts
  /** When each host notice was last sent, by its message. */
  private readonly noticed = new Map<string, number>()

  constructor(parts: ChatParts) {
    this.parts = parts
  }

  /** Answers a text command with `made`; true, handled. A failure is the command's, which the core records. */
  async answer(made: Card): Promise<true> {
    const { feishu: service, user } = this.parts
    if (user !== undefined) await service.send({ user }, { card: made })
    return true
  }

  /** Sends a notice of the host, unless the same was sent within NOTICE_REPEAT_MS. */
  async notice(notice: HostNotice): Promise<void> {
    const now = this.parts.clock.now()
    const last = this.noticed.get(notice.message)
    if (last !== undefined && now - last < NOTICE_REPEAT_MS) return
    this.noticed.set(notice.message, now)
    try {
      await this.answer(hostNoticeCard(notice))
    } catch (error) {
      this.noticed.delete(notice.message)
      this.parts.log.write('warn', 'notice.failed', { error, detail: { event: notice.event } })
    }
  }

  /** The answer to `/list`, its page `page`. */
  list(page = 1): Card {
    return listCard(listing(this.parts), this.parts.clock.now(), page)
  }

  /**
   * "查看话题" of a session that had no topic as the card was drawn, or on a card of before the button opened it: the
   * topic is made when there is none, and the card drawn again, on which the button opens it.
   */
  topic({ value, cardId }: CardAction): CardAnswer {
    const id = argument(value, 'sessionId')
    const session = typeof id === 'string' ? this.parts.sessions.get(id) : undefined
    if (session === undefined || !this.parts.sessions.admits(session.cwd)) return PICKED
    if (this.parts.bindings.get(session.sessionId) === undefined) {
      void this.make(session.sessionId, cardId, pageOf(value))
      return { toast: { kind: 'info', text: '正在建它的话题，建好了再点一次“查看话题”' } }
    }
    return { card: this.list(pageOf(value)), toast: { kind: 'info', text: '再点一次“查看话题”，就直接进去' } }
  }

  private async make(sessionId: string, cardId: string, page: number): Promise<void> {
    const { bindings: topics, feishu: service, log } = this.parts
    try {
      await topics.ensure(sessionId)
      await service.patch(cardId, this.list(page))
    } catch (error) {
      log.write('warn', 'topic.not-made', { session: sessionId, error })
    }
  }
}

/** The `main-chat` plugin, versioned as the bridge is. */
export function createMainChat({ config, clock, log, status }: FactoryInput<'security'>) {
  return host.plugin({
    name: 'main-chat',
    version: manifest.version,
    deps: [feishu, sessions, bindings, takeover, inbound, delivery],
    setup(ctx) {
      const parts: ChatParts = {
        clock,
        log,
        user: config.security.allowlist[0],
        feishu: ctx.use(feishu),
        inbound: ctx.use(inbound),
        delivery: ctx.use(delivery),
        sessions: ctx.use(sessions),
        bindings: ctx.use(bindings),
        takeover: ctx.use(takeover),
      }
      const chat = new MainChat(parts)
      const selector = new Selector(parts)
      return {
        'command.chat': {
          '/list': () => chat.answer(chat.list()),
          '/status': () => chat.answer(statusCard(status(), listing(parts))),
          '/help': () => chat.answer(helpCard()),
        },
        'card.action': {
          [ACTIONS.pick]: (action: CardAction) => selector.pick(action),
          [ACTIONS.refresh]: (action: CardAction) => selector.refresh(action),
          [ACTIONS.topic]: (action: CardAction) => chat.topic(action),
          [ACTIONS.page]: ({ value }: CardAction) => ({ card: chat.list(pageOf(value)) }),
        },
        'inbound.state': ({ key }) => {
          void selector.follow(key)
        },
        'host.notice': (notice) => {
          void chat.notice(notice)
        },
      }
    },
  })
}
