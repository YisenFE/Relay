import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runMutator } from '../src/mutator-run.ts'
import { isRunning } from '../src/processes.ts'
import { eventually, exit, owned, STAY } from './children.ts'

const MAIN = fileURLToPath(new URL('../src/main/mutator.ts', import.meta.url))
/** A directory of these tests, and in it the one temporary files go to while they run: empty again after each run. */
let scratch = ''
let temp = ''
const outer = process.env['TMPDIR']
before(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'feishu-cc-mutator-run-')))
  temp = join(scratch, 'tmp')
  mkdirSync(temp)
  process.env['TMPDIR'] = temp
})
after(() => {
  if (outer === undefined) delete process.env['TMPDIR']
  else process.env['TMPDIR'] = outer
  rmSync(scratch, { recursive: true, force: true })
})

/** A stand-in for mutator: node on `script`, which finds `out`, a file to write, in its first argument. */
const standIn = (script: string, out: string): string[] => ['-e', script, out]

test('a run gives the exit status of the command, started in the directory with its arguments', async () => {
  const script = "require('fs').writeFileSync(process.argv[1], process.cwd()); process.exit(3)"
  assert.deepEqual(await runMutator(process.execPath, standIn(script, join(scratch, 'cwd')), scratch), { status: 3 })
  assert.equal(readFileSync(join(scratch, 'cwd'), 'utf8'), scratch)
  assert.deepEqual(await runMutator(process.execPath, ['-e', ''], scratch), { status: 0 })
})

test('the command has a temporary directory of its own, deleted with what it left there once it ends', async () => {
  const out = join(scratch, 'tmpdir')
  const script =
    "const fs = require('fs'), os = require('os'), path = require('path');" +
    "fs.mkdtempSync(path.join(os.tmpdir(), 'left-')); fs.writeFileSync(process.argv[1], os.tmpdir())"
  await runMutator(process.execPath, standIn(script, out), temp)
  const own = readFileSync(out, 'utf8')
  assert.equal(dirname(own), temp)
  assert.deepEqual(readdirSync(temp), [])
})

test('a command a signal ended gives the signal', async () => {
  const script = "process.kill(process.pid, 'SIGTERM'); setTimeout(() => {}, 10_000)"
  assert.deepEqual(await runMutator(process.execPath, ['-e', script], temp), { signal: 'SIGTERM' })
  assert.deepEqual(readdirSync(temp), [])
})

test('a command that cannot start fails the run, which leaves no directory', async () => {
  await assert.rejects(runMutator(join(temp, 'no-such-program'), [], temp), /ENOENT/)
  assert.deepEqual(readdirSync(temp), [])
})

// --- main/mutator.ts, as the mutator step starts it ---------------------------------------------------------------

/** --preserve-symlinks: in mutator's worker the entry is a link, and its imports are the worker's files. */
function main(args: readonly string[]): ChildProcess {
  const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', MAIN, ...args], {
    detached: true,
    stdio: 'ignore',
  })
  owned(child.pid)
  return child
}

test('main/mutator.ts ends the way its command ended: with its exit status, or by its signal', async () => {
  assert.equal(await exit(main([process.execPath, '-e', 'process.exit(3)'])), 3)
  assert.equal(await exit(main([process.execPath, '-e', ''])), 0)
  const killed = "process.kill(process.pid, 'SIGKILL'); setTimeout(() => {}, 10_000)"
  assert.equal(await exit(main([process.execPath, '-e', killed])), 'SIGKILL')
  assert.deepEqual(readdirSync(temp), [])
})

test('main/mutator.ts told to end kills its command and deletes the temporary directory', async () => {
  const out = join(scratch, 'pid')
  const script = `require('fs').writeFileSync(process.argv[1], String(process.pid)); ${STAY}`
  const runner = main([process.execPath, ...standIn(script, out)])
  await eventually('the command started', () => existsSync(out) && readFileSync(out, 'utf8') !== '')
  const command = Number(readFileSync(out, 'utf8'))
  assert.equal(readdirSync(temp).length, 1)
  const ended = exit(runner)
  runner.kill('SIGTERM')
  assert.equal(await ended, 'SIGTERM')
  await eventually('the command is gone', () => !isRunning(command))
  assert.deepEqual(readdirSync(temp), [])
})
