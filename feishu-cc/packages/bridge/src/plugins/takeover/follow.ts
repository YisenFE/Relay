// A terminal that went to another conversation (spec §9.7). Moved by a `/clear` or `/branch` from Feishu, the core took
// the topic along, and a line in it says so. Moved at the computer to a conversation with no topic, the person is asked
// on a card whether the topic follows; until they choose, what they send in the topic is turned away.
//
// A choice stands in the plugin's store, `follow:<topic>`, from the move on. Its card goes out SETTLE_MS later: the agent
// adapter finds within 2 s whether another terminal still has the old conversation open, and then the topic stays with
// it and nothing is asked. A message that comes meanwhile waits for that in `inbound.veto`.

import {
  bindings,
  type CardAction,
  type CardAnswer,
  inbound,
  type InboundContext,
  type Session,
  type SessionMoved,
  sessions,
  takeover,
  transaction,
} from '../../host/contract.ts'
import { feishu } from '../feishu/contract.ts'
import { followCard, nameOf, settledCard } from './cards.ts'
import { textAt, background, type Parts } from './parts.ts'
import type { Switch } from './switch.ts'
import type { Topics } from './topics.ts'

/** How long after a move the card goes out: the agent adapter's check of who is on a session, 2 s, and a second. */
export const SETTLE_MS = 3000

/** What a message sent before the choice is turned away with. */
export const CHOOSE_FIRST = '请先在上面的卡片里选一下，这句话没有执行'

/** The same, when the card could not be sent yet. */
export const CHOOSE_SOON = '终端换了对话，马上会有一张卡片问本话题跟不跟，请先选；这句话没有执行'

/** The terminal went to a conversation Feishu must not be told of. */
const WENT_OUT = '这个终端换到了一个不进飞书的目录。本话题仍对应原来的对话。'

const FOLLOW = 'follow:'

/** A topic whose terminal went on: the conversation it is bound to, the one the terminal is on now, and its card. */
interface Choice {
  readonly threadId: string
  readonly from: string
  readonly to: string
  /** Null until the card went out. */
  readonly cardId: string | null
}

export class Follow {
  private readonly parts: Parts
  private readonly topics: Topics
  private readonly switch: Switch
  /** By topic, the asking under way: settled once its card went out, or there is nothing to ask. */
  private readonly asking: Map<string, Promise<void>>
  private readonly cancels: Set<() => void>

  constructor(parts: Parts, topics: Topics, turned: Switch) {
    this.parts = parts
    this.topics = topics
    this.switch = turned
    this.asking = new Map()
    this.cancels = new Set()
  }

  /** `session.moved`. */
  async moved(move: SessionMoved): Promise<void> {
    if (move.followed) {
      const back = `原来那段的会话 ID：${move.from}（在电脑上用 claude --resume 可以回去）`
      const inGroup = this.topics.isInGroup(move.to)
      await this.topics.say(move.to, `已开始新对话。${inGroup ? '' : back}`)
      if (inGroup) await this.topics.sayAlone(`群里的话题开始了新对话。${back}`)
      return
    }
    const known = this.choices().find((choice) => choice.to === move.from)
    if (known !== undefined) await this.movedOn(known, move.to)
    else await this.left(move)
  }

  /** `session.liveness`: the terminal that was asked about is gone. */
  async detached(sessionId: string): Promise<void> {
    const choice = this.choices().find(({ to }) => to === sessionId)
    if (choice !== undefined) await this.end(choice, '那个终端已经退出。本话题仍对应原来的对话。')
  }

  /** `binding.changed`: the conversation that was asked about got a topic of its own. */
  async bound(sessionId: string, threadId: string): Promise<void> {
    const choice = this.choices().find(({ to }) => to === sessionId)
    if (choice !== undefined && choice.threadId !== threadId) await this.end(choice, OWN_TOPIC)
  }

  /** Whether a topic may yet follow to `sessionId`, which gets none of its own before that is chosen. */
  awaited(sessionId: string): boolean {
    return this.choices().some(({ to }) => to === sessionId)
  }

  /** `inbound.veto`: a message sent in a topic whose choice stands; a card that could not be sent is tried again. */
  async veto(context: InboundContext): Promise<string | undefined> {
    const threadId = this.parts.ctx.use(inbound).get(context.key)?.threadId ?? null
    if (threadId === null || this.choice(threadId) === undefined) return undefined
    await this.asking.get(threadId)
    const choice = this.choice(threadId)
    if (choice === undefined) return undefined
    if (choice.cardId !== null) return CHOOSE_FIRST
    this.askSoon(threadId)
    return CHOOSE_SOON
  }

  /** "继续用本话题": the topic goes to the conversation the terminal is on now, taken over; the old one has none left. */
  async follow(action: CardAction): Promise<CardAnswer> {
    const choice = await this.ready(action)
    if (choice === undefined) return SETTLED
    const { ctx, store } = this.parts
    if (this.hidden(choice.to)) {
      store.delete(`${FOLLOW}${choice.threadId}`)
      return { card: settledCard(WENT_OUT) }
    }
    ctx.use(transaction).transaction(() => {
      ctx.use(bindings).rebind(choice.threadId, choice.to)
      ctx.use(takeover).set(choice.to, true, 'follow')
      ctx.use(takeover).set(choice.from, false, 'follow')
      store.delete(`${FOLLOW}${choice.threadId}`)
    })
    return { toast: { kind: 'success', text: '本话题已跟到新对话' }, card: settledCard('本话题已跟到终端里的新对话。') }
  }

  /** "不用": the topic stays with the old conversation. */
  stay(action: CardAction): CardAnswer {
    const choice = this.clicked(action)
    if (choice === undefined) return SETTLED
    this.parts.store.delete(`${FOLLOW}${choice.threadId}`)
    background(this.parts, 'takeover.topic-failed', () => this.switch.turnNow(choice.to))
    return { toast: { kind: 'success', text: '本话题仍对应原来的对话' }, card: settledCard(STAYS) }
  }

  /** Goes on with the choices whose card did not go out: after a restart, or once Feishu is back. */
  makeUp(): void {
    for (const { threadId, cardId } of this.choices()) if (cardId === null) this.askSoon(threadId)
  }

  stop(): void {
    for (const cancel of this.cancels) cancel()
  }

  /** The terminal a choice is about went on to `to`: the choice is about that conversation now, if it can be. */
  private async movedOn(choice: Choice, to: string): Promise<void> {
    if (to === choice.from) await this.end(choice, '终端回到了原来的对话，本话题照旧跟着它。')
    else if (this.hidden(to)) await this.end(choice, WENT_OUT)
    else if (this.parts.ctx.use(bindings).get(to) !== undefined) await this.end(choice, OWN_TOPIC)
    else this.put({ ...choice, to })
  }

  /** The terminal of a conversation taken over in a topic went to `to`: asks, or says it went to another topic's. */
  private async left({ from, to }: SessionMoved): Promise<void> {
    const { ctx } = this.parts
    const binding = ctx.use(bindings).get(from)
    if (binding === undefined || !this.topics.enabled(from)) return
    if (this.hidden(to)) {
      await this.topics.say(from, WENT_OUT)
      return
    }
    if (ctx.use(bindings).get(to) !== undefined) {
      const session = ctx.use(sessions).get(to)
      await this.topics.say(
        from,
        `这个终端换到了另一个会话${titleOf(session, this.topics.isInGroup(from))}，它有自己的话题。`,
      )
      return
    }
    const before = this.choice(binding.threadId)
    this.put({ threadId: binding.threadId, from, to, cardId: null })
    this.askSoon(binding.threadId)
    if (before !== undefined) await this.grey(before, '终端又换了对话，请看下面新的卡片。')
  }

  /** Whether Feishu must not be told of the conversation (`security.dirs`). */
  private hidden(sessionId: string): boolean {
    const session = this.parts.ctx.use(sessions).get(sessionId)
    return session === undefined || !this.topics.admitted(session)
  }

  private askSoon(threadId: string): void {
    if (this.asking.has(threadId)) return
    const asked = new Promise<void>((resolve) => {
      const cancel = this.parts.clock.setTimeout(() => {
        this.cancels.delete(cancel)
        background(this.parts, 'takeover.ask-failed', () => this.ask(threadId).finally(resolve))
      }, SETTLE_MS)
      this.cancels.add(cancel)
    })
    this.asking.set(threadId, asked)
    void asked.then(() => this.asking.delete(threadId))
  }

  /** Sends the card, unless there is nothing to choose: another terminal has the old conversation, or this one is gone. */
  private async ask(threadId: string): Promise<void> {
    const { ctx, store } = this.parts
    const choice = this.choice(threadId)
    const binding = ctx.use(bindings).byThread(threadId)
    if (choice === undefined || choice.cardId !== null) return
    if (binding === undefined || this.liveness(choice.from) !== 'detached' || this.liveness(choice.to) === 'detached') {
      store.delete(`${FOLLOW}${threadId}`)
      return
    }
    const content = { card: followCard(threadId) }
    const { messageId } = await ctx
      .use(feishu)
      .reply(binding.rootMessageId, binding.chatId, content, { inThread: true })
    const now = this.choice(threadId)
    if (now === undefined) await this.grey({ ...choice, cardId: messageId }, STAYS)
    else this.put({ ...now, cardId: messageId })
  }

  private liveness(sessionId: string): Session['liveness'] | undefined {
    return this.parts.ctx.use(sessions).get(sessionId)?.liveness
  }

  /** The choice no longer stands, for the reason `text` gives. */
  private async end(choice: Choice, text: string): Promise<void> {
    this.parts.store.delete(`${FOLLOW}${choice.threadId}`)
    await this.grey(choice, text)
  }

  private async grey({ cardId }: Choice, text: string): Promise<void> {
    if (cardId !== null) await this.parts.ctx.use(feishu).patch(cardId, settledCard(text))
  }

  /** The choice the card clicked asks for, the sync progress of the conversation its terminal is on at the end. */
  private async ready(action: CardAction): Promise<Choice | undefined> {
    let choice = this.clicked(action)
    let to: string | undefined
    while (choice !== undefined && choice.to !== to) {
      to = choice.to
      await this.switch.toEnd(to)
      choice = this.clicked(action)
    }
    return choice
  }

  /** The choice the card clicked asks for, while it stands. */
  private clicked({ cardId, value }: CardAction): Choice | undefined {
    const choice = this.choice(textAt(value, 'threadId'))
    return choice?.cardId === cardId ? choice : undefined
  }

  private choice(threadId: string): Choice | undefined {
    return this.parts.store.get(`${FOLLOW}${threadId}`) as Choice | undefined
  }

  private choices(): Choice[] {
    return this.parts.store.list().flatMap(({ key, value }) => (key.startsWith(FOLLOW) ? [value as Choice] : []))
  }

  private put(choice: Choice): void {
    this.parts.store.set(`${FOLLOW}${choice.threadId}`, { ...choice })
  }
}

const OWN_TOPIC = '终端现在的对话已有自己的话题。本话题仍对应原来的对话。'
const STAYS = '本话题仍对应原来的对话。'

/** What a click on a card that was answered, or no longer holds, is answered. */
const SETTLED: CardAnswer = { toast: { kind: 'info', text: '这张卡片已经处理过，或者已失效' } }

function titleOf(session: Session | undefined, inGroup: boolean): string {
  return session === undefined ? '' : `“${nameOf(session, inGroup)}”`
}
