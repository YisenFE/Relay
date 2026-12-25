// The real shell of the `claude-code` plugin's process port (spec §7.2 "进程在不在", "薄壳过门槛"; protocol rule 17),
// run on real processes: the test process itself, a child that exited and was reaped, a zombie, process 1 and a pid no
// process has; the buffer made too small reaches the branch where the read fails. Linux's branch reads a fake /proc
// written to a directory of the test's own. Each process a test starts ends by itself (CONTRIBUTING, "Nothing left
// behind"): the zombie's parent sleeps 10 s at most, and the test ends it sooner.

import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { darwinStart, linuxStart, lstart, processStart, UNREADABLE } from '../src/plugins/claude-code/process-start.ts'
import { scratch } from './helpers.ts'

/** What `ps -o <field>=` prints for `pid` in UTC and the C locale, trimmed; '' when no process has it. */
function ps(field: string, pid: number): string {
  const ran = spawnSync('ps', ['-o', `${field}=`, '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  })
  return ran.stdout.trim()
}

/** A zombie: the `true` that `sh` starts and never reaps, since it becomes a `sleep` that does not wait for it. */
async function zombie(t: TestContext): Promise<number> {
  const parent = spawn('/bin/sh', ['-c', '/usr/bin/true & echo $!; exec /bin/sleep 10'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  t.after(() => parent.kill('SIGKILL'))
  parent.stdout.setEncoding('utf8')
  let printed = ''
  for await (const chunk of parent.stdout) {
    printed += String(chunk)
    if (printed.includes('\n')) break
  }
  const pid = Number(printed.trim())
  // `true` exits at once; it is a zombie from then until its parent, `sleep`, ends.
  for (let tries = 0; tries < 100 && !ps('stat', pid).startsWith('Z'); tries += 1) await sleep(20)
  return pid
}

test('the test process’s own start reads as ps -o lstart= prints it in UTC, the same each time', () => {
  const own = processStart(process.pid)
  assert.equal(own, ps('lstart', process.pid))
  assert.equal(processStart(process.pid), own)
})

test('process 1, another user’s, is read', () => {
  assert.equal(processStart(1), ps('lstart', 1))
})

test('a child that exited and was reaped has no start', () => {
  const child = spawnSync(process.execPath, ['-e', ''])
  assert.equal(processStart(child.pid), undefined)
})

test('no process has the largest pid: no start', () => {
  assert.equal(processStart(2147483647), undefined)
})

test('a zombie, exited and not yet reaped, has ended', async (t) => {
  const pid = await zombie(t)
  assert.ok(ps('stat', pid).startsWith('Z'), 'ps shows it as a zombie')
  assert.equal(processStart(pid), undefined)
})

test('a buffer too small for the kernel’s record makes the read fail: unreadable, which says nothing', () => {
  assert.equal(darwinStart(process.pid, 100), UNREADABLE)
})

test('the start is written as ps writes it: day, month, the day of the month padded with a space, time, year', () => {
  assert.equal(lstart(Date.UTC(2026, 11, 5, 8, 0, 0) / 1000), 'Sat Dec  5 08:00:00 2026')
  assert.equal(lstart(Date.UTC(2026, 11, 18, 7, 25, 44) / 1000), 'Fri Dec 18 07:25:44 2026')
  assert.equal(
    execFileSync('date', ['-u', '-r', '1797218504', '+%a %b %e %T %Y'], { encoding: 'utf8' }).trim(),
    lstart(1797218504),
  )
})

/** A fake /proc in a directory of the test's own, holding `stat` files by pid. */
function fakeProc(t: TestContext, stats: Readonly<Record<number, string>>): string {
  const root = scratch(t, '')
  for (const [pid, stat] of Object.entries(stats)) {
    mkdirSync(join(root, pid))
    writeFileSync(join(root, pid, 'stat'), stat)
  }
  return root
}

/** A stat line of process `pid` named `name`, in state `state`, started at `start` clock ticks after boot (field 22). */
function statLine(pid: number, name: string, state: string, start: string): string {
  const between = Array.from({ length: 18 }, (_, i) => String(i + 4))
  return `${String(pid)} (${name}) ${state} ${between.join(' ')} ${start} 4096 77 18446744073709551615\n`
}

test('Linux: field 22 of /proc/<pid>/stat, past a command name that holds spaces and parentheses', (t) => {
  const root = fakeProc(t, { 100: statLine(100, 'a (b) c', 'S', '987654'), 200: statLine(200, 'zz', 'Z', '5') })
  assert.equal(linuxStart(100, root), '987654')
  assert.equal(linuxStart(200, root), undefined, 'a zombie has ended')
  assert.equal(linuxStart(300, root), undefined, 'no process has the pid')
})

test('Linux: a stat that cannot be read, or ends before field 22, is unreadable', (t) => {
  const fields = Array.from({ length: 18 }, (_, i) => String(i + 4)).join(' ')
  const root = fakeProc(t, { 100: `100 (short) S ${fields}`, 300: `300 (just) S ${fields} 4321` })
  mkdirSync(join(root, '200', 'stat'), { recursive: true })
  assert.equal(linuxStart(100, root), UNREADABLE, 'field 21 is its last')
  assert.equal(linuxStart(200, root), UNREADABLE, 'a directory where the file should be')
  assert.equal(linuxStart(300, root), '4321', 'field 22 is its last')
})
