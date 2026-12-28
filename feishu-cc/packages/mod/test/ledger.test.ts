import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Ledger } from '../src/ledger.ts'

// The instance covers the ledger's everyday path; these are the races it cannot stage: a step taken twice, or after
// the command already left the book.

test('a result both a registration and a done report handed over is settled once, and never runs again', () => {
  const ledger = new Ledger()
  ledger.offer('s-1', [{ kind: 'submit', id: 'c-1', text: 'hello' }], 1)
  assert.deepEqual(ledger.claimNext({ status: 'idle' }, false, true)?.task.id, 'c-1')
  ledger.running('c-1')
  ledger.finished('c-1', { outcome: 'accepted' })
  ledger.registered(ledger.unfinished())
  ledger.reported('c-1')
  assert.deepEqual(ledger.unreported(), [])
  ledger.offer('s-1', [{ kind: 'submit', id: 'c-1', text: 'hello' }], 1)
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true), undefined)
})

test('a step for a command that already left the book changes nothing', () => {
  const ledger = new Ledger()
  ledger.offer('s-1', [{ kind: 'abort', id: 'c-1', turnId: 't-1' }], 1)
  assert.equal(ledger.claimImmediate(true).length, 1)
  ledger.voided('c-1')
  assert.equal(ledger.unanswered('c-1'), 0, 'no backoff to wait out')
  ledger.due('c-1')
  ledger.finished('c-1', { outcome: 'aborted' })
  ledger.reported('c-1')
  assert.deepEqual(ledger.held(), [])
  assert.deepEqual(ledger.unfinished(), [])
  assert.deepEqual(ledger.claimImmediate(true), [])
})

test('nothing in the session lane goes ahead of a command whose start got no answer, until it is asked again', () => {
  const ledger = new Ledger()
  ledger.offer(
    's-1',
    [
      { kind: 'submit', id: 'c-1', text: 'one' },
      { kind: 'submit', id: 'c-2', text: 'two' },
    ],
    1,
  )
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true)?.task.id, 'c-1')
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true), undefined, 'its start is out')
  ledger.unanswered('c-1')
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true), undefined, 'not c-2 during the backoff')
  ledger.due('c-1')
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true)?.task.id, 'c-1')
  ledger.running('c-1')
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true)?.task.id, 'c-2')
})

test('while commands are not taken, only those whose start got no answer are handed out again', () => {
  const ledger = new Ledger()
  ledger.offer(
    's-1',
    [
      { kind: 'submit', id: 'c-1', text: 'one' },
      { kind: 'submit', id: 'c-2', text: 'two' },
      { kind: 'abort', id: 'c-3', turnId: 't-1' },
      { kind: 'abort', id: 'c-4', turnId: 't-1' },
    ],
    1,
  )
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true)?.task.id, 'c-1')
  assert.deepEqual(
    ledger.claimImmediate(true).map((claim) => claim.task.id),
    ['c-3', 'c-4'],
  )
  assert.deepEqual([ledger.unanswered('c-1'), ledger.unanswered('c-3')], [1000, 1000])
  assert.equal(ledger.claimNext({ status: 'idle' }, false, false), undefined, 'not before the backoff')
  assert.deepEqual(ledger.claimImmediate(false), [])
  ledger.due('c-1')
  ledger.due('c-3')
  assert.equal(ledger.claimNext({ status: 'idle' }, false, false)?.task.id, 'c-1')
  assert.deepEqual(
    ledger.claimImmediate(false).map((claim) => claim.task.id),
    ['c-3'],
  )
  assert.equal(ledger.claimNext({ status: 'idle' }, false, false), undefined, 'c-2 is held, and not taken now')
})

const SUBMIT = (id: string) => ({ kind: 'submit', id, text: id }) as const
test('a command whose start is out stays ahead wherever the bridge lists it meanwhile', () => {
  const ledger = new Ledger()
  ledger.offer('s-1', [SUBMIT('c-1'), SUBMIT('c-2')], ledger.polling())
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true)?.task.id, 'c-1')
  ledger.offer('s-1', [SUBMIT('c-2'), SUBMIT('c-1')], ledger.polling())
  ledger.unanswered('c-1')
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true), undefined, 'not c-2 during the backoff')
  ledger.due('c-1')
  assert.equal(ledger.claimNext({ status: 'idle' }, false, true)?.task.id, 'c-1')
})

const IDLE = { status: 'idle' } as const

/** A ledger whose `c-1` was asked about and answered `void`, `again` the attempt the bridge names (rule 5). */
function voidedAgain(again: string | undefined): Ledger {
  const ledger = new Ledger()
  ledger.offer('s-1', [SUBMIT('c-1'), SUBMIT('c-2')], ledger.polling())
  assert.equal(ledger.claimNext(IDLE, false, true)?.task.id, 'c-1')
  ledger.voided('c-1', again)
  return ledger
}

test('rule 5: a `void` naming a new attempt keeps its place: nothing behind goes first, and the attempt runs there', () => {
  const ledger = voidedAgain('c-1~2')
  assert.equal(ledger.claimNext(IDLE, false, true), undefined, 'c-2 waits for c-1~2')
  assert.deepEqual(ledger.held(), ['c-2'], 'the place is not held: the bridge answers the next poll at once')
  assert.deepEqual(ledger.unfinished(), [])
  assert.equal(ledger.offer('s-1', [SUBMIT('c-1~2'), SUBMIT('c-2')], ledger.polling()), true)
  assert.equal(ledger.claimNext(IDLE, false, true)?.task.id, 'c-1~2')
  ledger.running('c-1~2')
  assert.equal(ledger.claimNext(IDLE, false, true)?.task.id, 'c-2')
})

test('rule 5: the place stays through an answer to a poll sent before it, and goes with one sent after that lacks it', () => {
  const ledger = new Ledger()
  const before = ledger.polling()
  ledger.offer('s-1', [SUBMIT('c-1'), SUBMIT('c-2')], before)
  assert.equal(ledger.claimNext(IDLE, false, true)?.task.id, 'c-1')
  ledger.voided('c-1', 'c-1~2')
  ledger.offer('s-1', [SUBMIT('c-2')], before)
  assert.equal(
    ledger.claimNext(IDLE, false, true),
    undefined,
    'that answer may have left before the new attempt was queued',
  )
  ledger.offer('s-1', [SUBMIT('c-2')], ledger.polling())
  assert.equal(ledger.claimNext(IDLE, false, true)?.task.id, 'c-2', 'the new attempt is not this instance’s: c-2 goes')
})

test('rule 5: a `void` naming no new attempt lets the next go at once; a place goes when what was held does', () => {
  assert.equal(voidedAgain(undefined).claimNext(IDLE, false, true)?.task.id, 'c-2')
  const dropped = voidedAgain('c-1~2')
  dropped.dropHeld()
  assert.deepEqual(dropped.held(), [])
  assert.equal(dropped.claimNext(IDLE, false, true), undefined)
  const settled = voidedAgain('c-2')
  assert.equal(settled.claimNext(IDLE, false, true)?.task.id, 'c-2', 'an attempt it already has keeps the place it has')
})

test('rule 5: held commands, and those whose start got no answer that the bridge still lists, keep the bridge’s order', () => {
  const ledger = new Ledger()
  ledger.offer('s-1', [SUBMIT('c-2'), SUBMIT('c-3')], ledger.polling())
  assert.equal(ledger.claimNext(IDLE, false, true)?.task.id, 'c-2')
  ledger.unanswered('c-2')
  ledger.due('c-2')
  ledger.offer('s-1', [SUBMIT('c-1~2'), SUBMIT('c-2'), SUBMIT('c-3')], ledger.polling())
  assert.deepEqual(ledger.held(), ['c-1~2', 'c-2', 'c-3'])
  assert.equal(ledger.claimNext(IDLE, false, true)?.task.id, 'c-1~2')
})

test('rule 5: one whose start got no answer and that the bridge no longer lists stays ahead of what it lists', () => {
  const ledger = new Ledger()
  ledger.offer('s-1', [SUBMIT('c-1'), SUBMIT('c-2')], ledger.polling())
  assert.equal(ledger.claimNext(IDLE, false, true)?.task.id, 'c-1')
  ledger.unanswered('c-1')
  ledger.offer('s-1', [SUBMIT('c-2')], ledger.polling())
  ledger.due('c-1')
  assert.equal(ledger.claimNext(IDLE, false, true)?.task.id, 'c-1', 'the bridge may hold it confirmed by this instance')
})
