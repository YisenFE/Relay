// The M6 acceptance fixture (ticket 36; spec §19 "M6 的验收运行器"): what the acceptance run's `claude` run puts beside
// src/plugins/ (the real `claude-code` adapter) and the self-test's `feishu` on the local fake Feishu, in place of the
// M5 fixture, which is a fake adapter. It plays the plugins M7 brings, as far as the run needs them:
//
// - topic.create: the simplest header card to the main chat ({ user }, the allowlist's first), and a fixed sentence
//   replied to it, which opens the topic; both P1, as the M5 fixture does (spec §8.4).
// - session.registered: a session whose directory is A or B, or under either (test/fixtures/acceptance-m6.ts), is taken
//   over and bound to a topic (`bindings.ensure`), at each registration; any other session is left alone.
// - session.update, turn.completed, inbound.state, binding.changed and session.moved: each written as it is heard, a
//   line of JSON in `<home>/events.jsonl`, with the time on the bridge's clock (turn.completed added by ticket 42, for
//   the run's end of a turn and its interruption).
// - its live generation hands the run `delivery.cancel`, `inbound.claimSpawn` and the registering of a fake session
//   (acceptanceM6.actions), taken back once it stops.
//
// What it did it logs, so that the bridge's log shows it.

import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join, relative, isAbsolute } from 'node:path'
import {
  type Binding,
  bindings,
  type CompletedTurn,
  type BindingsService,
  delivery,
  type FactoryInput,
  host,
  inbound,
  type InboundChange,
  type PluginLog,
  type PluginModule,
  type Session,
  sessions,
  type SessionsService,
  type SessionMoved,
  type SessionUpdate,
  takeover,
  type TakeoverService,
  type Thread,
} from '../../../../src/host/contract.ts'
import { AGENT } from '../../../../src/plugins/claude-code/generation.ts'
import { feishu, type FeishuService } from '../../../../src/plugins/feishu/contract.ts'
import { headerCard, OPENING } from '../../acceptance.ts'
import { ACCEPTANCE_M6, acceptanceM6, EVENTS_FILE, type FakeSession, type M6Actions } from '../../acceptance-m6.ts'

/** What a generation of the fixture works with. */
interface Parts {
  /** The first open_id of the allowlist; undefined while it is empty, and then no topic is made. */
  readonly user: string | undefined
  readonly dirs: readonly string[]
  readonly events: string
  readonly now: () => number
  readonly log: PluginLog
  readonly feishu: FeishuService
  readonly sessions: SessionsService
  readonly bindings: BindingsService
  readonly takeover: TakeoverService
}

/** One generation of the fixture: what its hooks do. */
class Fixture {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  /** topic.create: the header card to the main chat, and the fixed sentence replied to it in a topic. */
  async topic(sessionId: string): Promise<Thread | undefined> {
    const { user, feishu: service, log } = this.parts
    if (user === undefined) return undefined
    const header = await service.send({ user }, { card: headerCard() }, { priority: 'P1' })
    const options = { inThread: true, priority: 'P1' } as const
    const opened = await service.reply(header.messageId, header.chatId, { text: OPENING }, options)
    if (opened.threadId === null) throw new Error('飞书回第一条回复时没有给话题')
    const thread: Thread = { chatId: header.chatId, rootMessageId: header.messageId, threadId: opened.threadId }
    log.write('info', 'topic.created', { session: sessionId, detail: { ...thread } })
    return thread
  }

  /** session.registered: a session of A or B taken over and bound to a topic; any other left alone. */
  async registered(session: Session): Promise<void> {
    if (!this.parts.dirs.some((dir) => within(dir, session.cwd))) return
    await this.adopt(session.sessionId)
  }

  /** Registers `fake` as the `claude-code` adapter's, detached; then takes it over and binds it. */
  async register(fake: FakeSession): Promise<Binding> {
    const { sessions: service, log } = this.parts
    service.upsert({ ...fake, agent: AGENT, kind: 'terminal', name: null, capabilities: [] })
    service.setLiveness(fake.sessionId, 'detached')
    log.write('info', 'fake.registered', { session: fake.sessionId, detail: { cwd: fake.cwd } })
    return this.adopt(fake.sessionId)
  }

  /** Writes one event heard, as a line of `<home>/events.jsonl`. */
  write(event: string, fields: Record<string, unknown>): void {
    appendFileSync(this.parts.events, `${JSON.stringify({ at: this.parts.now(), event, ...fields })}\n`)
  }

  /** Takes `sessionId` over and binds it to a topic, logged: the binding, or why there is none. */
  private async adopt(sessionId: string): Promise<Binding> {
    const { takeover: switches, bindings: service, log } = this.parts
    switches.set(sessionId, true, ACCEPTANCE_M6)
    try {
      const binding = await service.ensure(sessionId)
      log.write('info', 'topic.ensured', { session: sessionId, detail: { threadId: binding.threadId } })
      return binding
    } catch (error) {
      log.write('error', 'topic.failed', { session: sessionId, error })
      throw error
    }
  }
}

/** Whether `path` is `dir` or under it. */
function within(dir: string, path: string): boolean {
  const rest = relative(dir, path)
  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest))
}

function createAcceptanceM6({ config, log, clock, current }: FactoryInput<'security'>) {
  const { home, dirs } = acceptanceM6
  assert.ok(home !== undefined, 'the run set <home> before it started the bridge')
  return host.plugin({
    name: ACCEPTANCE_M6,
    version: '1.0.0',
    deps: [feishu, sessions, bindings, takeover, delivery, inbound],
    setup(ctx) {
      const services = {
        feishu: ctx.use(feishu),
        sessions: ctx.use(sessions),
        bindings: ctx.use(bindings),
        takeover: ctx.use(takeover),
      }
      const user = config.security.allowlist[0]
      const events = join(home, EVENTS_FILE)
      const fixture = new Fixture({ user, dirs, events, now: () => clock.now(), log, ...services })
      const [cancelling, claiming] = [ctx.use(delivery), ctx.use(inbound)]
      const actions: M6Actions = {
        cancel: (sessionId, promptId) => cancelling.cancel(sessionId, promptId),
        claimSpawn: (form) => claiming.claimSpawn(form),
        register: (fake) => fixture.register(fake),
      }
      void current.then(() => {
        if (!ctx.signal.aborted) acceptanceM6.actions = actions
      })
      ctx.signal.addEventListener('abort', () => {
        if (acceptanceM6.actions === actions) acceptanceM6.actions = undefined
      })
      return {
        'topic.create': async (sessionId: string) => fixture.topic(sessionId),
        'session.registered': async (session: Session) => fixture.registered(session),
        'session.update': (sessionId: string, update: SessionUpdate) => {
          fixture.write('session.update', { sessionId, update })
        },
        'turn.completed': (sessionId: string, turn: CompletedTurn) => {
          fixture.write('turn.completed', { sessionId, ...turn })
        },
        'inbound.state': (change: InboundChange) => {
          fixture.write('inbound.state', { change })
        },
        'binding.changed': (sessionId: string, binding: Binding | null) => {
          fixture.write('binding.changed', { sessionId, binding })
        },
        'session.moved': (moved: SessionMoved) => {
          fixture.write('session.moved', { ...moved })
        },
      }
    },
  })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createAcceptanceM6 }
