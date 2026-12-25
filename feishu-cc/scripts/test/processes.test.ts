import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { isRunning, killGroup, untilStopped } from '../src/processes.ts'
import { eventually, exit, NOT_FOR_GOOD, owned, STAY } from './children.ts'

const scratches: string[] = []
after(() => {
  for (const dir of scratches) rmSync(dir, { recursive: true, force: true })
})

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-cc-processes-'))
  scratches.push(dir)
  return dir
}

/** Starts node on `script` in a process group of its own. */
function start(script: string, args: readonly string[] = []): ChildProcess {
  const child = spawn(process.execPath, ['-e', script, ...args], { detached: true, stdio: 'ignore' })
  owned(child.pid)
  return child
}

/** The process id a script wrote to `file`, once it has. */
async function pidIn(file: string): Promise<number> {
  await eventually(`${file} is written`, () => existsSync(file) && readFileSync(file, 'utf8') !== '')
  return Number(readFileSync(file, 'utf8'))
}

/** Writes its process id to the file named by its first argument, and stays. */
const NAMED = `require('fs').writeFileSync(process.argv[1], String(process.pid)); ${STAY}`

test('killGroup kills every process of a group, and a group that is gone is fine', async () => {
  const marker = join(scratch(), 'child')
  const parent = start(
    `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(NAMED)}, process.argv[1]], { stdio: 'ignore' }); ${STAY}`,
    [marker],
  )
  const child = await pidIn(marker)
  assert.ok(parent.pid !== undefined && isRunning(child))
  const ended = exit(parent)
  killGroup(parent.pid)
  assert.equal(await ended, 'SIGKILL')
  await eventually('the child of the group is gone', () => !isRunning(child))
  killGroup(parent.pid)
})

test('a process is running until it has exited', async () => {
  assert.ok(isRunning(process.pid))
  const child = start('')
  assert.ok(child.pid !== undefined)
  assert.equal(await exit(child), 0)
  assert.ok(!isRunning(child.pid))
})

test('untilStopped gives what the work gave, or throws what it threw, and disposes once after either', async () => {
  const listeners = (): number[] => (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((s) => process.listenerCount(s))
  const before = listeners()
  const events: string[] = []
  const dispose = (): void => {
    events.push('disposed')
  }
  const result = await untilStopped(dispose, () => {
    events.push('working')
    return Promise.resolve(7)
  })
  assert.equal(result, 7)
  await assert.rejects(
    untilStopped(dispose, () => Promise.reject(new Error('broke'))),
    /broke/,
  )
  assert.deepEqual(events, ['working', 'disposed', 'disposed'])
  assert.deepEqual(listeners(), before)
})

/** A script that works forever under untilStopped: it writes its process id to `ready`, and `disposed` to `log` when disposed. */
function worker(dir: string): { script: string; ready: string; log: string } {
  const ready = join(dir, 'ready')
  const log = join(dir, 'log')
  const script = join(dir, 'worker.mjs')
  writeFileSync(
    script,
    `import { appendFileSync, writeFileSync } from 'node:fs'
import { untilStopped } from ${JSON.stringify(new URL('../src/processes.ts', import.meta.url).href)}
${NOT_FOR_GOOD}
await untilStopped(
  () => appendFileSync(${JSON.stringify(log)}, 'disposed\\n'),
  () => new Promise(() => { writeFileSync(${JSON.stringify(ready)}, String(process.pid)) }),
)
`,
  )
  return { script, ready, log }
}

test('a process told to end disposes once and ends by that signal', async () => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    const { script, ready, log } = worker(scratch())
    const child = spawn(process.execPath, [script], { detached: true, stdio: 'ignore' })
    const pid = await pidIn(ready)
    owned(pid)
    const ended = exit(child)
    process.kill(pid, signal)
    assert.equal(await ended, signal)
    assert.equal(readFileSync(log, 'utf8'), 'disposed\n')
  }
})

test('a process whose starter is gone disposes and ends, though nothing told it', async () => {
  const { script, ready, log } = worker(scratch())
  const starter = start(
    `require('child_process').spawn(process.execPath, [process.argv[1]], { stdio: 'ignore' }); ${STAY}`,
    [script],
  )
  const pid = await pidIn(ready)
  // Long enough for a process that ended at once, whoever started it, to be seen as such.
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.ok(isRunning(pid) && !existsSync(log))
  assert.ok(starter.pid !== undefined)
  process.kill(starter.pid, 'SIGKILL')
  await eventually('the worker is gone', () => !isRunning(pid))
  assert.equal(readFileSync(log, 'utf8'), 'disposed\n')
})
