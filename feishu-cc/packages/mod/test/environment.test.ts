import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backoffDelay } from '../src/backoff.ts'
import { BACKOFF_CAP_MS } from '../src/protocol.ts'
import {
  activityOf,
  belongsTo,
  elapsedStart,
  launchOf,
  pidOf,
  printenvValue,
  recordedStart,
} from '../src/environment.ts'

test('printenv tells an unset variable from an empty one, and keeps a value whole', () => {
  assert.equal(printenvValue({ exitCode: 1, stdout: '' }), undefined)
  assert.equal(printenvValue({ exitCode: 0, stdout: '\n' }), '')
  assert.equal(printenvValue({ exitCode: 0, stdout: '/home/me/.claude-work\n' }), '/home/me/.claude-work')
  assert.equal(printenvValue({ exitCode: 0, stdout: 'a b\n\n' }), 'a b\n')
  assert.equal(printenvValue({ exitCode: 0, stdout: 'no newline' }), 'no newline')
})

test('a background session is known by its job directory, whose last part is the short id', () => {
  assert.deepEqual(launchOf('/home/me/.claude/jobs/1a2b3c4d'), { kind: 'background', jobId: '1a2b3c4d' })
  assert.deepEqual(launchOf('/home/me/.claude/jobs/1a2b3c4d/'), { kind: 'background', jobId: '1a2b3c4d' })
  assert.deepEqual(launchOf(undefined), { kind: 'terminal' })
  assert.deepEqual(launchOf(''), { kind: 'terminal' })
})

test('a transcript belongs to the configuration directory whose projects folder holds it', () => {
  assert.equal(belongsTo('/u/.claude/projects/-w/s.jsonl', '/u/.claude'), true)
  assert.equal(belongsTo('/u/.claude/projects/-w/s.jsonl', '/u/.claude/'), true)
  assert.equal(belongsTo('/u/.claude-work/projects/-w/s.jsonl', '/u/.claude'), false)
  assert.equal(belongsTo('/u/.claude/elsewhere/s.jsonl', '/u/.claude'), false)
  assert.equal(belongsTo('', '/u/.claude'), false)
})

test("the loop backs off 1, 2, 4, then the protocol's cap of 5 seconds", () => {
  assert.equal(BACKOFF_CAP_MS, 5000)
  assert.deepEqual([1, 2, 3, 4, 5, 50].map(backoffDelay), [
    1000,
    2000,
    4000,
    BACKOFF_CAP_MS,
    BACKOFF_CAP_MS,
    BACKOFF_CAP_MS,
  ])
  assert.equal(backoffDelay(0), 1000)
})

test('what the session is doing: absent is idle, and only waiting says on what', () => {
  assert.deepEqual(activityOf(undefined), { status: 'idle' })
  assert.deepEqual(activityOf({ status: 'busy' }), { status: 'busy' })
  assert.deepEqual(activityOf({ status: 'idle', waitingFor: 'dialog open' }), { status: 'idle' })
  assert.deepEqual(activityOf({ status: 'waiting', waitingFor: 'input needed' }), {
    status: 'waiting',
    waitingFor: 'input needed',
  })
  assert.deepEqual(activityOf({ status: 'waiting' }), { status: 'waiting' })
})

test('the process id is a positive whole number or nothing', () => {
  assert.equal(pidOf('4242'), 4242)
  assert.equal(pidOf(undefined), undefined)
  for (const bad of ['', '0', '-1', '12a', '1.5', ' 12', '99999999999999999999'])
    assert.equal(pidOf(bad), undefined, bad)
})

test('the process start reads from Claude Code’s record of it, and from what ps prints, to the second', () => {
  assert.equal(recordedStart('{"pid":1,"startedAt":1700000000000}'), 1_700_000_000_000)
  for (const text of ['{', 'null', '[]', '{"startedAt":"1"}', '{"startedAt":1.5}', '{}']) {
    assert.equal(recordedStart(text), undefined, text)
  }
  const now = 1_700_000_000_000
  assert.equal(elapsedStart('   00:07\n', now), now - 7000)
  assert.equal(elapsedStart('01:02:03', now), now - 3_723_000)
  assert.equal(elapsedStart('2-01:02:03', now), now - (2 * 86_400 + 3723) * 1000)
  for (const text of ['', 'ELAPSED', '1:2:3:4', '-01:02']) assert.equal(elapsedStart(text, now), undefined, text)
})
