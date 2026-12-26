// The real shells of the `claude-code` plugin's two ports to Claude Code's command (brief seam 2; spec §3.4, §7.7,
// §7.8): running `claude`, on a fake command, a script the test writes to its own directory, which records its
// arguments, working directory, CLAUDE_CONFIG_DIR and process ID, and then prints, fails or hangs as the test asks; and
// reading a background job's state.json from directories of the test's own. Claude Code itself is never run. Each
// script ends by itself within seconds, should the shell fail to kill it (CONTRIBUTING, "Nothing left behind").

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  defaultCommand,
  FALLBACK_SHELL,
  loginShell,
  readJob,
  runClaude,
} from '../src/plugins/claude-code/claude-run.ts'
import type { ClaudeRun } from '../src/plugins/claude-code/plugin.ts'
import { scratch, until } from './helpers.ts'

/**
 * A fake `claude` in a directory of the test's own: it writes down its arguments one per line, its working directory,
 * its CLAUDE_CONFIG_DIR (`unset` when it has none) and its process ID, then runs the shell commands `body`.
 */
function fakeClaude(t: TestContext, body: string) {
  const dir = scratch(t, '')
  const command = join(dir, 'claude')
  writeFileSync(join(dir, 'body'), `${body}\n`)
  const lines = [
    '#!/bin/sh',
    `echo $$ > '${dir}/pid'`,
    `printf '%s\\n' "$@" > '${dir}/args'`,
    `pwd -P > '${dir}/cwd'`,
    `echo "\${CLAUDE_CONFIG_DIR-unset}" > '${dir}/env'`,
    `. '${dir}/body'`,
    '',
  ]
  writeFileSync(command, lines.join('\n'), { mode: 0o755 })
  const read = (name: string): string => readFileSync(join(dir, name), 'utf8').slice(0, -1)
  return {
    dir,
    command,
    /** The arguments it was last run with, one by one. */
    args: (): string[] => read('args').split('\n'),
    cwd: (): string => read('cwd'),
    env: (): string => read('env'),
    read,
  }
}

/** A run of `command` with `args`, in `cwd`, with CLAUDE_CONFIG_DIR removed, within `timeoutMs` (15 s by default). */
function run(command: string, args: readonly string[], cwd: string, more: Partial<ClaudeRun> = {}): ClaudeRun {
  return { argv: [command, ...args], cwd, configDir: null, timeoutMs: 15_000, ...more }
}

test('runs the command with the arguments appended, each whole, in the working directory asked; gives its exit status, its stdout and its stderr apart', async (t) => {
  const claude = fakeClaude(t, "echo 'backgrounded · 254be3e5 (idle)'\necho 'note: woke' >&2\nexit 3")
  const work = scratch(t, '')
  const exit = await runClaude(run(claude.command, ['--bg', '--name', 'a name with  spaces', '$HOME', ''], work))
  assert.deepEqual(exit, {
    outcome: 'exited',
    code: 3,
    stdout: 'backgrounded · 254be3e5 (idle)\n',
    stderr: 'note: woke\n',
  })
  assert.deepEqual(claude.args(), ['--bg', '--name', 'a name with  spaces', '$HOME', ''])
  assert.equal(claude.cwd(), realpathSync(work))
})

test('stdin is /dev/null: a command that reads it reaches its end at once and does not hang', async (t) => {
  const claude = fakeClaude(t, 'cat > "$(dirname "$0")/stdin"\necho read')
  const exit = await runClaude(run(claude.command, [], claude.dir, { timeoutMs: 5000 }))
  assert.deepEqual(exit, { outcome: 'exited', code: 0, stdout: 'read\n', stderr: '' })
  assert.equal(readFileSync(join(claude.dir, 'stdin'), 'utf8'), '')
})

test('CLAUDE_CONFIG_DIR is set to the one asked, or removed when it is null, whatever the bridge has', async (t) => {
  const claude = fakeClaude(t, 'exit 0')
  const before = process.env['CLAUDE_CONFIG_DIR']
  process.env['CLAUDE_CONFIG_DIR'] = '/the/bridge/has/this'
  t.after(() => {
    if (before === undefined) delete process.env['CLAUDE_CONFIG_DIR']
    else process.env['CLAUDE_CONFIG_DIR'] = before
  })
  await runClaude(run(claude.command, [], claude.dir, { configDir: '/u/other instance' }))
  assert.equal(claude.env(), '/u/other instance')
  await runClaude(run(claude.command, [], claude.dir, { configDir: null }))
  assert.equal(claude.env(), 'unset')
})

test('past its time limit the run is timed out at once, with what it wrote so far, and its whole process group is killed', async (t) => {
  const claude = fakeClaude(t, 'sleep 8 &\necho $! > "$(dirname "$0")/child"\necho started\nwait')
  const exit = await runClaude(run(claude.command, [], claude.dir, { timeoutMs: 2000 }))
  assert.deepEqual(exit, { outcome: 'timedOut', stdout: 'started\n', stderr: '' })
  const child = Number(claude.read('child'))
  const runs = (): boolean => {
    try {
      process.kill(child, 0)
      return true
    } catch {
      return false
    }
  }
  await until(() => !runs(), 4000)
})

test('a process the command left in the background holding its output does not hold the run: it ends shortly after the command exits, with what the command wrote', async (t) => {
  const claude = fakeClaude(t, "sleep 5 &\necho 'backgrounded · 254be3e5 (idle)'\necho note >&2\nexit 3")
  const exit = await runClaude(run(claude.command, [], claude.dir, { timeoutMs: 4000 }))
  assert.deepEqual(exit, {
    outcome: 'exited',
    code: 3,
    stdout: 'backgrounded · 254be3e5 (idle)\n',
    stderr: 'note\n',
  })
})

test('what a run is given is on its stdin, whole; without, there is nothing to read; a command that leaves it unread is told by how it exited', async (t) => {
  const reads = fakeClaude(t, 'cat')
  const input = '第一行\n'.repeat(20_000)
  const exit = await runClaude(run(reads.command, [], reads.dir, { input }))
  assert.deepEqual(exit, { outcome: 'exited', code: 0, stdout: input, stderr: '' })
  const without = await runClaude(run(reads.command, [], reads.dir))
  assert.deepEqual(without, { outcome: 'exited', code: 0, stdout: '', stderr: '' })
  const leaves = fakeClaude(t, 'exec 0<&-\necho no >&2\nexit 1')
  const unread = await runClaude(run(leaves.command, [], leaves.dir, { input }))
  assert.deepEqual(unread, { outcome: 'exited', code: 1, stdout: '', stderr: 'no\n' })
  assert.equal((await runClaude(run(join(leaves.dir, 'missing'), [], leaves.dir, { input }))).outcome, 'exited')
})

test('a command that cannot be started exits with no status, saying why on stderr', async (t) => {
  const dir = scratch(t, '')
  const exit = await runClaude(run(join(dir, 'missing'), [], dir))
  assert.deepEqual({ ...exit, stderr: '' }, { outcome: 'exited', code: null, stdout: '', stderr: '' })
  assert.match(exit.stderr, /ENOENT/)
})

test('a job’s state.json is read whole; none, one that is no JSON or not an object, is nothing', (t) => {
  const dir = scratch(t, '')
  const job = (jobId: string, text: string): void => {
    mkdirSync(join(dir, 'jobs', jobId), { recursive: true })
    writeFileSync(join(dir, 'jobs', jobId, 'state.json'), text)
  }
  const state = { state: 'failed', detail: 'source session x not found', updatedAt: '2026-12-09T08:00:12.000Z' }
  job('254be3e5', JSON.stringify(state))
  job('00000001', '{ not json')
  job('00000002', '[1]')
  job('00000003', 'null')
  assert.deepEqual(readJob(dir, '254be3e5'), state)
  for (const jobId of ['00000001', '00000002', '00000003', '00000004'])
    assert.equal(readJob(dir, jobId), undefined, jobId)
  assert.equal(readJob(join(dir, 'missing'), '254be3e5'), undefined, 'no such config dir')
})

test('the default command runs claude through the login shell, interactive and login, the arguments passed on as they are', () => {
  assert.deepEqual(defaultCommand('/bin/bash'), ['/bin/bash', '-i', '-l', '-c', 'claude "$@"', 'claude'])
})

test('the login shell is the account’s, not $SHELL; /bin/zsh when the account has none or cannot be read', () => {
  assert.equal(
    loginShell(() => ({ shell: '/opt/fish' })),
    '/opt/fish',
  )
  assert.equal(
    loginShell(() => ({ shell: null })),
    FALLBACK_SHELL,
  )
  assert.equal(
    loginShell(() => ({ shell: '' })),
    FALLBACK_SHELL,
  )
  assert.equal(
    loginShell(() => {
      throw new Error('no such user')
    }),
    FALLBACK_SHELL,
  )
  assert.equal(FALLBACK_SHELL, '/bin/zsh')
  assert.equal(typeof loginShell(), 'string', 'the account of the process running the tests')
})
