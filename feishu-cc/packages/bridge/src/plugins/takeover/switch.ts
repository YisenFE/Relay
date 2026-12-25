// Turning a session's takeover on and off (spec §9.2, §9.3, §9.5): `/feishu` in its terminal, the buttons of its header
// card and of the session list, and `takeover.default_new` as it registers. Turning it on first moves the sync progress
// to the transcript's end, so that only what comes from then on is shown; the topic follows.

import {
  bindings,
  type CardAction,
  type CardAnswer,
  type Session,
  type SessionState,
  sessions,
  sync,
  takeover,
  type TerminalCommand,
} from '../../host/contract.ts'
import { textAt, background } from './parts.ts'
import type { Topics } from './topics.ts'

/** How long `/feishu on` waits for the topic before it answers that it will come later. */
export const TOPIC_WAIT_MS = 5000

/** The source of a takeover `takeover.default_new` turned on. */
const DEFAULT_NEW = 'default-new'

export class Switch {
  private readonly topics: Topics

  constructor(topics: Topics) {
    this.topics = topics
  }

  /** `/feishu on`. */
  async on({ sessionId }: TerminalCommand): Promise<string> {
    const session = this.topics.listed(sessionId)
    if (session === undefined) return UNKNOWN_LINE
    if (!this.topics.admitted(session)) return NOT_IN_FEISHU_LINE
    const already = this.topics.enabled(sessionId)
    await this.open(sessionId, 'terminal')
    if (!(await this.soon(this.topics.ensure(sessionId))))
      return this.topics.parts.user === undefined ? UNPAIRED_LINE : LATER_LINE
    return already ? '飞书：这个会话本来就接管着，话题在你和机器人的单聊里' : '飞书：已接管，话题在你和机器人的单聊里'
  }

  /** `/feishu off`. */
  off({ sessionId }: TerminalCommand): string {
    if (!this.topics.enabled(sessionId)) return '飞书：这个会话没有接管'
    this.close(sessionId, 'terminal')
    return '飞书：已停止接管'
  }

  /** `/feishu status`. */
  status({ sessionId }: TerminalCommand): string {
    const { ctx, link } = this.topics.parts
    const session = this.topics.listed(sessionId)
    if (session !== undefined && !this.topics.admitted(session)) return NOT_IN_FEISHU_LINE
    const taken = this.topics.enabled(sessionId) ? '已接管' : '没有接管'
    const topic = ctx.use(bindings).get(sessionId) === undefined ? '还没有话题' : '话题已建'
    return `飞书：${taken}，${topic}，${link.up ? '飞书连着' : '飞书没连上'}`
  }

  /** "接管", "重新接管": answered once the takeover is on; the topic is made meanwhile. */
  async clickOn(action: CardAction): Promise<CardAnswer> {
    const sessionId = textAt(action.value, 'sessionId')
    const session = this.topics.listed(sessionId)
    if (session === undefined)
      return { toast: { kind: 'warning', text: '这个会话已不在列表里；在电脑上重新打开它之后再接管' } }
    if (!this.topics.admitted(session))
      return { toast: { kind: 'warning', text: '这个会话的目录已设为不进飞书，不能接管' } }
    await this.open(sessionId, 'button')
    background(this.topics.parts, 'takeover.topic-failed', () => this.topics.ensure(sessionId))
    return { toast: { kind: 'success', text: '已接管' } }
  }

  /** "停止接管". */
  clickOff(action: CardAction): CardAnswer {
    this.close(textAt(action.value, 'sessionId'), 'button')
    return { toast: { kind: 'success', text: '已停止接管' } }
  }

  /**
   * A session registered: with `takeover.default_new`, one whose takeover nobody ever set is taken over. Its topic waits
   * for its first turn (`turn`), so that a session nobody uses leaves no empty topic (requirements §1.3 item 2).
   */
  async registered(session: Session): Promise<void> {
    const { ctx, defaultNew } = this.topics.parts
    const { sessionId } = session
    if (!this.topics.admitted(session)) return
    if (defaultNew && ctx.use(takeover).get(sessionId) === undefined) await this.open(sessionId, DEFAULT_NEW)
  }

  /** A turn runs in the session: one taken over gets its topic now, if it has none. */
  async turn(sessionId: string, state: Pick<SessionState, 'promptId'>): Promise<void> {
    if (state.promptId === null || !this.topics.enabled(sessionId)) return
    if (this.topics.parts.ctx.use(bindings).get(sessionId) === undefined) await this.topics.ensure(sessionId)
  }

  /** `turn`, for the turn the session is in now. */
  async turnNow(sessionId: string): Promise<void> {
    const session = this.topics.parts.ctx.use(sessions).get(sessionId)
    if (session !== undefined) await this.turn(sessionId, session)
  }

  /** The sync progress goes to the end of the session's transcript, unless it is taken over and so in use. */
  async toEnd(sessionId: string): Promise<void> {
    if (this.topics.enabled(sessionId)) return
    const { ctx } = this.topics.parts
    const last = (await ctx.use(sessions).history(sessionId, null))?.lastUuid ?? null
    if (last !== null && !this.topics.enabled(sessionId)) ctx.use(sync).advance(sessionId, last, null)
  }

  private async open(sessionId: string, source: string): Promise<void> {
    await this.toEnd(sessionId)
    this.topics.parts.ctx.use(takeover).set(sessionId, true, source)
  }

  private close(sessionId: string, source: string): void {
    this.topics.unwanted(sessionId)
    if (this.topics.enabled(sessionId)) this.topics.parts.ctx.use(takeover).set(sessionId, false, source)
  }

  /** What `made` comes to, or false once TOPIC_WAIT_MS passed. */
  private soon(made: Promise<boolean>): Promise<boolean> {
    return new Promise((resolve) => {
      const cancel = this.topics.parts.clock.setTimeout(() => {
        resolve(false)
      }, TOPIC_WAIT_MS)
      void made.then((value) => {
        cancel()
        resolve(value)
      })
    })
  }
}

const LATER_LINE = '飞书：已接管，但话题暂时没建成；飞书连上后会自动建好'
const UNPAIRED_LINE = '飞书：已接管，但还没有和飞书配对；运行 feishu-cc pair 配对后，话题会自动出现'
const NOT_IN_FEISHU_LINE =
  '飞书：这个目录没有设为可以进飞书；要用，把它加进 ~/.config/feishu-cc/config.yaml 的 security.dirs'
const UNKNOWN_LINE = '飞书：桥接程序还不认识这个会话，过几秒再试'
