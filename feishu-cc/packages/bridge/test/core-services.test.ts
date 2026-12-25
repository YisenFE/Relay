// The core seam for the sync, questions, cards and config services (ticket 39): each action through its kernel token,
// as a fixture plugin that lists them in `deps` reaches them with ctx.use; the tables' constraints straight in SQLite;
// the writes of all three inside the core's transaction, committed or rolled back with a plugin store's.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NO_CONFIG_FILE } from '../src/core/config-service.ts'
import { Refused } from '../src/core/parts.ts'
import {
  cards,
  type CardsService,
  config,
  type ConfigService,
  host,
  type NewCard,
  type NewQuestion,
  questions,
  type QuestionsService,
  sync,
  type SyncService,
  type Transaction,
  transaction,
} from '../src/host/contract.ts'
import { coreWorld, thrownCause, type World } from './core-world.ts'

const START = Date.UTC(2026, 11, 9, 8, 0, 0)

/** The services of this ticket as a plugin reaches them. */
interface Reached {
  readonly transaction: Transaction
  readonly sync: SyncService
  readonly questions: QuestionsService
  readonly cards: CardsService
  readonly config: ConfigService
}

/** A core world with a plugin that lists the four services in `deps` and keeps the facades its setup got. */
async function world(t: { after(fn: () => unknown): void }): Promise<World & { reached: Reached }> {
  let reached: Reached | undefined
  const reader = host.plugin({
    name: 'reader',
    version: '1.0.0',
    deps: [transaction, sync, questions, cards, config],
    setup(ctx) {
      reached = {
        transaction: ctx.use(transaction),
        sync: ctx.use(sync),
        questions: ctx.use(questions),
        cards: ctx.use(cards),
        config: ctx.use(config),
      }
    },
  })
  const w = await coreWorld(t, { plugins: [reader] })
  assert.ok(reached, 'the reader activated')
  return Object.assign(w, { reached })
}

/** A question about tool call `toolUseId` of session s1, named `questionId`. */
function asked(questionId: string, toolUseId: string | null, sessionId = 's1'): NewQuestion {
  return {
    questionId,
    sessionId,
    toolUseId,
    kind: 'choice',
    cardMessageId: null,
    payload: { question: `which, ${questionId}?`, options: ['a', 'b'] },
  }
}

/** A turn card of session s1. */
function turnCard(messageId: string, more: Partial<NewCard> = {}): NewCard {
  return { messageId, sessionId: 's1', promptId: 'p1', role: 'turn', state: 'streaming', open: true, ...more }
}

test('the tables of ticket 39 take every value of their closed lists and refuse others, and hold one open question per tool call', async (t) => {
  const { db } = await world(t)
  let n = 0
  const question = (column: 'kind' | 'status', value: string) => {
    const row = { kind: 'choice', status: 'answered', [column]: value }
    db.prepare(
      `INSERT INTO questions (question_id, session_id, tool_use_id, kind, status, payload, opened_at)
       VALUES (?, 's', ?, ?, ?, '{}', 0)`,
    ).run(`q${String(n++)}`, `t${String(n)}`, row.kind, row.status)
  }
  for (const kind of ['choice', 'plan', 'notice']) question('kind', kind)
  for (const status of ['open', 'answered', 'expired']) question('status', status)
  assert.throws(() => {
    question('kind', 'other')
  }, /CHECK constraint failed/)
  assert.throws(() => {
    question('status', 'other')
  }, /CHECK constraint failed/)
  const card = (open: number) =>
    db
      .prepare(`INSERT INTO cards (message_id, role, state, open, recorded_at) VALUES (?, 'turn', 's', ?, 0)`)
      .run(`om_${String(n++)}`, open)
  card(0)
  card(1)
  assert.throws(() => card(2), /CHECK constraint failed/)
  const open = (id: string, session: string, toolUse: string | null) =>
    db
      .prepare(
        `INSERT INTO questions (question_id, session_id, tool_use_id, kind, status, payload, opened_at)
         VALUES (?, ?, ?, 'choice', 'open', '{}', 0)`,
      )
      .run(id, session, toolUse)
  open('o1', 's', 'toolu_1')
  assert.throws(() => open('o2', 's', 'toolu_1'), /UNIQUE constraint failed/)
  open('o3', 'other', 'toolu_1')
  open('o4', 's', null)
  open('o5', 's', null)
})

test('sync.advance moves a session progress to the entry and records the open card; get reads it; sessions apart', async (t) => {
  const w = await world(t)
  const s = w.reached.sync
  assert.equal(s.get('s1'), undefined)
  assert.deepEqual(s.advance('s1', 'u1', 'om_card1'), {
    sessionId: 's1',
    lastUuid: 'u1',
    openCardId: 'om_card1',
    syncedAt: START,
  })
  w.clock.advance(1000)
  s.advance('s1', 'u2', null)
  s.advance('s2', 'v1', 'om_other')
  assert.deepEqual(s.get('s1'), { sessionId: 's1', lastUuid: 'u2', openCardId: null, syncedAt: START + 1000 })
  assert.deepEqual(s.get('s2'), { sessionId: 's2', lastUuid: 'v1', openCardId: 'om_other', syncedAt: START + 1000 })
  assert.deepEqual(w.commits, [], 'no event')
})

test('sync.rebase moves the progress to the fork point and keeps the open card; a session never advanced is refused', async (t) => {
  const w = await world(t)
  const s = w.reached.sync
  s.advance('s1', 'u5', 'om_card')
  s.advance('s2', 'v1', null)
  w.clock.advance(1000)
  assert.deepEqual(s.rebase('s1', 'u3'), {
    sessionId: 's1',
    lastUuid: 'u3',
    openCardId: 'om_card',
    syncedAt: START + 1000,
  })
  assert.equal(s.get('s2')?.lastUuid, 'v1', 'another session stays')
  const refused = thrownCause(() => s.rebase('nobody', 'u1'))
  assert.ok(refused instanceof Refused)
  assert.match(refused.message, /nobody has no sync progress/)
  assert.equal(s.get('nobody'), undefined, 'nothing written')
})

test('questions.open opens a question; a second one on the same tool call is refused while the first is open', async (t) => {
  const w = await world(t)
  const q = w.reached.questions
  const first = q.open(asked('q1', 'toolu_1'))
  assert.deepEqual(first, { ...asked('q1', 'toolu_1'), status: 'open', answer: null, openedAt: START })
  assert.deepEqual(q.get('q1'), first)
  const twice = thrownCause(() => q.open(asked('q2', 'toolu_1')))
  assert.ok(twice instanceof Refused)
  assert.match(twice.message, /tool call toolu_1 has an open question already: q1/)
  assert.equal(q.get('q2'), undefined)
  const taken = thrownCause(() => q.open(asked('q1', 'toolu_9')))
  assert.ok(taken instanceof Refused)
  assert.match(taken.message, /question q1 exists already/)
  q.open(asked('q3', 'toolu_2'))
  q.open(asked('q4', 'toolu_1', 's2'))
  q.open(asked('q5', null))
  q.open(asked('q6', null))
  assert.equal(q.answer('q1', 'a').outcome, 'done')
  assert.equal(q.open(asked('q7', 'toolu_1')).status, 'open', 'the tool call has no open question any more')
  assert.deepEqual(w.commits, [], 'no event')
})

test('questions.answer answers an open question once; an answered or expired one never changes again', async (t) => {
  const w = await world(t)
  const q = w.reached.questions
  q.open(asked('q1', 'toolu_1'))
  q.open(asked('q2', 'toolu_2'))
  const answered = q.answer('q1', { picked: ['a'], where: 'feishu' })
  assert.deepEqual(answered, {
    outcome: 'done',
    question: {
      ...asked('q1', 'toolu_1'),
      status: 'answered',
      answer: { picked: ['a'], where: 'feishu' },
      openedAt: START,
    },
  })
  const again = q.answer('q1', { picked: ['b'], where: 'terminal' })
  assert.deepEqual(again, { outcome: 'not-open', question: answered.question })
  assert.deepEqual(q.expire('q1'), { outcome: 'not-open', question: answered.question })
  const expired = q.expire('q2')
  assert.deepEqual(expired, {
    outcome: 'done',
    question: { ...asked('q2', 'toolu_2'), status: 'expired', answer: null, openedAt: START },
  })
  assert.deepEqual(q.answer('q2', 'late'), { outcome: 'not-open', question: expired.question })
  assert.deepEqual(q.expire('q2'), { outcome: 'not-open', question: expired.question })
  assert.deepEqual(q.answer('nobody', 'a'), { outcome: 'not-open', question: undefined })
  assert.deepEqual(q.expire('nobody'), { outcome: 'not-open', question: undefined })
})

test('questions.list gives a session questions, those in one status when asked, in the order they were opened', async (t) => {
  const w = await world(t)
  const q = w.reached.questions
  q.open(asked('qb', 'toolu_1'))
  w.clock.advance(1000)
  q.open(asked('qa', 'toolu_2'))
  q.open(asked('qc', 'toolu_3'))
  q.open(asked('qx', 'toolu_1', 's2'))
  q.answer('qa', 'yes')
  q.expire('qc')
  const ids = (list: readonly { questionId: string }[]) => list.map((question) => question.questionId)
  assert.deepEqual(ids(q.list('s1')), ['qb', 'qa', 'qc'])
  assert.deepEqual(ids(q.list('s1', 'open')), ['qb'])
  assert.deepEqual(ids(q.list('s1', 'answered')), ['qa'])
  assert.deepEqual(ids(q.list('s1', 'expired')), ['qc'])
  assert.deepEqual(ids(q.list('s2')), ['qx'])
  assert.deepEqual(q.list('nobody'), [])
})

test('cards.record records a card that get and list read; setState and setOpen change it; a card twice or unknown is refused', async (t) => {
  const w = await world(t)
  const c = w.reached.cards
  const recorded = c.record(turnCard('om_1'))
  assert.deepEqual(recorded, { ...turnCard('om_1'), recordedAt: START })
  assert.deepEqual(c.get('om_1'), recorded)
  assert.equal(c.get('om_none'), undefined)
  w.clock.advance(1000)
  assert.deepEqual(c.setState('om_1', 'done'), { ...recorded, state: 'done' })
  assert.deepEqual(c.setOpen('om_1', false), { ...recorded, state: 'done', open: false })
  assert.deepEqual(c.setOpen('om_1', true), { ...recorded, state: 'done', open: true })
  assert.deepEqual(c.list('s1'), [{ ...recorded, state: 'done', open: true }])
  const twice = thrownCause(() => c.record(turnCard('om_1', { role: 'header' })))
  assert.ok(twice instanceof Refused)
  assert.match(twice.message, /card om_1 is recorded already/)
  for (const unknown of [() => c.setState('om_none', 'x'), () => c.setOpen('om_none', true)]) {
    const refused = thrownCause(unknown)
    assert.ok(refused instanceof Refused)
    assert.match(refused.message, /card om_none is not recorded/)
  }
  assert.equal(c.get('om_none'), undefined)
  assert.deepEqual(w.commits, [], 'no event')
})

test('cards.list gives the cards of a session or of the main chat, by role and openness when asked, in the order recorded', async (t) => {
  const w = await world(t)
  const c = w.reached.cards
  c.record(turnCard('om_b'))
  w.clock.advance(1000)
  c.record(turnCard('om_a', { open: false }))
  c.record(turnCard('om_h', { role: 'header', open: false }))
  c.record(turnCard('om_s2', { sessionId: 's2' }))
  c.record({ ...turnCard('om_main', { sessionId: null, role: 'watch-reminder' }), promptId: null })
  const ids = (list: readonly { messageId: string }[]) => list.map((card) => card.messageId)
  assert.deepEqual(ids(c.list('s1')), ['om_b', 'om_a', 'om_h'])
  assert.deepEqual(ids(c.list('s1', { role: 'turn' })), ['om_b', 'om_a'])
  assert.deepEqual(ids(c.list('s1', { open: true })), ['om_b'])
  assert.deepEqual(ids(c.list('s1', { open: false })), ['om_a', 'om_h'])
  assert.deepEqual(ids(c.list('s1', { role: 'turn', open: false })), ['om_a'])
  assert.deepEqual(ids(c.list('s2')), ['om_s2'])
  assert.deepEqual(ids(c.list(null)), ['om_main'])
  assert.equal(c.get('om_main')?.promptId, null)
  c.record(turnCard('om_blank', { sessionId: 's3', role: '' }))
  c.record(turnCard('om_turn', { sessionId: 's3' }))
  assert.deepEqual(ids(c.list('s3', { role: '' })), ['om_blank'], 'an empty role is a role like any other')
})

test('config.get reads the configuration in effect each time; a core given no config.yaml refuses every update', async (t) => {
  const w = await world(t)
  const service = w.reached.config
  assert.deepEqual(service.get().security.allowlist, ['ou_allowed'])
  w.config = { ...w.config, security: { allowlist: ['ou_other'], dirs: ['/'] } }
  assert.deepEqual(service.get().security.allowlist, ['ou_other'])
  assert.deepEqual(service.update([{ path: ['takeover', 'default_new'], value: true }]), {
    ok: false,
    reason: NO_CONFIG_FILE,
  })
})

test('the writes of sync, questions and cards commit with a plugin store write in one transaction, and roll back with it', async (t) => {
  const w = await world(t)
  const { reached } = w
  const store = w.core.store('reader')
  reached.questions.open(asked('q0', 'toolu_0'))
  reached.cards.record(turnCard('om_0'))
  const writeAll = (n: string) => {
    store.set(`key-${n}`, n)
    reached.sync.advance(`s-${n}`, `u-${n}`, `om_${n}`)
    reached.questions.open(asked(`q-${n}`, `toolu-${n}`))
    reached.questions.answer('q0', n)
    reached.cards.record(turnCard(`om_${n}`))
    reached.cards.setState('om_0', n)
    reached.cards.setOpen('om_0', false)
  }
  assert.throws(
    () =>
      reached.transaction.transaction(() => {
        writeAll('thrown')
        throw new Error('thrown on purpose')
      }),
    (error: unknown) =>
      error instanceof Error && error.cause instanceof Error && error.cause.message.includes('on purpose'),
  )
  assert.equal(store.get('key-thrown'), undefined)
  assert.equal(reached.sync.get('s-thrown'), undefined)
  assert.equal(reached.questions.get('q-thrown'), undefined)
  assert.equal(reached.questions.get('q0')?.status, 'open')
  assert.equal(reached.cards.get('om_thrown'), undefined)
  assert.deepEqual(reached.cards.get('om_0'), { ...turnCard('om_0'), recordedAt: START })
  reached.transaction.transaction(() => {
    writeAll('kept')
  })
  assert.equal(store.get('key-kept'), 'kept')
  assert.equal(reached.sync.get('s-kept')?.lastUuid, 'u-kept')
  assert.equal(reached.questions.get('q-kept')?.status, 'open')
  assert.deepEqual(reached.questions.get('q0')?.answer, 'kept')
  assert.equal(reached.cards.get('om_kept')?.role, 'turn')
  assert.deepEqual(reached.cards.get('om_0'), { ...turnCard('om_0'), state: 'kept', open: false, recordedAt: START })
})
