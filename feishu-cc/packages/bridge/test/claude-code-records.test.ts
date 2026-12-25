// The real shell of the `claude-code` plugin's records port (spec §7.2 "在场"; protocol rule 1): Claude Code's record
// of each process, `<configDir>/sessions/<pid>.json`, read from directories of the test's own. Which processes run is
// told by a fake reader of starts: the records' shell only compares what it is given.

import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { type ProcessStart, UNREADABLE } from '../src/plugins/claude-code/process-start.ts'
import { recordedOn, recordedSession, recordedSessions } from '../src/plugins/claude-code/records.ts'
import { scratch } from './helpers.ts'

/** A config dir of the test's own whose `sessions/` holds these files, by name. */
function configDir(t: TestContext, files: Readonly<Record<string, string>>): string {
  const dir = scratch(t, '')
  mkdirSync(join(dir, 'sessions'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'sessions', name), text)
  return dir
}

/** Every pid runs, started at 'started', but those `gone` (none) and `unread` (unreadable). */
function starts(gone: readonly number[] = [], unread: readonly number[] = []): (pid: number) => ProcessStart {
  return (pid) => (unread.includes(pid) ? UNREADABLE : gone.includes(pid) ? undefined : 'started')
}

test('the session a record names is read; one that cannot be read, is no JSON or names none is unreadable', (t) => {
  const dir = configDir(t, {
    '100.json': JSON.stringify({ sessionId: 's-1', pid: 100 }),
    '200.json': '{ not json',
    '300.json': JSON.stringify({ pid: 300 }),
    '400.json': 'null',
    '500.json': JSON.stringify({ sessionId: 5 }),
  })
  assert.equal(recordedSession(dir, 100), 's-1')
  for (const pid of [200, 300, 400, 500]) assert.equal(recordedSession(dir, pid), UNREADABLE, `record ${String(pid)}`)
  assert.equal(recordedSession(dir, 900), UNREADABLE, 'no record')
  assert.equal(recordedSession(join(dir, 'missing'), 100), UNREADABLE, 'no such config dir')
})

test('a running process on the session in any of the config dirs; a folder that cannot be read shows nothing', (t) => {
  const dir = configDir(t, {
    '100.json': JSON.stringify({ sessionId: 's-1' }),
    '500.json': JSON.stringify({ sessionId: 's-5' }),
    '600.json': '{ not json',
    'notes.txt': JSON.stringify({ sessionId: 's-9' }),
  })
  assert.equal(recordedOn([join(dir, 'missing'), dir], 's-1', starts()), true)
  assert.equal(recordedOn([dir], 's-5', starts([500])), false, 'its process no longer runs')
  assert.equal(recordedOn([dir], 's-9', starts()), false, 'a file not named <pid>.json is no record')
  assert.equal(recordedOn([], 's-1', starts()), false)
})

test('a record whose procStart is not the start of the process with its pid now is stale, where the starts compare', (t) => {
  const dir = configDir(t, {
    '100.json': JSON.stringify({ sessionId: 's-1' }),
    '600.json': JSON.stringify({ sessionId: 's-6', procStart: 'before' }),
    '700.json': JSON.stringify({ sessionId: 's-7', procStart: 'started' }),
  })
  assert.equal(recordedOn([dir], 's-6', starts(), true), false, 'stale: another process has the pid now')
  assert.equal(recordedOn([dir], 's-7', starts(), true), true, 'the record of the process that runs')
  assert.equal(recordedOn([dir], 's-1', starts(), true), true, 'a record without its start is taken as current')
  assert.equal(recordedOn([dir], 's-6', starts(), false), true, 'where the starts are not read alike, as current')
  assert.equal(recordedOn([dir], 's-6', starts()), process.platform !== 'darwin', 'the starts compared on macOS alone')
  assert.equal(recordedOn([dir], 's-6', starts([], [600]), true), true, 'a start not read says nothing: as current')
})

test('the sessions the records of every config dir show a running process on, from one read of them all', (t) => {
  const one = configDir(t, {
    '100.json': JSON.stringify({ sessionId: 's-1' }),
    '200.json': JSON.stringify({ sessionId: 's-2' }),
    '300.json': JSON.stringify({ sessionId: 's-3' }),
    '400.json': JSON.stringify({ sessionId: 's-4', procStart: 'before' }),
  })
  const two = configDir(t, { '500.json': JSON.stringify({ sessionId: 's-1' }), '600.json': '{ not json' })
  assert.deepEqual(
    [...recordedSessions([one, join(one, 'missing'), two], starts([300]), true)].sort(),
    ['s-1', 's-2'],
    'not s-3, whose process ended, nor s-4, whose record is stale',
  )
  assert.deepEqual([...recordedSessions([], starts())], [])
})
