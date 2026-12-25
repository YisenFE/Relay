// The decision as a pure function (ticket 35, spec §4.4 "排不排队", the rows of M4; brief: tested as a table where
// that is clearer): one test per row of the table, its input the facts of the session at that moment and its output
// where the message goes and why; then the order the rows are read in, and what a message queued again is spared.
// Ticket 36 added the rows of a forgotten session and of a session its adapter has not reported (spec §4.4 "适配插件不在
// 或还没报上会话时"), and what takes back a message the right asker asks to start. M6 ticket 17 added the rows of a
// handover and of a holder not answering (spec §4.4 "M6 加的行"), between `detached` and waiting for the person; M6
// ticket 20 the row of a message behind a move from Feishu (the barrier, its three values), between `blocked` and
// `detached`; M6 ticket 39 its fourth value, a slash command ahead still being classified, and which value a message
// behind both is held back by.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type Behind,
  behindOf,
  type Decision,
  decide,
  type Facts,
  HOLDER_LIMIT_MS,
  MOVE_LIMIT_MS,
  type Moment,
  takenBack,
} from '../src/core/decide.ts'

/** The clock's reading the facts are taken at. */
const NOW = Date.UTC(2026, 11, 18, 8, 0, 0)

/**
 * A session attached as its adapter reported, not forgotten, idle, taken over and bound, with nothing before the
 * message: it is handed to the holder.
 */
const FREE: Facts = {
  path: 'live',
  liveness: 'attached',
  forgotten: false,
  reported: true,
  takenOver: true,
  bound: true,
  activity: 'idle',
  waitingFor: null,
  ahead: false,
  holding: { value: 'answering', since: NOW - 60_000 },
  behindMove: null,
  now: NOW,
}

const ROWS: readonly [row: string, facts: Partial<Facts>, decision: Decision][] = [
  ['同一会话前一条还没结果: sent', { ahead: true }, { rule: 'ahead', state: 'sent' }],
  ['会话正忙（回合进行中）: sent', { activity: 'busy' }, { rule: 'busy', state: 'sent' }],
  [
    '会话没有进程开着（detached）: queued, waiting for the resume',
    { liveness: 'detached' },
    { rule: 'detached', state: 'queued', wait: 'resume' },
  ],
  [
    '会话在等人操作: rejected, saying what the session waits for',
    { activity: 'waiting', waitingFor: 'permission' },
    { rule: 'waiting', state: 'rejected', reason: { code: 'waiting', waitingFor: 'permission' } },
  ],
  [
    '会话在等人操作, nobody said for what: rejected, waiting for nothing named',
    { activity: 'waiting' },
    { rule: 'waiting', state: 'rejected', reason: { code: 'waiting', waitingFor: null } },
  ],
  [
    '开着这个对话的终端都没在用 feishu-cc（blocked）: rejected',
    { liveness: 'blocked' },
    { rule: 'blocked', state: 'rejected', reason: { code: 'blocked' } },
  ],
  [
    '会话没接管: rejected (接管并发送)',
    { takenOver: false },
    { rule: 'not-taken-over', state: 'rejected', reason: { code: 'not-taken-over' } },
  ],
  ['没有绑定: rejected', { bound: false }, { rule: 'unbound', state: 'rejected', reason: { code: 'unbound' } }],
  ['电脑离线时发的（catchup）: discarded', { path: 'catchup' }, { rule: 'offline', state: 'discarded' }],
  [
    '适配插件不在或还没报上会话: queued, waiting for the report',
    { reported: false },
    { rule: 'unreported', state: 'queued', wait: 'report' },
  ],
  [
    '适配插件还没报上会话, its liveness detached as last known: queued for the report, not resumed',
    { reported: false, liveness: 'detached' },
    { rule: 'unreported', state: 'queued', wait: 'report' },
  ],
  [
    '适配插件还没报上会话, its liveness blocked as last known: queued for the report, not turned away',
    { reported: false, liveness: 'blocked' },
    { rule: 'unreported', state: 'queued', wait: 'report' },
  ],
  ['会话已被遗忘: failed', { forgotten: true }, { rule: 'forgotten', state: 'failed', reason: { code: 'forgotten' } }],
  [
    '会话正从一个终端交给另一个（交接中）: queued, waiting for the handover from now',
    { holding: { value: 'handover', since: NOW - 10_000 } },
    { rule: 'handover', state: 'queued', wait: 'handover' },
  ],
  [
    '终端没有响应, judged less than 30 s ago: queued, waiting for it from when it was judged',
    { holding: { value: 'silent', since: NOW - HOLDER_LIMIT_MS + 1 } },
    { rule: 'silent', state: 'queued', wait: 'silent', since: NOW - HOLDER_LIMIT_MS + 1 },
  ],
  [
    '终端没有响应, judged 30 s ago: failed at once, not answering',
    { holding: { value: 'silent', since: NOW - HOLDER_LIMIT_MS } },
    { rule: 'silent', state: 'failed', reason: { code: 'not-answering' } },
  ],
  [
    '排在飞书发的 /clear 或 /branch 后面, it has not run (unrun): queued, waiting for the move, with no limit',
    { behindMove: { value: 'unrun' } },
    { rule: 'behind-move', state: 'queued', wait: 'move' },
  ],
  [
    '排在飞书发的 /clear 或 /branch 后面, reported run less than 30 s ago (landing): queued, waiting for it to land from when it ran',
    { behindMove: { value: 'landing', since: NOW - MOVE_LIMIT_MS + 1 } },
    { rule: 'behind-move', state: 'queued', wait: 'landing', since: NOW - MOVE_LIMIT_MS + 1 },
  ],
  [
    '排在飞书发的 /clear 或 /branch 后面, unknown whether it ran, less than 30 s ago (unsettled): queued, waiting from when it became unknown',
    { behindMove: { value: 'unsettled', since: NOW - 1 } },
    { rule: 'behind-move', state: 'queued', wait: 'move-unknown', since: NOW - 1 },
  ],
  [
    '排在还没归类完的斜杠命令后面 (classifying): queued, waiting for its classification from now',
    { behindMove: { value: 'classifying' } },
    { rule: 'behind-move', state: 'queued', wait: 'classify' },
  ],
  [
    '持有者答着, or nobody said since the start: none of the holder’s rows',
    { holding: null },
    { rule: 'free', state: 'sent' },
  ],
  ['none of the rows: sent', {}, { rule: 'free', state: 'sent' }],
]

for (const [row, facts, decision] of ROWS)
  test(`the decision, as a message arrives: ${row}`, () => {
    assert.deepEqual(decide({ ...FREE, ...facts }, 'arrival'), decision)
  })

test('the decision reads its rows in the table’s order: offline, forgotten, not taken over, not bound, unreported, blocked, behind a move, detached, handover, silent, waiting, busy, ahead', () => {
  const all: Facts = {
    path: 'catchup',
    liveness: 'blocked',
    forgotten: true,
    reported: false,
    takenOver: false,
    bound: false,
    activity: 'waiting',
    waitingFor: 'question',
    ahead: true,
    holding: { value: 'handover', since: NOW },
    behindMove: { value: 'unrun' },
    now: NOW,
  }
  const lifted: [Partial<Facts>, Decision['rule']][] = [
    [{}, 'offline'],
    [{ path: 'live' }, 'forgotten'],
    [{ forgotten: false }, 'not-taken-over'],
    [{ takenOver: true }, 'unbound'],
    [{ bound: true }, 'unreported'],
    [{ reported: true }, 'blocked'],
    [{ liveness: 'detached' }, 'behind-move'],
    [{ behindMove: null }, 'detached'],
    [{ liveness: 'attached' }, 'handover'],
    [{ holding: { value: 'silent', since: NOW } }, 'silent'],
    [{ holding: { value: 'answering', since: NOW } }, 'waiting'],
    [{ activity: 'busy' }, 'busy'],
    [{ activity: 'idle' }, 'ahead'],
    [{ ahead: false }, 'free'],
  ]
  let facts = all
  for (const [lift, rule] of lifted) {
    facts = { ...facts, ...lift }
    assert.equal(decide(facts, 'arrival').rule, rule, JSON.stringify(facts))
  }
})

test('what holds a message back behind a move: a barrier ahead (unrun, landing, unsettled) before a slash command still being classified; that one only with no barrier', () => {
  const barriers: Behind[] = [
    { value: 'unrun' },
    { value: 'landing', since: NOW - 1 },
    { value: 'unsettled', since: NOW - 1 },
  ]
  for (const barrier of barriers) {
    assert.deepEqual(behindOf(barrier, true), barrier)
    assert.deepEqual(behindOf(barrier, false), barrier)
  }
  assert.deepEqual(behindOf(null, true), { value: 'classifying' })
  assert.equal(behindOf(null, false), null)
})

test('a message queued again goes by the same rows, except that a session waiting for the person does not turn it away', () => {
  const moment: Moment = 'requeue'
  assert.deepEqual(decide({ ...FREE, activity: 'waiting', waitingFor: 'question' }, moment), {
    rule: 'free',
    state: 'sent',
  })
  assert.deepEqual(decide({ ...FREE, activity: 'waiting', ahead: true }, moment), { rule: 'ahead', state: 'sent' })
  for (const [row, facts, decision] of ROWS.filter(([, , d]) => d.rule !== 'waiting'))
    assert.deepEqual(decide({ ...FREE, ...facts }, moment), decision, row)
})

test('what takes back a message the right asker asks to start: forgotten (failed), then not taken over, then not bound (rejected); nothing else', () => {
  assert.deepEqual(takenBack({ ...FREE, forgotten: true, takenOver: false, bound: false }), {
    rule: 'forgotten',
    state: 'failed',
    reason: { code: 'forgotten' },
  })
  assert.deepEqual(takenBack({ ...FREE, takenOver: false, bound: false }), {
    rule: 'not-taken-over',
    state: 'rejected',
    reason: { code: 'not-taken-over' },
  })
  assert.deepEqual(takenBack({ ...FREE, bound: false }), {
    rule: 'unbound',
    state: 'rejected',
    reason: { code: 'unbound' },
  })
  const unrelated: Partial<Facts> = {
    liveness: 'blocked',
    reported: false,
    activity: 'waiting',
    ahead: true,
    holding: { value: 'silent', since: NOW - HOLDER_LIMIT_MS },
  }
  assert.equal(takenBack({ ...FREE, ...unrelated }), undefined)
})
