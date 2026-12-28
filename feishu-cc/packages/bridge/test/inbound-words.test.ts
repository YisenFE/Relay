// The sentences of the `inbound` plugin (spec §11.4): each reason of the core's and each wait with a limit has one, in
// Chinese, that says what happened, and the buttons that apply to it; and which message is whose to tell of.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Inbound, Reason, WaitFor } from '../src/host/contract.ts'
import { awaitsPick, unsupported } from '../src/plugins/inbound/contract.ts'
import { quote } from '../src/plugins/inbound/cards.ts'
import { guarded, personWait, pressesOf, WAITING, whyOf } from '../src/plugins/inbound/words.ts'

const ROW: Inbound = {
  key: 'om_1',
  kind: 'prompt',
  sessionId: 's1',
  threadId: 'omt_1',
  path: 'live',
  state: 'rejected',
  attempt: 1,
  confirmedBy: null,
  result: null,
  reason: null,
  createTime: 0,
  text: '你好',
  sendText: null,
  attachments: [],
  waitingSince: null,
  waitingFor: null,
  spawn: null,
  noticeCard: null,
  originCard: null,
}

/** Every reason, by a name of its own: the type has the compiler ask for a code added later. */
const REASONS: Readonly<Record<Exclude<Reason['code'], 'timed-out'>, Reason>> = {
  waiting: { code: 'waiting', waitingFor: 'input needed' },
  vetoed: { code: 'vetoed', text: '暂不支持' },
  'agent-refused': { code: 'agent-refused', text: '/model 请在终端里用' },
  'intercept-failed': { code: 'intercept-failed', hook: 'inbound.veto', text: 'boom' },
  'resume-failed': { code: 'resume-failed', text: 'spawn ENOENT' },
  'spawn-failed': { code: 'spawn-failed', text: '目录不存在' },
  'not-taken-over': { code: 'not-taken-over' },
  unbound: { code: 'unbound' },
  blocked: { code: 'blocked' },
  interrupted: { code: 'interrupted' },
  forgotten: { code: 'forgotten' },
  'not-answering': { code: 'not-answering' },
  'agent-absent': { code: 'agent-absent' },
  'moved-to-bound': { code: 'moved-to-bound' },
  'topic-failed': { code: 'topic-failed', text: 'boom' },
  'command-failed': { code: 'command-failed', text: 'boom' },
}

test('each reason and each limit has one Chinese sentence that says the message did not run; raw errors stay in the log', () => {
  const limits = (Object.keys(WAITING) as WaitFor[]).map((waitingFor): Reason => ({ code: 'timed-out', waitingFor }))
  const told = [...Object.values(REASONS), ...limits].map((reason) => whyOf({ ...ROW, reason }))
  for (const why of told) assert.match(why, /^[^\n]*\p{Script=Han}[^\n]*。$/u)
  assert.equal(new Set(told).size, told.length, 'each its own')
  assert.ok(!told.join('').includes('boom') && !told.join('').includes('ENOENT'))
  assert.match(whyOf({ ...ROW, reason: REASONS['spawn-failed'] }), /目录不存在/)
  const waiting = (waitingFor: string): string => whyOf({ ...ROW, reason: { code: 'waiting', waitingFor } })
  assert.match(waiting('permission prompt'), /话题里的卡片上回答/)
  assert.doesNotMatch(waiting('dialog open'), /卡片/)
  assert.equal(whyOf({ ...ROW, reason: REASONS['agent-refused'] }), '/model 请在终端里用。')
})

test('a message that ended by a result of the core’s says which: refused, not runnable, unknown, thrown', () => {
  const told = [
    whyOf({ ...ROW, state: 'dropped', result: { outcome: 'dropped', reason: 'busy' } }),
    whyOf({ ...ROW, state: 'failed', result: { outcome: 'unsupported', reason: 'old' } }),
    whyOf({ ...ROW, state: 'unknown' }),
    whyOf({ ...ROW, state: 'unknown', result: { outcome: 'failed', error: 'TypeError' } }),
  ]
  assert.deepEqual(
    told.map((why) => /没有收下|跑不了|断了|出了错/.exec(why)?.[0]),
    ['没有收下', '跑不了', '断了', '出了错'],
  )
})

test('the buttons: take over for a session not taken over, none for what would be refused again or is taken back, send again for the rest', () => {
  const of = (row: Partial<Inbound>) => pressesOf({ ...ROW, ...row })
  assert.deepEqual(of({ reason: REASONS['not-taken-over'] }), ['takeover'])
  assert.deepEqual(of({ reason: REASONS['agent-refused'] }), [])
  assert.deepEqual(of({ reason: REASONS['vetoed'], text: '' }), [])
  assert.deepEqual(of({ reason: REASONS['blocked'] }), ['resend'])
  assert.deepEqual([of({ state: 'dropped' }), of({ state: 'failed' })], [['resend'], ['resend']])
  assert.deepEqual(of({ state: 'unknown' }), ['resend', 'discard'])
  assert.deepEqual([of({ state: 'queued' }), of({ state: 'sent' })], [['discard'], ['discard']])
  assert.deepEqual([of({ state: 'discarded' }), of({ state: 'delivered' })], [[], []])
})

test('what the session waits for, in words; what a message without text is quoted as; whose message it is', () => {
  assert.match(personWait('permission prompt'), /授权/)
  assert.equal(personWait(null), '会话在等你操作')
  const picture = { kind: 'image', key: 'k', name: null } as const
  assert.equal(quote({ text: '', attachments: [picture] }), '「图片或文件」')
  assert.equal(quote({ text: ' ', attachments: [] }), '「一条没有文字的消息」')
  assert.equal(unsupported({ text: '', attachments: [picture] }), undefined)
  assert.equal(awaitsPick({ ...ROW, state: 'awaiting_pick', sessionId: null }), true)
  assert.equal(awaitsPick({ ...ROW, state: 'discarded', sessionId: null, originCard: 'om_card' }), true)
  assert.equal(awaitsPick({ ...ROW, state: 'discarded', sessionId: null }), false)
  const spawn = { agent: 'a', cwd: '/w', progress: 'launching', name: 'n', startedAt: 1, ticket: null } as const
  const opening = { ...ROW, state: 'discarded', sessionId: null, originCard: 'om_card', spawn } as const
  assert.equal(awaitsPick(opening), false, 'a form’s message waits for its session, not for a pick')
})

test('for others to read: why no session could be opened or gone on with keeps its own words back; anything else is told as it is', () => {
  for (const code of ['spawn-failed', 'resume-failed'] as const) {
    const told = guarded({ ...ROW, reason: { code, text: '目录 /home/u/work 不存在' } })
    assert.ok(told)
    assert.match(whyOf(told), /没有执行：原因发在单聊里了。处理好再重新发送。$/)
  }
  assert.equal(guarded({ ...ROW, reason: REASONS['agent-refused'] }), undefined)
  assert.equal(guarded({ ...ROW, reason: null }), undefined)
})
