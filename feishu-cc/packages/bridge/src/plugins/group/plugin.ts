// The `group` plugin's constructor (spec §15.4): the person works with Claude in a group. A message of theirs that
// mentions the bot opens a session under it, in a topic of the group, given what was said there before; in the topic,
// each message that mentions the bot goes to its session as one of a one-to-one topic does, by the core's entry. Only
// the people on `security.allowlist` are heard; what others say is at most quoted to the session (context.ts).
//
// A new session needs a directory. It is asked for in the one-to-one chat, the first time in each group, and kept for
// the next. The card in the group is the one the session is opened by: what becomes of the request is told on it by the
// `inbound` plugin, and it becomes the header card of the session (`takeover`), as a form's does (new-session/plugin.ts).

import {
  bindings,
  type BindingsService,
  type CardAction,
  type CardAnswer,
  type Clock,
  type Draft,
  type FactoryInput,
  host,
  inbound,
  type InboundContext,
  type InboundService,
  pathOf,
  type PluginLog,
  sessions,
  type SessionsService,
} from '../../host/contract.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { argument } from '../../ui/card.ts'
import { show } from '../../ui/show.ts'
import { type Card, feishu, feishuInbound, type FeishuService, type GroupMessage } from '../feishu/contract.ts'
import { NO_AUDIO } from '../inbound/contract.ts'
import { attached } from '../inbound/rewrite.ts'
import { type Computer, directories, directoryOf, type Filled, filledIn } from '../new-session/form.ts'
import { type Ask, Asks } from './asks.ts'
import { askCard, formCard, isEmpty, startedCard, SUBMIT } from './cards.ts'
import { between, firstPrompt, laterPrompt } from './context.ts'
import type { Place, ReadChat, Said } from './lark.ts'

/** What the plugin is told of the computer, and how it reads a group. */
export interface GroupPorts {
  readonly agent: string
  readonly home: string
  readonly readChat: ReadChat
}

interface Parts extends GroupPorts {
  readonly clock: Clock
  readonly log: PluginLog
  readonly asks: Asks
  readonly dirs: readonly string[]
  /** Who is heard; the first is the person whose one-to-one chat it is. */
  readonly people: readonly string[]
  readonly feishu: FeishuService
  readonly inbound: InboundService
  readonly bindings: BindingsService
  readonly sessions: SessionsService
}

/** What a request of attachments alone asks. */
const WORDLESS = '看一下我发的附件，用一句话说你的理解，别做别的，等我下一句。'
const OFFLINE = '电脑刚才不在线，这句话没有执行。还需要的话，请再 @我 说一次。'
const OPENING = '会话还在开，这句话没有执行。开好后请再说一次。'
const ADDED = '记下了，和上一句一起。在单聊里选好目录就开始。'

class Group {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  /** A message of a group. The work goes on behind the hook, which would be cut off; what fails is logged. */
  hear(message: GroupMessage): void {
    const { log, people } = this.parts
    const { messageId, sender, chatId, bots } = message
    if (bots.length === 0) return
    if (!people.includes(sender)) {
      log.write('info', 'group.ignored', { detail: { messageId, sender, chatId } })
      return
    }
    void this.take({ ...message, text: withoutMentions(message) }).catch((error: unknown) => {
      log.write('error', 'group.failed', { error, detail: { messageId, chatId } })
    })
  }

  private async take(message: GroupMessage): Promise<void> {
    const { asks, bindings: bound, clock, inbound: entry } = this.parts
    const { messageId, threadId, attachments } = message
    // Said in the topic its session has since: Feishu may deliver the request once more.
    if (asks.took(messageId)) return
    if (threadId !== null && bound.byThread(threadId) !== undefined) {
      await entry.claim(message)
      return
    }
    asks.take(messageId, clock.now())
    if (pathOf(message, clock.now()).path !== 'live') return this.say(message, OFFLINE)
    if (attachments.some(({ kind }) => kind === 'audio')) return this.say(message, NO_AUDIO)
    const before = threadId === null ? undefined : asks.inTopic(threadId)
    if (before === undefined || !(await this.goesOn(message, ...before))) await this.ask(message)
  }

  /** Whether `message` belongs to `ask`, whose session is not there yet: said once more before it began, or too early. */
  private async goesOn(message: GroupMessage, card: string, ask: Ask): Promise<boolean> {
    const { asks, inbound: entry } = this.parts
    if (ask.started) {
      const state = entry.get(`spawn:${card}`)?.state
      if (state === undefined || !['received', 'queued', 'sent', 'submitting'].includes(state)) return false
      await this.say(message, OPENING)
      return true
    }
    if (/^\/new(\s|$)/.test(message.text)) return false
    const text = joined(ask.text, message.text)
    // What a message carries is downloaded by that message, and a request has one.
    if (message.attachments.length > 0) return false
    asks.set(card, { ...ask, text })
    await this.say(message, ADDED)
    return true
  }

  /** A request: its card in the group, then its session, or the form that asks where. */
  private async ask(message: GroupMessage): Promise<void> {
    const { asks, clock, feishu: service, log } = this.parts
    const { messageId, chatId, threadId, createTime, attachments } = message
    const anew = /^\/new(\s|$)/.test(message.text)
    const text = anew ? message.text.slice('/new'.length).trim() : message.text
    const known = anew ? undefined : this.dirOf(chatId)
    const direct = known !== undefined && !isEmpty({ text, attachments })
    const line = direct ? '收到，正在开会话' : '收到，等在单聊里选好目录就开始'
    const options = { inThread: true, uuid: `group-${messageId}` }
    const replied = await service.reply(messageId, chatId, { card: askCard(line, { text, attachments }) }, options)
    if (replied.threadId === null) throw new Error('Feishu gave no topic for the card')
    const card = replied.messageId
    const topic = replied.threadId
    const ask = { messageId, chatId, threadId, topic, createTime, text, attachments, started: false, at: clock.now() }
    asks.set(card, ask)
    log.write('info', 'group.asked', { detail: { messageId, chatId, card, topic, direct }, content: { text } })
    if (direct) await this.start(card, ask, known)
    else await this.sendForm(card, ask)
  }

  /** The directory kept for the group `chatId`, while a session may still be opened there. */
  private dirOf(chatId: string): string | undefined {
    const kept = this.parts.asks.dirOf(chatId)
    if (kept === undefined) return undefined
    const found = directoryOf({ dir: kept, path: '', text: '' }, this.computer)
    return 'cwd' in found ? found.cwd : undefined
  }

  private async sendForm(card: string, ask: Ask): Promise<void> {
    const { feishu: service, people } = this.parts
    const [user] = people
    if (user === undefined) return
    try {
      await service.send({ user }, { card: this.form(card, ask) }, { uuid: `form-${card}` })
    } catch (error) {
      await show(this.parts, 'group.not-shown', card, askCard('没能在单聊里发出选目录的卡片。请再 @我 说一次。', ask))
      throw error
    }
  }

  /** The form with `filled`; else with the directory kept for the group, or the first one, chosen. */
  private form(card: string, ask: Ask, filled?: Filled, trouble?: string): Card {
    const { clock, dirs: configured, home, sessions: known } = this.parts
    const listed = directories(configured, known.list(), this.computer)
    const kept = this.dirOf(ask.chatId)
    const dirs = kept === undefined ? listed : [kept, ...listed.filter((dir) => dir !== kept)]
    const fresh = { dir: dirs[0] ?? '', path: '', text: '' }
    const wrong = trouble === undefined ? {} : { trouble }
    return formCard({ card, ask, dirs, filled: filled ?? fresh, home, at: clock.now(), ...wrong })
  }

  /** "开始" on the form: it comes back when something is wrong with it. */
  submit(action: CardAction): CardAnswer {
    const { asks, home } = this.parts
    const card = argument(action.value, 'card')
    const ask = typeof card === 'string' ? asks.get(card) : undefined
    if (typeof card !== 'string' || ask === undefined || ask.started) return CHANGED
    const filled = filledIn(action)
    const found = directoryOf(filled, this.computer)
    // What was added in the topic since goes after what the form says.
    const asked = { ...ask, text: joined(filled.text, ask.text) }
    if ('trouble' in found) return { card: this.form(card, ask, filled, found.trouble) }
    if (isEmpty(asked)) return { card: this.form(card, ask, filled, '还没有写要做什么。') }
    void this.start(card, asked, found.cwd)
    return { card: startedCard(asked, found.cwd, home) }
  }

  /** Has the core open the session of `ask` in `cwd`, and keeps `cwd` for the group. */
  private async start(card: string, ask: Ask, cwd: string): Promise<void> {
    const { agent, asks, inbound: entry, log } = this.parts
    const text = ask.text === '' ? WORDLESS : ask.text
    try {
      asks.set(card, { ...ask, started: true })
      asks.setDir(ask.chatId, cwd)
      const form = { cardId: card, messageId: null, path: 'new', agent, cwd, text, shared: true } as const
      const { outcome } = await entry.claimSpawn(form)
      log.write('info', 'group.started', { detail: { card, cwd, outcome } })
    } catch (error) {
      log.write('error', 'group.not-started', { error, detail: { card, cwd } })
      await show(
        this.parts,
        'group.not-shown',
        card,
        askCard('出错了，会话没有开成，详情记在电脑的日志里。请再 @我 说一次。', ask),
      )
    }
  }

  /**
   * What a session is given of `draft`, once the `inbound` plugin has written what the message carries after it: a
   * request, what it carried, and what was said in the group before; a later message, what others said in its topic
   * since the one before. A slash command goes as it is, and so does a message of no group.
   */
  async rewrite(draft: Draft, { key, kind }: InboundContext): Promise<Draft> {
    if (kind === 'slash') return draft
    const row = this.parts.inbound.get(key)
    if (row === undefined) return draft
    const ask = row.spawn === null || row.originCard === null ? undefined : this.parts.asks.get(row.originCard)
    if (ask !== undefined) return this.opens(draft, key, ask)
    return row.threadId === null ? draft : this.goesOnWith(draft, key, row.threadId)
  }

  /** `draft`, the request `ask`, as the first message of the session it opens. */
  private async opens(draft: Draft, key: string, ask: Ask): Promise<Draft> {
    const { asks, clock, feishu: service } = this.parts
    const { messageId, attachments, topic } = ask
    asks.hears(topic, key, messageId, clock.now())
    const [said, ...files] = await Promise.all([
      this.before(ask),
      ...attachments.map(async (one) => attached(one, await service.download(messageId, one.key, one.kind))),
    ])
    return { text: firstPrompt([draft.text, ...files].join('\n'), said) }
  }

  /** `draft`, said later in the topic `threadId`. */
  private async goesOnWith(draft: Draft, key: string, threadId: string): Promise<Draft> {
    const { asks, bindings, clock, feishu: service } = this.parts
    const topic = bindings.byThread(threadId)
    if (topic === undefined || !service.isGroup(topic.chatId)) return draft
    const after = asks.hears(threadId, key, key, clock.now())
    const said = (await this.read({ thread: threadId })) ?? []
    // What a bot says there is this session's own; what it was given before it knows.
    const others = between(said, after, key).filter(({ app }) => !app)
    return { text: laterPrompt(draft.text, others) }
  }

  /** What was said before `ask`: in its topic when it was said in one that has more, else in the chat. */
  private async before({ messageId, chatId, threadId, createTime }: Ask): Promise<readonly Said[] | undefined> {
    const inThread = threadId === null ? undefined : await this.read({ thread: threadId })
    const said = between(inThread ?? [], null, messageId)
    if (said.length > 0) return said
    const inChat = await this.read({ chat: chatId, until: createTime + 60_000 })
    return inChat && between(inChat, null, messageId)
  }

  /** What was said in `place`; undefined when it cannot be read, which is logged and stops nothing. */
  private async read(place: Place): Promise<readonly Said[] | undefined> {
    try {
      return await this.parts.readChat(place)
    } catch (error) {
      this.parts.log.write('warn', 'group.not-read', { error, detail: { ...place } })
      return undefined
    }
  }

  private async say({ messageId, chatId }: GroupMessage, text: string): Promise<void> {
    await this.parts.feishu.reply(messageId, chatId, { text }, { inThread: true, uuid: `group-${messageId}` })
  }

  private get computer(): Computer {
    return { home: this.parts.home, admits: (cwd) => this.parts.sessions.admits(cwd) }
  }
}

/** `words` and `more`, a line each, unless one is empty. */
function joined(words: string, more: string): string {
  return [words, more].filter((text) => text !== '').join('\n')
}

/** The text of `message` without the bots it mentions. */
function withoutMentions({ text, bots }: GroupMessage): string {
  return bots.reduce((left, name) => left.replaceAll(`@${name}`, ' '), text).trim()
}

const CHANGED: CardAnswer = { toast: { kind: 'warning', text: '这个请求已经开始，或者太久了' } }

/** The `group` plugin, versioned as the bridge is. */
export function createGroup(
  { config, clock, log, store }: FactoryInput<'security' | 'new_session'>,
  ports: GroupPorts,
) {
  return host.plugin({
    name: 'group',
    version: manifest.version,
    deps: [feishu, inbound, bindings, sessions],
    optional: [feishuInbound],
    after: ['inbound'],
    setup(ctx) {
      const group = new Group({
        ...ports,
        clock,
        log,
        asks: new Asks(store),
        dirs: config.new_session.dirs,
        people: config.security.allowlist,
        feishu: ctx.use(feishu),
        inbound: ctx.use(inbound),
        bindings: ctx.use(bindings),
        sessions: ctx.use(sessions),
      })
      return {
        'inbound.rewrite': (draft, context) => group.rewrite(draft, context),
        'card.action': { [SUBMIT]: (action: CardAction) => group.submit(action) },
        taps: (tap) => [
          tap(feishuInbound, (message) => {
            group.hear(message)
          }),
        ],
      }
    },
  })
}
