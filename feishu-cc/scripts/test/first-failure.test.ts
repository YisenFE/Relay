import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  endRunAtFailure,
  failedTest,
  FAILURE_VARIABLE,
  RUNNER_VARIABLE,
  type EndedTest,
  type TestProcess,
} from '../src/first-failure.ts'

/** A process whose parent is 700, in /ws, running /ws/test/a.test.ts: what the preload hooked, recorded and ended. */
function testProcess(
  env: NodeJS.ProcessEnv,
  mainThread = true,
): TestProcess & {
  after: ((test: EndedTest) => void)[]
  exit: ((code: number) => void)[]
  records: Map<string, string>
  terminated: number[]
} {
  const p = {
    env,
    ppid: 700,
    mainThread,
    argv: ['node', '/ws/test/a.test.ts'],
    cwd: '/ws',
    after: [] as ((test: EndedTest) => void)[],
    exit: [] as ((code: number) => void)[],
    records: new Map<string, string>(),
    terminated: [] as number[],
    afterEachTest: (listener: (test: EndedTest) => void) => p.after.push(listener),
    onExit: (listener: (code: number) => void) => p.exit.push(listener),
    record: (path: string, text: string) => {
      if (p.records.has(path)) throw new Error('EEXIST')
      p.records.set(path, text)
    },
    terminate: (pid: number) => p.terminated.push(pid),
  }
  return p
}

const ofRunner = (): ReturnType<typeof testProcess> =>
  testProcess({ [RUNNER_VARIABLE]: '700', [FAILURE_VARIABLE]: '/tmp/first' })

/** node's error for a failed test: ERR_TEST_FAILURE, holding the test's own error as its cause. */
const failure = (cause: unknown): Error => Object.assign(new Error('test failed'), { cause })

const ended = (passed: boolean, error?: unknown): EndedTest => ({
  passed,
  fullName: 'suite > a test',
  filePath: '/ws/test/a.test.ts',
  error,
})

test('a test file process of the named runner ends the runner at its first test that does not pass, once', () => {
  const p = ofRunner()
  endRunAtFailure(p)
  for (const listener of p.after) listener(ended(true))
  assert.deepEqual(p.terminated, [])
  assert.equal(p.records.size, 0)
  for (const listener of p.after) listener(ended(false, failure(new Error('no'))))
  assert.deepEqual(p.terminated, [700])
  for (const listener of p.after) listener(ended(false))
  for (const listener of p.exit) listener(1)
  assert.deepEqual(p.terminated, [700])
  assert.match(p.records.get('/tmp/first') ?? '', /^test\/a\.test\.ts > suite > a test\n {2}Error: no\n/)
})

test('a test file process of the named runner ends the runner when it exits non-zero, and not when it exits 0', () => {
  const passed = ofRunner()
  endRunAtFailure(passed)
  for (const listener of passed.exit) listener(0)
  assert.deepEqual(passed.terminated, [])
  assert.equal(passed.records.size, 0)
  const failed = ofRunner()
  endRunAtFailure(failed)
  for (const listener of failed.exit) listener(1)
  assert.deepEqual(failed.terminated, [700])
  assert.deepEqual([...failed.records], [['/tmp/first', 'test/a.test.ts exited 1 before its tests ended\n']])
})

test('the record goes where the command names it; a record that cannot be written still ends the run', () => {
  const unnamed = testProcess({ [RUNNER_VARIABLE]: '700' })
  endRunAtFailure(unnamed)
  for (const listener of unnamed.exit) listener(2)
  assert.deepEqual([unnamed.terminated, unnamed.records.size], [[700], 0])
  const empty = testProcess({ [RUNNER_VARIABLE]: '700', [FAILURE_VARIABLE]: '' })
  endRunAtFailure(empty)
  for (const listener of empty.exit) listener(2)
  assert.deepEqual([empty.terminated, empty.records.size], [[700], 0])
  // Another test file of the run recorded its failure first.
  const second = ofRunner()
  second.records.set('/tmp/first', 'the first\n')
  endRunAtFailure(second)
  for (const listener of second.exit) listener(2)
  assert.deepEqual([second.terminated, second.records.get('/tmp/first')], [[700], 'the first\n'])
})

test('the runner itself, a process whose parent is not the runner named, and a worker thread hook nothing', () => {
  for (const p of [
    testProcess({}),
    testProcess({ [RUNNER_VARIABLE]: '701' }),
    testProcess({ [RUNNER_VARIABLE]: '700' }, false),
  ]) {
    endRunAtFailure(p)
    assert.deepEqual([p.after.length, p.exit.length], [0, 0])
  }
})

test('a failed test is named by its file and suites, with the first eight lines of its own error', () => {
  const long = new Error('first')
  long.stack = Array.from({ length: 11 }, (_, n) => `line ${String(n + 1)}`).join('\n')
  assert.equal(
    failedTest(ended(false, failure(long)), '/ws'),
    [
      'test/a.test.ts > suite > a test',
      ...Array.from({ length: 8 }, (_, n) => `  line ${String(n + 1)}`),
      '  … 3 more lines',
    ].join('\n'),
  )
  const eight = new Error('eight')
  eight.stack = Array.from({ length: 8 }, (_, n) => `line ${String(n + 1)}`).join('\n')
  assert.equal(failedTest(ended(false, failure(eight)), '/ws').split('\n').length, 9)
  // An empty stack is what the error says; only a missing one gives way to its name and message.
  const silent = new Error('silent')
  silent.stack = ''
  assert.equal(failedTest(ended(false, failure(silent)), '/ws'), 'test/a.test.ts > suite > a test\n')
  const short = new Error('two\n\nlines')
  short.stack = 'Error: two\n\nlines'
  assert.equal(
    failedTest(ended(false, failure(short)), '/ws'),
    'test/a.test.ts > suite > a test\n  Error: two\n\n  lines',
  )
  // No stack: the name and message. An error without a cause is its own; anything else is written as it is.
  const bare = new TypeError('bare')
  delete bare.stack
  assert.equal(failedTest(ended(false, bare), '/ws'), 'test/a.test.ts > suite > a test\n  TypeError: bare')
  assert.equal(failedTest(ended(false, 'thrown'), '/ws'), 'test/a.test.ts > suite > a test\n  thrown')
  assert.equal(
    failedTest({ ...ended(false), filePath: '/elsewhere/b.test.ts' }, '/ws'),
    '/elsewhere/b.test.ts > suite > a test\n  undefined',
  )
  assert.equal(failedTest({ ...ended(false), filePath: undefined }, '/ws'), 'a test file > suite > a test\n  undefined')
  assert.equal(
    failedTest({ ...ended(false), filePath: '/wsx/a.test.ts' }, '/ws'),
    '/wsx/a.test.ts > suite > a test\n  undefined',
  )
})
