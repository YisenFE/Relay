import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lineUp, SET_ASIDE_MS, SHELL_GRACE_MS, spots, stopOf, type Marks, type Stop } from '../src/queue.ts'
import type { Session, Status } from '../src/sessions.ts'
import type { Tail } from '../src/transcript.ts'

const NOW = 1_800_000_000_000
const MIN = 60_000
const session = (id: string, status: Status = 'idle', statusSince = NOW): Session => ({ id, pid: 1, name: id, cwd: '/x', configDir: '/c', jobId: undefined, status, waitingFor: undefined, statusSince, showsBatch: false })
const tail = (stopId: string, saidAt?: number, more: Partial<Tail> = {}): Tail => ({ stopId, saidAt, said: 'x', told: ['y'], question: undefined, approval: undefined, ...more })
const stop = (id: string, minutes: number, status: Status = 'idle'): Stop => ({ id: `${id}-1`, session: session(id, status), tail: tail(`${id}-1`), since: NOW - minutes * MIN })
const none: Marks = { done: new Map(), later: new Map() }
const ids = (stops: readonly Stop[]): string[] => stops.map(s => s.session.id)

test('the one that waited longest comes first, whatever it wants', () => {
  assert.deepEqual(ids(lineUp([stop('a', 3), stop('b', 40), stop('c', 12)], none, NOW).waiting), ['b', 'c', 'a'])
})

test('a stop put off goes behind the others until the session says something new', () => {
  const marks = { ...none, later: new Map([['b', { stopId: 'b-1', order: 5 }]]) }
  assert.deepEqual(ids(lineUp([stop('a', 3), stop('b', 40)], marks, NOW).waiting), ['a', 'b'])
  const again = { ...stop('b', 40), id: 'b-2' }
  assert.deepEqual(ids(lineUp([stop('a', 3), again], marks, NOW).waiting), ['b', 'a'])
})

test('a stop that is done with is gone, and the next stop of the same session is called', () => {
  const marks = { ...none, done: new Map([['a', 'a-1']]) }
  assert.deepEqual(ids(lineUp([stop('a', 3)], marks, NOW).waiting), [])
  assert.deepEqual(ids(lineUp([{ ...stop('a', 3), id: 'a-2' }], marks, NOW).waiting), ['a'])
})

test('nothing is hidden: old ones are set aside, newest first, and background work is listed until its grace is over', () => {
  const old = SET_ASIDE_MS / MIN
  const grace = SHELL_GRACE_MS / MIN
  const line = lineUp([stop('old', old + 60), stop('older', old + 600), stop('server', grace, 'shell'), stop('tests', grace - 1, 'shell')], none, NOW)
  assert.deepEqual([ids(line.waiting), ids(line.stillRunning), ids(line.setAside)], [['server'], ['tests'], ['old', 'older']])
})

test('a session whose background command shows a finished batch is called at once', () => {
  const shows = stop('batch', 1, 'shell')
  const line = lineUp([{ ...shows, session: { ...shows.session, showsBatch: true } }, stop('tests', 1, 'shell')], none, NOW)
  assert.deepEqual([ids(line.waiting), ids(line.stillRunning)], [['batch'], ['tests']])
})

test('opening a dialog does not restart the clock; a question asked in the middle of a turn is timed by the status', () => {
  const said = NOW - 30 * MIN
  assert.equal(stopOf(session('a', 'waiting', NOW), tail('1', said))?.since, said)
  assert.equal(stopOf(session('a', 'waiting', NOW), tail('1', said, { question: { text: '?', options: [] } }))?.since, NOW)
})

test('a running session and one nobody has spoken to are not in line', () => {
  assert.equal(stopOf(session('a', 'busy'), tail('1')), undefined)
  assert.equal(stopOf(session('a'), tail('', undefined, { said: '', told: [] })), undefined)
})

test('a dialog opened after the answer is a stop of its own, called again though the answer was done with', () => {
  const answered = stopOf(session('a'), tail('1', NOW - 5 * MIN)) as Stop
  const marks = { ...none, done: new Map([['a', answered.id]]) }
  assert.deepEqual(ids(lineUp([answered], marks, NOW).waiting), [])
  const dialog = stopOf({ ...session('a', 'waiting'), waitingFor: 'dialog open' }, tail('1', NOW - 5 * MIN)) as Stop
  assert.deepEqual(ids(lineUp([dialog], marks, NOW).waiting), ['a'])
})

test('the arrow keys reach the title of the set-aside group, and what is under it once it is open', () => {
  const line = lineUp([stop('a', 40), stop('b', 5), stop('c', 900), stop('d', 300)], none, NOW)
  const names = (open: boolean): string[] => spots(line, open).map(spot => (spot === 'aside' ? spot : spot.session.id))
  assert.deepEqual(names(false), ['a', 'b', 'aside'])
  assert.deepEqual(names(true), ['a', 'b', 'aside', 'd', 'c'])
  assert.deepEqual(spots(lineUp([stop('a', 40)], none, NOW), true).length, 1)
})
