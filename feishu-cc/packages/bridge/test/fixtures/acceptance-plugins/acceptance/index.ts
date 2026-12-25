// The acceptance fixture (M5 ticket 33; spec §19 "M5 的验收运行器"): a fake agent adapter, written as the host seam's
// fake adapter is (test/fixtures/wiring-plugins/adapter), which the acceptance runner (dev/acceptance.ts) puts beside
// the `feishu` plugin to run M5's exit on the test app, and its self-test on the local fake Feishu
// (test/acceptance-run.ts). What it sends to Feishu is in test/fixtures/acceptance.ts.
//
// It reads `security`. While the allowlist is empty, as the runner starts it (spec §16.3 "配对"), it taps its hooks and
// does nothing more: a topic's header card goes to the main chat, the first open_id of the allowlist, and there is
// none. Pairing writes the allowlist, and the fixture, which reads that section, gets a new generation (spec §5.2 "配置
// 驱动"): one that sees an allowlist registers the fake session in its setup(), taken over and attached, by a fixed ID,
// so that every later generation registers the same session, whose binding stays. It asks for the session's topic
// once it is live: when config.changed says `security` changed, it calls bindings.ensure, which makes the topic only
// while the session has none. Not from setup(): the core calls topic.create on the root, where a call sees live
// generations only (kernel spec §8.2 "Visibility"), so a topic asked for while this generation is staged would be
// answered by the one before it, which has no allowlist, or at the start by nobody. So a run that starts with an
// allowlist already written (none of the runner's: it writes it empty) has its topic made at the next change of the
// section.
//
// - topic.create: the simplest header card, sent to the main chat ({ user }, the allowlist's first), and a fixed
//   sentence replied to it, which opens the topic; both P1 (spec §8.4).
// - agent.adapter, for its agent kind: told that the commands its session may list changed, it lists them, confirms
//   each and runs it (protocol rules 4 to 6), one at a time in the queue's order: 卡片, 流式 and 历史 are commands, and
//   anything else it answers with 收到：<原文>, each in the topic, replying to its header card; then it reports it
//   accepted, or failed with why.
// - card.action, for its button's action: a toast, and the next card in place of the one clicked; for the button of a
//   long stream's card, a toast and that card as it is now (the plugin leaves the card out while it streams).
// - the long stream's commands (LONG, M5 ticket 34): card #n a stream whose handle the generation keeps open, written
//   by later commands, each answered in the topic with whether its write went in.
// Each of these it logs, so that the bridge's log shows what it did.

import {
  type AdapterAnswer,
  type AdapterRequest,
  type Binding,
  bindings,
  type BindingsService,
  type CardAction,
  type CardAnswer,
  delivery,
  type DeliveryService,
  type FactoryInput,
  host,
  type Listed,
  type PluginLog,
  type PluginModule,
  type Result,
  sessions,
  type SessionsService,
  takeover,
  type TakeoverService,
  type Thread,
} from '../../../../src/host/contract.ts'
import {
  type Card,
  type Content,
  feishu,
  type FeishuService,
  type StreamHandle,
} from '../../../../src/plugins/feishu/contract.ts'
import {
  AGENT,
  buttonCard,
  clicksOf,
  COMMANDS,
  echoOf,
  flipped,
  FLIP,
  FRAMES,
  headerCard,
  historyText,
  INSTANCE,
  LONG,
  LONG_CLICK,
  type LongCommand,
  longCard,
  longClicked,
  longCommand,
  longText,
  BURST,
  OPENING,
  REGISTRATION,
  SESSION,
  streamFrame,
} from '../../acceptance.ts'

/** What a generation of the fixture works with: the person it serves, if any, its log, and the services it calls. */
interface Parts {
  /** The first open_id of the allowlist the generation was built with; undefined while it is empty. */
  readonly user: string | undefined
  readonly log: PluginLog
  /** Aborted once the generation is disposed: its commands still to run are left to the next. */
  readonly signal: AbortSignal
  readonly feishu: FeishuService
  readonly bindings: BindingsService
  readonly delivery: DeliveryService
}

/** A long stream's card as the generation keeps it: its handle, still open, and what its card shows. */
interface Long {
  readonly handle: StreamHandle
  readonly lines: string[]
  /** How many elements 整卡写 added. */
  added: number
}

/** One generation of the fixture: what its hooks do. */
class Fixture {
  private readonly parts: Parts
  /** The runs of the session's commands asked for so far, one after another. */
  private running: Promise<void>
  /** The long streams' cards this generation sent, by their number, from 1, while their handles are open. */
  private readonly longs: Map<number, Long>
  /** How many long streams this generation sent. */
  private sentLongs: number

  constructor(parts: Parts) {
    this.parts = parts
    this.running = Promise.resolve()
    this.longs = new Map()
    this.sentLongs = 0
  }

  /** agent.adapter: told its session's commands changed, it runs them; it starts no session (spec §6.2). */
  adapt(request: AdapterRequest): AdapterAnswer {
    if (request.op === 'spawn') return { failed: '验收夹具不开新会话' }
    if (request.op === 'listableChanged' && request.sessionId === SESSION) this.kick()
    return true
  }

  /**
   * topic.create, for the fake session while the allowlist names someone: the header card to the main chat, and the
   * fixed sentence replied to it in a topic, which is the session's. Nothing for any other.
   */
  async topic(sessionId: string): Promise<Thread | undefined> {
    const { user, feishu: service, log } = this.parts
    if (sessionId !== SESSION || user === undefined) return undefined
    const header = await service.send({ user }, { card: headerCard() }, { priority: 'P1' })
    const options = { inThread: true, priority: 'P1' } as const
    const opened = await service.reply(header.messageId, header.chatId, { text: OPENING }, options)
    if (opened.threadId === null) throw new Error('飞书回第一条回复时没有给话题')
    const thread: Thread = { chatId: header.chatId, rootMessageId: header.messageId, threadId: opened.threadId }
    log.write('info', 'topic.created', { session: SESSION, detail: { ...thread } })
    return thread
  }

  /** config.changed: once `security` changed, the fake session gets its topic, unless it has one or there is no user. */
  changed(security: unknown): void {
    if (security !== undefined && this.parts.user !== undefined) void this.ensure()
  }

  /** card.action, for the fixture's button: the toast, and the next card. */
  flip(action: CardAction): CardAnswer {
    const clicks = clicksOf(action.value)
    const detail = { cardId: action.cardId, operator: action.operator, clicks: clicks + 1 }
    this.parts.log.write('info', 'card.flipped', { session: SESSION, detail })
    return flipped(clicks)
  }

  /**
   * card.action, for the button of a long stream's card: the toast, and the card as it shows now while it is open; after
   * `hold` ms when the button's value says so (HOLD_MS), in real time, a line written to the card meanwhile.
   */
  async longClick(action: CardAction): Promise<CardAnswer> {
    const n = clicksOf(action.value, 'n')
    const hold = clicksOf(action.value, 'hold')
    const detail = { cardId: action.cardId, operator: action.operator, n, hold }
    this.parts.log.write('info', 'long.clicked', { session: SESSION, detail })
    const long = this.longs.get(n)
    if (hold > 0) {
      if (long !== undefined) void this.writeWhileClicked(n, long)
      await new Promise((resolve) => setTimeout(resolve, hold))
    }
    return longClicked(long === undefined ? undefined : this.cardOf(n, long))
  }

  /**
   * Writes a line to card #n while the click on its button is held, the callback's interaction open (ticket 28's
   * 200810, which the handle retries 1, 2 and 4 s apart), and logs whether it went in.
   */
  private async writeWhileClicked(n: number, long: Long): Promise<void> {
    long.lines.push(`第 ${String(long.lines.length + 1)} 行：${LONG_CLICK_LINE}`)
    let failed: string | undefined
    try {
      await long.handle.write(this.cardOf(n, long))
    } catch (error) {
      failed = error instanceof Error ? error.message : String(error)
    }
    const detail = { n, op: 'click', ...(failed === undefined ? {} : { failed }) }
    this.parts.log.write(failed === undefined ? 'info' : 'warn', 'long.written', { session: SESSION, detail })
  }

  /** bindings.ensure for the fake session, logged: the topic it is bound to, or why there is none. */
  private async ensure(): Promise<void> {
    try {
      const binding = await this.parts.bindings.ensure(SESSION)
      this.parts.log.write('info', 'topic.ensured', { session: SESSION, detail: { threadId: binding.threadId } })
    } catch (error) {
      this.parts.log.write('error', 'topic.failed', { session: SESSION, error })
    }
  }

  /** Runs the session's commands once those asked for before have run. */
  private kick(): void {
    this.running = this.running
      .then(async () => this.drain())
      .catch((error: unknown) => {
        this.parts.log.write('error', 'commands.failed', { session: SESSION, error })
      })
  }

  /** Lists the session's commands and runs each it may start, in order, while the generation lives. */
  private async drain(): Promise<void> {
    const { delivery: service, signal } = this.parts
    for (const command of service.listable(SESSION)) {
      if (signal.aborted) return
      if (service.confirm(command.id, INSTANCE, true).decision !== 'execute') continue
      service.report(command.id, await this.run(command))
    }
  }

  /** Runs `command` in the session's topic, and says what came of it as protocol rule 6 does. */
  private async run(command: Listed): Promise<Result> {
    const { bindings: service, log } = this.parts
    try {
      const topic = service.get(SESSION)
      if (topic === undefined) throw new Error('假会话还没有话题')
      const ran = await this.act(command.text, topic)
      log.write('info', 'command.ran', { session: SESSION, detail: { id: command.id, ran } })
      return { outcome: 'accepted' }
    } catch (error) {
      log.write('error', 'command.failed', { session: SESSION, error, detail: { id: command.id } })
      return { outcome: 'failed', error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Does what `text` asks in `topic`: one of the three commands, or the echo. Says which it did. */
  private async act(text: string, topic: Binding): Promise<string> {
    const long = longCommand(text)
    if (long !== undefined) return this.long(long, topic)
    switch (text.trim()) {
      case COMMANDS.card:
        await this.reply(topic, { card: buttonCard(0) })
        return 'card'
      case COMMANDS.stream:
        await this.stream(topic)
        return 'stream'
      case COMMANDS.history:
        await this.reply(topic, { text: historyText(await this.parts.feishu.history({ thread: topic.threadId })) })
        return 'history'
      default:
        await this.reply(topic, { text: echoOf(text) })
        return 'echo'
    }
  }

  /** Replies `content` to the topic's header card, in the topic. */
  private async reply(topic: Binding, content: Content): Promise<void> {
    await this.parts.feishu.reply(topic.rootMessageId, topic.chatId, content, { inThread: true })
  }

  /** A streaming card in the topic, written frame by frame, each once the one before is, and then closed. */
  private async stream(topic: Binding): Promise<void> {
    const to = { reply: topic.rootMessageId, chatId: topic.chatId, inThread: true }
    const handle = await this.parts.feishu.stream(to, streamFrame(0))
    for (let n = 1; n < FRAMES; n += 1) await handle.write(streamFrame(n))
    await handle.close()
  }

  /**
   * A long stream command, answered in the topic with whether its write went in (none for a card sent): says which it
   * did, with the card's number. A write that fails is answered, not thrown: the run goes on to the next command.
   */
  private async long(command: LongCommand, topic: Binding): Promise<string> {
    if (command.op === 'open') return this.openLong(topic)
    const n = command.n ?? this.sentLongs
    const long = this.longs.get(n)
    let failed: string | undefined
    try {
      if (long === undefined) throw new Error(`这一代没有开着的第 ${String(n)} 张长流式卡片`)
      await this.writeLong(command.op, n, long)
    } catch (error) {
      failed = error instanceof Error ? error.message : String(error)
    }
    this.parts.log.write(failed === undefined ? 'info' : 'warn', 'long.written', {
      session: SESSION,
      detail: { n, op: command.op, ...(failed === undefined ? {} : { failed }) },
    })
    await this.reply(topic, { text: longText(n, command.op, failed) })
    return `long-${command.op}`
  }

  /** 长流式: card #n, its handle kept open. */
  private async openLong(topic: Binding): Promise<string> {
    this.sentLongs += 1
    const n = this.sentLongs
    const lines = [`第 1 行：${LONG_OPENED}`]
    const to = { reply: topic.rootMessageId, chatId: topic.chatId, inThread: true }
    const handle = await this.parts.feishu.stream(to, longCard(n, lines, 0))
    this.longs.set(n, { handle, lines, added: 0 })
    this.parts.log.write('info', 'long.opened', { session: SESSION, detail: { n, messageId: handle.messageId } })
    return 'long-open'
  }

  /** Writes what `op` asks to card #n: a line, an element, BURST lines, or streaming off. */
  private async writeLong(op: 'write' | 'whole' | 'burst' | 'close', n: number, long: Long): Promise<void> {
    if (op === 'close') {
      await long.handle.close()
      this.longs.delete(n)
      return
    }
    if (op === 'whole') long.added += 1
    const count = op === 'burst' ? BURST : 1
    for (let i = 0; i < count; i += 1) {
      long.lines.push(`第 ${String(long.lines.length + 1)} 行：${LONG[op]}`)
      await long.handle.write(this.cardOf(n, long))
    }
  }

  /** What card #n shows now. */
  private cardOf(n: number, long: Long): Card {
    return longCard(n, long.lines, long.added)
  }
}

/** The line written to a long stream's card while a click on its button is held. */
const LONG_CLICK_LINE = '点击还没应答时写的'

/** The first line of a long stream's card. */
const LONG_OPENED = '建卡片，流式模式开着，句柄不关'

/** Registers the fake session, taken over and attached, as an adapter reports a session it holds (protocol rule 17). */
function register(service: SessionsService, switches: TakeoverService, log: PluginLog, user: string): void {
  service.upsert(REGISTRATION)
  service.setLiveness(SESSION, 'attached')
  switches.set(SESSION, true, AGENT)
  log.write('info', 'session.registered', { session: SESSION, detail: { user } })
}

function createAcceptance({ config, log }: FactoryInput<'security'>) {
  const user = config.security.allowlist[0]
  return host.plugin({
    name: 'acceptance',
    version: '1.0.0',
    deps: [feishu, sessions, bindings, takeover, delivery],
    setup(ctx) {
      const services = { feishu: ctx.use(feishu), bindings: ctx.use(bindings), delivery: ctx.use(delivery) }
      const fixture = new Fixture({ user, log, signal: ctx.signal, ...services })
      if (user !== undefined) register(ctx.use(sessions), ctx.use(takeover), log, user)
      return {
        'agent.adapter': { [AGENT]: (request: AdapterRequest) => fixture.adapt(request) },
        'topic.create': async (sessionId: string) => fixture.topic(sessionId),
        'card.action': {
          [FLIP]: (action: CardAction) => fixture.flip(action),
          [LONG_CLICK]: async (action: CardAction) => fixture.longClick(action),
        },
        'config.changed': (changed) => {
          fixture.changed(changed.security)
        },
      }
    },
  })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createAcceptance }
