import assert from 'node:assert/strict'
import { test } from 'node:test'
import { plainBrief } from '../src/brief.ts'
import type { Stop } from '../src/queue.ts'
import type { Session } from '../src/sessions.ts'
import type { Tail } from '../src/transcript.ts'

const stop = (session: Partial<Session>, tail: Partial<Tail> = {}): Stop => ({
  id: 's',
  session: { id: 'a', pid: 1, name: 'a', cwd: '/x', configDir: '/c', jobId: undefined, status: 'idle', waitingFor: undefined, statusSince: 0, showsBatch: false, ...session },
  tail: { stopId: '1', saidAt: 0, said: '收到「111」，看起来像是测试消息或误发，我没有做任何操作。需要我做什么，直接说就行。', told: ['111'], question: undefined, approval: undefined, ...tail },
  since: 0,
})

test('an open dialog is what it wants, not what it answered before (/model sonnet from Feishu, 2026-12-25)', () => {
  assert.match(plainBrief(stop({ status: 'waiting', waitingFor: 'dialog open' }))?.need ?? '', /对话框/)
  assert.equal(plainBrief(stop({}))?.need, undefined)
})

test('a question and an approval the transcript knows are told in full; a wait nobody has a word for is still told', () => {
  const question = { text: '留几天？', options: ['7 天', '30 天'] }
  assert.deepEqual(plainBrief(stop({ status: 'waiting', waitingFor: 'input needed' }, { question })), { need: '留几天？', basis: '', advice: '', options: ['7 天', '30 天'] })
  assert.match(plainBrief(stop({ status: 'waiting', waitingFor: 'permission prompt' }, { approval: 'Bash Push' }))?.need ?? '', /Bash Push/)
  assert.match(plainBrief(stop({ status: 'waiting', waitingFor: 'something new' }))?.need ?? '', /等你操作/)
})
