import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { afterFailure, nodeHost, parseOrder, unmutated, workerOf, type Host } from '../src/after-failure.ts'

const root = mkdtempSync(join(tmpdir(), 'feishu-cc-after-failure-'))
after(() => {
  rmSync(root, { recursive: true, force: true })
})

function put(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

/** A workspace and one worker of mutator, laid out as workers.py lays it: copies of the configs and of the file under
 *  test in real directories along its path, links for everything else. */
function workspace(name: string): { real: string; worker: string } {
  const real = join(root, name, 'ws')
  put(join(real, 'package.json'), '{}')
  put(join(real, 'src/a.ts'), 'export const a = 1\n')
  put(join(real, 'src/b.ts'), 'export const b = 2\n')
  put(join(real, 'test/a.test.ts'), '')
  const worker = join(real, 'target/mutation-workers/run-1234/worker-0')
  put(join(worker, 'package.json'), '{}')
  put(join(worker, 'src/a.ts'), 'export const a = 1\n')
  symlinkSync(join(real, 'src/b.ts'), join(worker, 'src/b.ts'))
  symlinkSync(join(real, 'test'), join(worker, 'test'))
  return { real, worker }
}

test("the command's arguments: the run, the failed run's status, the record and the notes", () => {
  assert.deepEqual(parseOrder(['first', '1', '/t/r', '/w/n']), {
    attempt: 'first',
    status: 1,
    record: '/t/r',
    notes: '/w/n',
  })
  assert.equal(parseOrder(['again', '143', 'r', 'n']).attempt, 'again')
  assert.throws(() => parseOrder(['first', '1', 'r']), /takes an attempt, a status, a record and a notes file, not 3/)
  assert.throws(() => parseOrder(['first', '1', 'r', 'n', 'x']), /not 5 arguments/)
  assert.throws(() => parseOrder(['third', '1', 'r', 'n']), /arguments\[0\]/)
  // A status of 0 is no failed run: the command never calls it so, and it would read as a pass.
  assert.throws(() => parseOrder(['first', '0', 'r', 'n']), /arguments\[1\]/)
  assert.throws(() => parseOrder(['first', '1', '', 'n']), /arguments\[2\]/)
  assert.throws(() => parseOrder(['first', '1', 'r', '']), /arguments\[3\]/)
})

test('a worker is <root>/target/mutation-workers/run-*/worker-*, the innermost holding the directory', () => {
  assert.deepEqual(workerOf('/a/ws/target/mutation-workers/run-1/worker-3'), {
    worker: '/a/ws/target/mutation-workers/run-1/worker-3',
    real: '/a/ws',
  })
  assert.deepEqual(workerOf('/a/ws/target/mutation-workers/run-1/worker-3/sub/dir'), {
    worker: '/a/ws/target/mutation-workers/run-1/worker-3',
    real: '/a/ws',
  })
  assert.deepEqual(workerOf('/x/target/mutation-workers/run-1/worker-0/p/target/mutation-workers/run-2/worker-1'), {
    worker: '/x/target/mutation-workers/run-1/worker-0/p/target/mutation-workers/run-2/worker-1',
    real: '/x/target/mutation-workers/run-1/worker-0/p',
  })
  for (const cwd of [
    '/a/ws',
    '/a/ws/target/mutation-workers/run-1',
    '/a/ws/target/mutation-workers/x-1/worker-0',
    '/a/ws/target/workers/run-1/worker-0',
    '/a/ws/build/mutation-workers/run-1/worker-0',
    '/a/ws/target/mutation-workers/run-1/w-0',
    '/a/ws/target/mutation-workers/run-1/xworker-0',
    '/a/ws/target/mutation-workers/xrun-1/worker-0',
    'target/mutation-workers/run-1/worker-0',
  ])
    assert.equal(workerOf(cwd), undefined, cwd)
  assert.deepEqual(workerOf('/target/mutation-workers/run-1/worker-0'), {
    worker: '/target/mutation-workers/run-1/worker-0',
    real: '',
  })
})

test('a run held no mutant outside a worker, or in one whose every copy has the bytes of the real file', () => {
  const host = nodeHost(root)
  const { real, worker } = workspace('same')
  assert.equal(unmutated(real, host), "the workspace (mutator's run that times the tests)")
  assert.equal(unmutated(worker, host), "mutator's worker")
  assert.equal(unmutated(join(worker, 'src'), host), "mutator's worker")
  // The mutant: the copy of the file under test differs.
  const mutant = workspace('mutant')
  writeFileSync(join(mutant.worker, 'src/a.ts'), 'export const a = 0\n')
  assert.equal(unmutated(mutant.worker, host), undefined)
  // A copy the real tree lacks, or one it holds as something else, proves nothing.
  const extra = workspace('extra')
  put(join(extra.worker, 'src/c.ts'), '')
  assert.equal(unmutated(extra.worker, host), undefined)
  const directory = workspace('directory')
  put(join(directory.worker, 'test2/x'), '')
  mkdirSync(join(directory.real, 'test2/x'), { recursive: true })
  assert.equal(unmutated(directory.worker, host), undefined)
  // Neither a file, a directory nor a link.
  const fifo = workspace('fifo')
  assert.equal(spawnSync('mkfifo', [join(fifo.worker, 'src/pipe')]).status, 0)
  assert.equal(unmutated(fifo.worker, host), undefined)
})

/** A host that holds the files in memory and keeps what was printed. */
function fakeHost(cwd: string, files: Map<string, string>): Host & { printed: string[] } {
  const real = nodeHost(cwd)
  const printed: string[] = []
  return {
    cwd,
    read: (path) => (files.has(path) ? Buffer.from(files.get(path) ?? '') : real.read(path)),
    remove: (path) => files.delete(path),
    entries: (directory) => real.entries(directory),
    append: (path, text) => files.set(path, (files.get(path) ?? '') + text),
    print: (text) => printed.push(text),
    printed,
  }
}

const RECORD = 'test/a.test.ts > suite > flaky\n  Error: no\n    at stack\n'

test('after a failed run with no mutant the failure is printed and noted, and the tests run once more, only once', () => {
  const { worker } = workspace('retry')
  const files = new Map([
    ['/tmp/record', RECORD],
    ['/n', ''],
  ])
  const host = fakeHost(worker, files)
  assert.equal(afterFailure({ attempt: 'first', status: 1, record: '/tmp/record', notes: '/n' }, host), 0)
  assert.equal(files.has('/tmp/record'), false)
  assert.deepEqual(host.printed, [
    `The run's first failure:\n${RECORD}`,
    "No mutant was in this run (mutator's worker holds the workspace's own code): running the tests once more.\n",
  ])
  assert.equal(
    files.get('/n'),
    "the unmutated tests failed in mutator's worker, and ran again: test/a.test.ts > suite > flaky: Error: no\n",
  )
  files.set('/tmp/record', RECORD)
  assert.equal(afterFailure({ attempt: 'again', status: 1, record: '/tmp/record', notes: '/n' }, host), 1)
  assert.equal(host.printed.length, 3)
  assert.match(
    files.get('/n') ?? '',
    /\nthe unmutated tests failed again in mutator's worker: test\/a\.test\.ts > suite > flaky: Error: no\n$/,
  )
})

test("after a failed run with a mutant the failure is printed, and the status is the run's; no record says so", () => {
  const { worker } = workspace('mutated')
  writeFileSync(join(worker, 'src/a.ts'), 'export const a = 0\n')
  const files = new Map([
    ['/tmp/record', RECORD],
    ['/n', ''],
  ])
  const host = fakeHost(worker, files)
  assert.equal(afterFailure({ attempt: 'first', status: 1, record: '/tmp/record', notes: '/n' }, host), 1)
  assert.deepEqual(host.printed, [`The run's first failure:\n${RECORD}`])
  assert.equal(files.get('/n'), '')
  const unrecorded = fakeHost(join(root, 'mutated/ws'), new Map([['/n', '']]))
  assert.equal(afterFailure({ attempt: 'first', status: 7, record: join(root, 'none'), notes: '/n' }, unrecorded), 0)
  assert.equal(
    unrecorded.printed[0],
    'The tests failed (exit 7) with no failure recorded by a test file: the output above says why.\n',
  )
})

test('the host reads, removes, lists, appends and prints through node', () => {
  const host = nodeHost(root)
  const file = join(root, 'host/file')
  put(file, 'a')
  host.append(file, 'b')
  assert.equal(host.read(file)?.toString(), 'ab')
  host.remove(file)
  host.remove(file)
  assert.equal(host.read(file), undefined)
  host.print('')
})
