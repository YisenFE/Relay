import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gateReporter } from '../src/main/gate-reporter.ts'
import { parseRecords, type TestEvent } from '../src/tests.ts'

test("the reporter turns node's test events into one JSON line per finished test, paths relative to its directory", async () => {
  const reporter = gateReporter('/repo/ws')
  const events: TestEvent[] = [
    { type: 'test:pass', data: { name: 'a', nesting: 0, file: '/repo/ws/test/a.test.ts', details: { type: 'test' } } },
    { type: 'test:diagnostic', data: { name: 'tests 1', nesting: 0 } },
  ]
  const chunks: string[] = []
  reporter.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')))
  const ended = new Promise((resolve) => reporter.on('end', resolve))
  for (const event of events) reporter.write(event)
  reporter.end()
  await ended
  assert.deepEqual(parseRecords(chunks.join(''), 'reporter'), [
    { file: 'test/a.test.ts', path: ['a'], type: 'test', status: 'passed' },
  ])
})
