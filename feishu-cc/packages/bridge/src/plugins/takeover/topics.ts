// The topics of the sessions taken over (spec §8.4): making one, a header card in the main chat, which is the card of
// the form that opened the session when one did, and the opening note replied to it; keeping the header card what the
// session is now; and making up, once Feishu is back, for what could not be sent.
//
// Three kinds of key in the plugin's store: `wanted:<session>`, a session whose topic was asked for and is not there
// yet; `header:<root message>`, the header card as it was last put there, so that one that shows the same is not patched
// again, and one a failed patch left behind is; and `stopped:<session>`, since when the session was out of Feishu as its
// topic was told so.

import {
  bindings,
  inbound,
  type Inbound,
  NOT_ADMITTED,
  type Session,
  sessions,
  sync,
  takeover,
  type Thread,
} from '../../host/contract.ts'
import { feishu, type Replied } from '../feishu/contract.ts'
import { refused } from '../render/sheet.ts'
import { headerCard, hiddenCard, latestAnswer, type Opening, openingCard } from './cards.ts'
import { background, type Parts } from './parts.ts'

const WANTED = 'wanted:'
const HEADER = 'header:'
const STOPPED = 'stopped:'

/** A header card there: its message, and its chat, which is not known of a form's card. */
interface Header {
  readonly messageId: string
  readonly chatId: string | null
}

/** Whether `row` is the first message of a session a form opened, which waits for its topic on the form's card. */
function opens({ spawn, waitingFor, path }: Inbound): boolean {
  return path === 'new' && waitingFor === 'spawn' && spawn?.progress === 'arrived'
}

export class Topics {
  /** What the generation's other parts work with too. */
  readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  /**
   * topic.create: the header card in the main chat, and the opening note, which starts the topic; none before pairing.
   * For a session a form opened, the form's card becomes the header card (spec §8.4, §15.1).
   */
  async create(sessionId: string): Promise<Thread | undefined> {
    const { ctx, user } = this.parts
    const session = ctx.use(sessions).get(sessionId)
    if (user === undefined || session === undefined || !this.admitted(session)) return undefined
    const latest = latestAnswer(await ctx.use(sessions).history(sessionId, null))
    // With no progress yet, as for a session taken over from its first word on, its turns are still to be shown whole.
    const answer = ctx.use(sync).get(sessionId) === undefined ? undefined : latest
    // Its directory may be taken out of `security.dirs` meanwhile, while this generation drains.
    if (!this.admitted(session)) return undefined
    const first = ctx.use(inbound).list(sessionId, 'queued').find(opens)
    const header = await this.header(user, session, first?.originCard)
    if (!this.admitted(session)) {
      await ctx.use(feishu).patch(header.messageId, hiddenCard())
      return undefined
    }
    return this.open(user, header, session, { answer, first: first?.text })
  }

  /** Starts the topic of `session` under `header` with what `opening` says, in the chat with `user`. */
  private async open(user: string, header: Header, session: Session, opening: Opening): Promise<Thread> {
    const { messageId } = header
    // Made again after a crash, the topic of a form's card gets no second note: Feishu knows the first by its uuid.
    const options = { inThread: true, priority: 'P1', uuid: `topic-${messageId}` } as const
    const service = this.parts.ctx.use(feishu)
    const post = (said: Opening): Promise<Replied> =>
      service.reply(
        messageId,
        header.chatId ?? user,
        { card: openingCard(session, { ...said, inGroup: header.chatId === null }) },
        options,
      )
    // Without its note there is no topic: what Feishu will not have must not stand in the way.
    const without = (said: Opening) => (error: unknown) => {
      if (!refused(error)) throw error
      this.parts.log.write('warn', 'takeover.opening-refused', { session: session.sessionId, error })
      return post(said)
    }
    const replied = await post(opening)
      .catch(without({ ...opening, bare: true }))
      .catch(without({ first: opening.first }))
    const chatId = header.chatId ?? replied.chatId
    if (replied.threadId === null || chatId === null) throw new Error('Feishu gave no topic for the opening note')
    return { chatId, rootMessageId: messageId, threadId: replied.threadId }
  }

  /**
   * Puts the header card of `session` in place of `form`, or sends it when there is none or Feishu does not take that.
   * What is put on a form's card is not recorded as shown: the message it was for may still write on it until the topic
   * is bound, which has the card put there once more (`refresh`). Until then the form may be in a group, which only the
   * binding tells, so it is the header card of a group.
   */
  private async header(user: string, session: Session, form: string | null = null): Promise<Header> {
    const { ctx, store, log } = this.parts
    const taken = ctx.use(takeover).get(session.sessionId)
    const card = headerCard(session, taken)
    if (form !== null) {
      try {
        await ctx.use(feishu).patch(form, headerCard(session, taken, true), { priority: 'P1' })
        return { messageId: form, chatId: null }
      } catch (error) {
        if (!refused(error)) throw error
        log.write('warn', 'takeover.form-kept', { session: session.sessionId, error, detail: { form } })
      }
    }
    const sent = await ctx.use(feishu).send({ user }, { card }, { priority: 'P1' })
    store.set(`${HEADER}${sent.messageId}`, JSON.stringify(card))
    return sent
  }

  /** Makes the session's topic unless it has one; whether it has one now. When it cannot be made, `makeUp` tries again. */
  async ensure(sessionId: string): Promise<boolean> {
    const { ctx, store, log } = this.parts
    const key = `${WANTED}${sessionId}`
    try {
      store.set(key, true)
      await ctx.use(bindings).ensure(sessionId)
      store.delete(key)
      return true
    } catch (error) {
      log.write('warn', 'takeover.no-topic', { session: sessionId, error })
      return false
    }
  }

  /** The session's topic is wanted no more: its takeover was turned off before it was made. */
  unwanted(sessionId: string): void {
    this.parts.store.delete(`${WANTED}${sessionId}`)
  }

  /** The topics that could not be made, and every header card that no longer shows what its session is. */
  async makeUp(): Promise<void> {
    const { ctx, store } = this.parts
    for (const session of ctx.use(sessions).all()) this.refresh(session.sessionId)
    const wanted = store.list().filter(({ key }) => key.startsWith(WANTED))
    for (const { key } of wanted) {
      const sessionId = key.slice(WANTED.length)
      if (this.enabled(sessionId)) await this.ensure(sessionId)
      else store.delete(key)
    }
  }

  /** Has the session's header card show what the session is now; nothing when it does, or when it has no topic. */
  refresh(sessionId: string): void {
    const { ctx, store } = this.parts
    const binding = ctx.use(bindings).get(sessionId)
    const session = ctx.use(sessions).get(sessionId)
    if (binding === undefined || session === undefined) return
    const key = `${HEADER}${binding.rootMessageId}`
    const inGroup = ctx.use(feishu).isGroup(binding.chatId)
    const card = this.admitted(session) ? headerCard(session, ctx.use(takeover).get(sessionId), inGroup) : hiddenCard()
    const text = JSON.stringify(card)
    if (store.get(key) === text) return
    store.set(key, text)
    background(this.parts, 'takeover.header-failed', async () => {
      try {
        await ctx.use(feishu).patch(binding.rootMessageId, card)
      } catch (error) {
        store.delete(key)
        throw error
      }
    })
  }

  /** Whether the session's topic is in a group, where others read it. */
  isInGroup(sessionId: string): boolean {
    const { ctx } = this.parts
    const binding = ctx.use(bindings).get(sessionId)
    return binding !== undefined && ctx.use(feishu).isGroup(binding.chatId)
  }

  /** Says `text` in the one-to-one chat. */
  async sayAlone(text: string): Promise<void> {
    const { ctx, user } = this.parts
    if (user !== undefined) await ctx.use(feishu).send({ user }, { text })
  }

  /** Says `text` in the session's topic; nothing when it has none. */
  async say(sessionId: string, text: string): Promise<void> {
    const { ctx } = this.parts
    const binding = ctx.use(bindings).get(sessionId)
    if (binding === undefined) return
    await ctx.use(feishu).reply(binding.rootMessageId, binding.chatId, { text }, { inThread: true })
  }

  /**
   * Says in its topic, once, that a session is synced no more because its directory was taken out of `security.dirs`.
   * What was said is kept by when the takeover ended, so that one ended while no plugin ran, or while Feishu was out of
   * reach, is told of when the plugin makes up for what is undone.
   */
  tellStopped(): void {
    const { ctx, store } = this.parts
    for (const { sessionId, enabled, source, since } of ctx.use(takeover).list()) {
      const key = `${STOPPED}${sessionId}`
      if (enabled || source !== NOT_ADMITTED || store.get(key) === since) continue
      // One whose topic is still being made is told once it is there; one let in again meanwhile has nothing to be told.
      const session = ctx.use(sessions).get(sessionId)
      if (ctx.use(bindings).get(sessionId) === undefined || session === undefined || this.admitted(session)) continue
      store.set(key, since)
      background(this.parts, 'takeover.stopped-unsaid', async () => {
        try {
          await this.say(sessionId, '这个目录已设为不进飞书，已停止同步')
        } catch (error) {
          store.delete(key)
          throw error
        }
      })
    }
  }

  /** The session `sessionId`, when the core lists it. */
  listed(sessionId: string): Session | undefined {
    const session = this.parts.ctx.use(sessions).get(sessionId)
    return session?.forgottenAt === null ? session : undefined
  }

  /** Whether Feishu may be told of `session` (`security.dirs`). */
  admitted({ cwd }: Session): boolean {
    return this.parts.ctx.use(sessions).admits(cwd)
  }

  enabled(sessionId: string): boolean {
    return this.parts.ctx.use(takeover).get(sessionId)?.enabled === true
  }
}
