// Host notices on their own (spec §18 "宿主提示"): what the log gets and how many the recent problems keep. The notices
// the host raises (a rebuilt store, an unknown configuration key) are tested where they are raised, from the bridge's
// entry, in bridge.test.ts and config.test.ts.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { openLog } from '../src/host/log.ts'
import { Problems, RECENT_PROBLEMS } from '../src/host/problems.ts'
import { FakeClock, logLines, scratch } from './helpers.ts'

test('a notice is a warning in the log with its detail, and the recent problems keep the latest ones, oldest first', (t) => {
  const dir = scratch(t, '')
  const clock = new FakeClock()
  const problems = new Problems(openLog(dir, clock), clock)
  for (let i = 1; i <= RECENT_PROBLEMS + 5; i++) {
    problems.notice('test.notice', `notice ${String(i)}`, { i })
    clock.advance(1000)
  }
  const recent = problems.recent()
  assert.equal(recent.length, RECENT_PROBLEMS)
  assert.deepEqual(recent[0], { time: '2026-12-09T08:00:05.000Z', event: 'test.notice', message: 'notice 6' })
  assert.equal(recent.at(-1)?.message, `notice ${String(RECENT_PROBLEMS + 5)}`)
  const lines = logLines(join(dir, 'bridge.log'))
  assert.equal(lines.length, RECENT_PROBLEMS + 5, 'the log keeps every one')
  assert.deepEqual(
    [lines[0]?.['level'], lines[0]?.['event'], lines[0]?.['detail']],
    ['warn', 'test.notice', { message: 'notice 1', i: 1 }],
  )
  assert.notEqual(problems.recent(), recent, 'a copy: the caller cannot change what the bridge keeps')
})
