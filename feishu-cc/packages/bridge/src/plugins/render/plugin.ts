// The `render` plugin (spec §10): each session's messages (session-cards.ts) fed by the hooks, and what two buttons
// do: "中断", on a topic's header card and on the card of a turn that runs, and "完整记录", on the header card, which
// sends the whole session. The cards an earlier build sent have both for one turn, and a "详情", which sends its record now.

import {
  bindings,
  type CardAction,
  type CardAnswer,
  delivery,
  type DeliveryService,
  type FactoryInput,
  host,
  type Json,
  sessions,
  type SessionUpdate,
  sync,
  takeover,
} from '../../host/contract.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { textFile } from '../../ui/file.ts'
import { interrupt, interruptTurn } from '../../ui/interrupt.ts'
import { type Content, feishu, feishuConnection } from '../feishu/contract.ts'
import { nextInLine } from '../next-in-line/contract.ts'
import { recordText } from './record.ts'
import { type RenderParts, SessionCards, unfinished } from './session-cards.ts'
import { textOf } from './turn.ts'

type Input = FactoryInput<'display' | 'reminder'>

/** One generation of the plugin. */
class Render {
  private readonly parts: RenderParts
  private readonly delivery: DeliveryService
  private readonly cacheDir: string
  private readonly cards: Map<string, SessionCards>

  constructor(parts: RenderParts, canceller: DeliveryService, cacheDir: string) {
    this.parts = parts
    this.delivery = canceller
    this.cacheDir = cacheDir
    this.cards = new Map()
  }

  of(sessionId: string): SessionCards {
    const known = this.cards.get(sessionId) ?? new SessionCards(this.parts, sessionId)
    this.cards.set(sessionId, known)
    return known
  }

  /**
   * Once the plugin runs: every session taken over goes on where the bridge left it, and of the others the turns
   * `unfinished` are closed as they stand.
   */
  async resume(unfinished: ReadonlySet<string>): Promise<void> {
    const on = this.parts.takeover.list().flatMap(({ sessionId, enabled }) => (enabled ? [sessionId] : []))
    for (const sessionId of unfinished) if (!on.includes(sessionId)) this.of(sessionId).kick()
    for (const sessionId of on) {
      try {
        await this.of(sessionId).resume()
      } catch (error) {
        if (this.parts.signal.aborted) return
        this.parts.log.write('error', 'render.resume-failed', { session: sessionId, error })
      }
    }
  }

  kickAll(): void {
    for (const cards of this.cards.values()) cards.kick()
  }

  forget(sessionId: string): void {
    this.of(sessionId).forget()
    this.cards.delete(sessionId)
  }

  stop(): void {
    for (const cards of this.cards.values()) cards.stop()
  }

  /** "中断": ends the turn the button names, as a turn's own card does; on the header card, the one the session runs. */
  async cancel({ value }: CardAction): Promise<CardAnswer> {
    const session = this.parts.sessions.get(textOf(value, 'sessionId'))
    const named = textOf(value, 'promptId')
    const came = await (named === '' ? interrupt(session, this.delivery) : interruptTurn(session, named, this.delivery))
    if (came === 'idle') return { toast: { kind: 'info', text: '现在没有正在运行的回合' } }
    if (came === 'sent') return { toast: { kind: 'info', text: '正在中断…' } }
    return { toast: { kind: 'warning', text: came.why } }
  }

  /** "完整记录": answered at once, and sent once it is read and written. */
  send(action: CardAction): CardAnswer {
    void this.sent(action)
    return { toast: { kind: 'info', text: '正在整理，马上发到话题里' } }
  }

  private async sent(action: CardAction): Promise<void> {
    const session = textOf(action.value, 'sessionId')
    try {
      const content = await this.contentOf(action.value)
      await this.reply(action, this.isHidden(session) ? { text: NOT_IN_FEISHU } : content)
    } catch (error) {
      this.parts.log.write('error', 'render.send-failed', { session, error })
      await this.reply(action, { text: '没有发成，请过 10 秒再点一次；原因记在日志里' }).catch((again: unknown) => {
        this.parts.log.write('error', 'render.send-failed', { session, error: again })
      })
    }
  }

  /**
   * Whether Feishu must not be told of the session: a card sent before its directory was taken out of `security.dirs`
   * keeps its buttons, and it may be taken out while what a button asks for is read and written.
   */
  private isHidden(sessionId: string): boolean {
    const session = this.parts.sessions.get(sessionId)
    return session !== undefined && !this.parts.sessions.admits(session.cwd)
  }

  /** Replies to the card that was clicked: it stays in its topic though the session may have left it. */
  private async reply({ cardId, value }: CardAction, content: Content): Promise<void> {
    const chatId = this.parts.bindings.get(textOf(value, 'sessionId'))?.chatId ?? cardId
    await this.parts.feishu.reply(cardId, chatId, content, { inThread: true })
  }

  private async contentOf(value: Json): Promise<Content> {
    const sessionId = textOf(value, 'sessionId')
    const promptId = textOf(value, 'promptId')
    const session = this.parts.sessions.get(sessionId)
    if (session === undefined) return { text: UNREADABLE }
    const updates = await this.updatesOf(sessionId, promptId)
    if (updates.length === 0) return { text: UNREADABLE }
    if (this.isHidden(sessionId)) return { text: NOT_IN_FEISHU }
    const title = promptId === '' ? '完整会话记录' : '完整记录'
    const { cwd, name } = session
    return this.file(title, recordText(`${title}：${name ?? cwd}`, updates))
  }

  /** What the transcript holds of the turn, or, with no `promptId`, of the session; none when it cannot be read. */
  private async updatesOf(sessionId: string, promptId: string): Promise<readonly SessionUpdate[]> {
    return (await this.parts.sessions.history(sessionId, promptId === '' ? null : promptId))?.updates ?? []
  }

  private file(name: string, text: string): Promise<Content> {
    return textFile(this.parts.feishu, this.cacheDir, name, text)
  }
}

const UNREADABLE = '读不到这段会话的记录，可能已经被清理了'
const NOT_IN_FEISHU = '这个会话的目录已设为不进飞书，不再发它的内容'

export function createRender({ config, store, clock, log, cacheDir, current }: Input) {
  return host.plugin({
    name: 'render',
    version: manifest.version,
    deps: [feishu, sessions, bindings, sync, takeover, delivery],
    optional: [feishuConnection, nextInLine],
    setup(ctx) {
      const services = {
        feishu: ctx.use(feishu),
        sessions: ctx.use(sessions),
        bindings: ctx.use(bindings),
        sync: ctx.use(sync),
        takeover: ctx.use(takeover),
        back: (sessionId: string) => ctx.use(nextInLine)?.back(sessionId),
      }
      const { display, reminder } = config
      const parts: RenderParts = { ...services, store, clock, log, display, reminder, signal: ctx.signal }
      const render = new Render(parts, ctx.use(delivery), cacheDir)
      const takeovers = ctx.use(takeover)
      void current.then(() => {
        if (ctx.signal.aborted) return
        void render.resume(unfinished(store))
      })
      return {
        'session.update': (sessionId, update) => {
          // One the mod sent as the takeover ended would open its turn again.
          if (takeovers.get(sessionId)?.enabled === true) render.of(sessionId).update(update)
        },
        'turn.completed': (sessionId, turn) => {
          render.of(sessionId).completed(turn)
        },
        'session.state': (sessionId, state) => {
          render.of(sessionId).state(state)
        },
        'session.liveness': (sessionId, liveness) => {
          if (liveness === 'detached') render.of(sessionId).ended('left')
        },
        'takeover.changed': (sessionId, row) => {
          if (row.enabled) render.of(sessionId).takenOver()
          else render.of(sessionId).ended('released')
        },
        'binding.changed': (sessionId, binding) => {
          if (binding !== null) render.of(sessionId).kick()
        },
        'session.forgotten': (sessionId) => {
          render.forget(sessionId)
        },
        'card.action': {
          'render.cancel': async (action: CardAction) => render.cancel(action),
          'render.detail': (action: CardAction) => render.send(action),
          'render.record': (action: CardAction) => render.send(action),
        },
        taps: (tap) => [
          tap(feishuConnection, (change) => {
            if (change.state === 'connected') render.kickAll()
          }),
        ],
        dispose: () => {
          render.stop()
        },
      }
    },
  })
}
