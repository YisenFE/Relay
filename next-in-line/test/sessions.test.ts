import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openSessions } from '../src/sessions.ts'

test('a session shows a batch while the page of its background command is open, not once that was killed', () => {
  const home = mkdtempSync(join(tmpdir(), 'next-in-line-'))
  const batches = join(home, 'receiving')
  for (const dir of [join(home, 'sessions'), batches]) mkdirSync(dir)
  const session = (pid: number, status: string): void =>
    writeFileSync(join(home, 'sessions', `${pid}.json`), JSON.stringify({ entrypoint: 'cli', sessionId: `s${pid}`, pid, status, statusUpdatedAt: 1 }))
  for (const [pid, status] of [[1, 'shell'], [2, 'shell'], [3, 'shell'], [4, 'busy']] as const) session(pid, status)
  writeFileSync(join(batches, 's1.json'), '{"pid":11}')
  writeFileSync(join(batches, 's2.json'), '{"pid":12}')
  writeFileSync(join(batches, 's4.json'), '{"pid":11}')
  const shown = openSessions([home], pid => pid !== 12, batches).map(({ id, showsBatch }) => [id, showsBatch])
  assert.deepEqual(shown, [['s1', true], ['s2', false], ['s3', false], ['s4', false]])
})
