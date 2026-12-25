import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { isRunning } from '../src/processes.ts'
import { parseOrder, watch, type Host, type Run } from '../src/watchdog.ts'
import { eventually, kill, LIFE_MS, owned, STAY } from './children.ts'

const RUN: Run = { leader: 700, owner: 600 }

/** A process table: the processes that exist; `killed` lists the groups killed. */
function table(running: number[]): Host & { running: number[]; killed: number[] } {
  const host = {
    running,
    killed: [] as number[],
    isRunning: (pid: number) => host.running.includes(pid),
    killGroup: (group: number) => {
      host.killed.push(group)
    },
  }
  return host
}

const soon = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40))

test('the watchdog reads its mode and the leader and the owner of its run, and refuses anything else', () => {
  assert.deepEqual(parseOrder(['start', '700', '600']), { mode: 'start', run: RUN })
  assert.deepEqual(parseOrder(['watch', '700', '600']), { mode: 'watch', run: RUN })
  assert.throws(() => parseOrder(['700', '600']), /the watchdog arguments\[0\]: must be one of start, watch/)
  assert.throws(() => parseOrder(['watch', '700']), /arguments\[2\]: must be a number/)
  assert.throws(() => parseOrder(['watch', '1', '600']), /arguments\[1\]: must be an integer of at least 2/)
  assert.throws(() => parseOrder(['watch', '700', '0']), /arguments\[2\]: must be an integer of at least 1/)
  assert.throws(() => parseOrder(['watch', '7.5', '600']), /arguments\[1\]: must be an integer of at least 2/)
  assert.throws(() => parseOrder(['watch', 'x', '600']), /arguments\[1\]: must be a number/)
  assert.throws(
    () => parseOrder(['watch', '700', '600', '500']),
    /takes a mode, a leader and an owner, not 4 arguments/,
  )
})

/** Watches the run on `host` until the test is over: a watchdog that never stops looking must not keep the test running. */
function watched(t: TestContext, host: Host): void {
  const timer = watch(RUN, host, 5)
  t.after(() => {
    clearInterval(timer)
  })
}

test('while the leader and the owner of its run exist, the watchdog kills nothing', async (t) => {
  const host = table([600, 700])
  watched(t, host)
  await soon()
  assert.deepEqual(host.killed, [])
})

test('once the leader is gone, the watchdog kills the group of the run, once', async (t) => {
  const host = table([600, 700])
  watched(t, host)
  await soon()
  host.running = [600]
  await soon()
  assert.deepEqual(host.killed, [700])
})

test('once the owner is gone, the watchdog kills the group of the run, once', async (t) => {
  const host = table([600, 700])
  watched(t, host)
  await soon()
  host.running = [700]
  await soon()
  assert.deepEqual(host.killed, [700])
})

// --- the process itself, started the way mutator's test command starts it ---------------------------------------

const WATCHDOG = fileURLToPath(new URL('../src/main/watchdog.ts', import.meta.url))
const scratches: string[] = []
/** The leaders of the runs started here: a watchdog a mutant keeps from ending is found by its leader and killed. */
const leaders: number[] = []
after(() => {
  for (const leader of leaders) for (const pid of watchdogsOf(leader)) kill(pid)
  for (const dir of scratches) rmSync(dir, { recursive: true, force: true })
})

/** What `ps` or `pgrep` prints for `args`, as numbers. */
function numbers(command: string, args: readonly string[]): number[] {
  return spawnSync(command, args, { encoding: 'utf8' }).stdout.split(/\s+/).filter(Boolean).map(Number)
}

/** The watchdogs of the run a leader leads, by their command line. */
function watchdogsOf(leader: number): number[] {
  return numbers('pgrep', ['-f', `watchdog\\.ts watch ${String(leader)} `])
}

/**
 * A run as mutator starts one: a shell in a session of its own that starts the watchdog and then becomes the leader.
 * The leader starts a child and both stay; the process ids of the leader, the child and the starter of the shell.
 *
 * The starter, the run's owner, ends after LIFE_MS and kills the shell's group first, whatever the watchdog does. In
 * mutator a run ends at its first failed test, before any `after` hook, and the shell and the starter are outside the
 * run's group. A mutant whose `start` watches instead never returns: the shell waits for it, the starter for the shell,
 * and it for either to end, for good (ticket 51). The group is killed only while the shell has not ended, so its id
 * cannot be another's.
 */
async function run(): Promise<{ leader: number; child: number; owner: number }> {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-cc-watchdog-'))
  scratches.push(dir)
  const child = `require('fs').writeFileSync(${JSON.stringify(join(dir, 'child'))}, String(process.pid)); ${STAY}`
  const leader = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' }); ${STAY}`
  // --preserve-symlinks: in mutator's worker the watchdog is a link, and its imports are the worker's files.
  const line = `"$NODE" --preserve-symlinks --preserve-symlinks-main "$WATCHDOG" start $$ $PPID; exec "$NODE" -e "$LEADER"`
  const shell = [
    `const sh = require('child_process').spawn('sh', ['-c', process.argv[1]], { detached: true, stdio: 'ignore' })`,
    `sh.on('spawn', () => require('fs').writeFileSync(${JSON.stringify(join(dir, 'leader'))}, String(sh.pid)))`,
    `setTimeout(() => { if (sh.exitCode === null && sh.signalCode === null) process.kill(-sh.pid, 'SIGKILL'); process.exit() }, ${String(LIFE_MS)})`,
  ].join('; ')
  const owner = spawn(process.execPath, ['-e', shell, line], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, NODE: process.execPath, WATCHDOG, LEADER: leader },
  })
  assert.ok(owner.pid !== undefined)
  owned(owner.pid)
  const pid = async (name: string): Promise<number> => {
    await eventually(
      `${name} started`,
      () => existsSync(join(dir, name)) && readFileSync(join(dir, name), 'utf8') !== '',
    )
    return Number(readFileSync(join(dir, name), 'utf8'))
  }
  const started = { leader: await pid('leader'), child: await pid('child'), owner: owner.pid }
  owned(started.leader)
  leaders.push(started.leader)
  // Long enough for a watchdog that killed at once, whatever it saw, to have done it.
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.ok(isRunning(started.leader) && isRunning(started.child), 'the watchdog killed a run that was not over')
  return started
}

test('the watchdog of a run is one process, outside the group it is to kill', async () => {
  const { leader } = await run()
  const [watchdog, ...others] = watchdogsOf(leader)
  assert.ok(watchdog !== undefined && others.length === 0)
  assert.notDeepEqual(numbers('ps', ['-o', 'pgid=', '-p', String(watchdog)]), [leader])
  assert.deepEqual(numbers('ps', ['-o', 'pgid=', '-p', String(leader)]), [leader])
})

test('a run whose leader is killed alone leaves nothing: its watchdog kills the rest of the group and ends', async () => {
  const { leader, child } = await run()
  process.kill(leader, 'SIGKILL')
  await eventually('the child the leader left is gone', () => !isRunning(child))
  await eventually('the watchdog has ended', () => watchdogsOf(leader).length === 0)
})

test('a run whose owner is gone leaves nothing: its watchdog kills the group, leader and all, and ends', async () => {
  const { leader, child, owner } = await run()
  process.kill(owner, 'SIGKILL')
  await eventually('the leader and its child are gone', () => !isRunning(leader) && !isRunning(child))
  await eventually('the watchdog has ended', () => watchdogsOf(leader).length === 0)
})
