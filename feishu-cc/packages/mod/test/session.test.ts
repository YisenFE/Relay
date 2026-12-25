import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SessionTracker } from '../src/session.ts'

test('a skipped load and a rewind keep the session', () => {
  const tracker = new SessionTracker('s-1')
  assert.equal(tracker.bound({}), undefined)
  assert.equal(tracker.bound({ id: 's-1' }), undefined)
  assert.equal(tracker.current, 's-1')
})

test('any new id is a move, whatever command made it; the ids the process was on are known', () => {
  const tracker = new SessionTracker('s-1')
  assert.equal(tracker.bound({ id: 's-2' }), 's-2')
  assert.equal(tracker.bound({ id: 's-1' }), 's-1', 'back to a session it was on is a move too')
  assert.equal(tracker.current, 's-1')
  assert.deepEqual(
    ['s-1', 's-2', 's-3'].map((id) => tracker.knows(id)),
    [true, true, false],
  )
})
