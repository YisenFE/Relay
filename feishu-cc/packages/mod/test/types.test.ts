// npm run types (dev/types.ts) when claude fails: one line saying what to do, exit 1, no stack. The script starts a
// background Claude Code session when claude works, so these tests run it only against a fake claude that fails, on a
// PATH that holds nothing else: a fake that succeeded would have the script replace .claude-plugin/types.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

const MOD = join(import.meta.dirname, '..')
const SCRIPT = join(MOD, 'dev', 'types.ts')

interface Ran {
  readonly status: number | null
  readonly stderr: string
  /** The arguments of each call of the fake claude, a line each. */
  readonly calls: string[]
}

/** A directory removed when the test ends. */
function tempDir(t: TestContext, name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `feishu-cc-types-test-${name}-`))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

/**
 * Runs the script from packages/mod, as npm run -w does, with `args`; PATH holds only a fake claude running `body`
 * (sh), or nothing when `body` is undefined.
 */
function runTypes(t: TestContext, body: string | undefined, args: readonly string[]): Ran {
  const bin = tempDir(t, 'bin')
  const log = join(bin, 'calls.log')
  writeFileSync(log, '')
  if (body !== undefined) {
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n${body}\n`)
    chmodSync(join(bin, 'claude'), 0o755)
  }
  const ran = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: MOD,
    encoding: 'utf8',
    env: { ...process.env, PATH: bin },
  })
  return { status: ran.status, stderr: ran.stderr, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) }
}

/** The script's own last line, after asserting that there is no stack trace. */
function lastLine(ran: Ran): string {
  assert.doesNotMatch(ran.stderr, /\n\s+at /, 'no stack trace')
  return ran.stderr.trimEnd().split('\n').at(-1) ?? ''
}

test('claude --bg refusing the directory: its message, then one line naming the directory, -- <trusted directory> and CLAUDE_CONFIG_DIR; exit 1', (t) => {
  const trusted = tempDir(t, 'trusted')
  const ran = runTypes(t, `echo "Workspace not trusted." >&2\nexit 1`, [trusted])
  assert.equal(ran.status, 1)
  assert.match(ran.stderr, /^Workspace not trusted\.$/m)
  const line = lastLine(ran)
  assert.match(line, /^npm run types: claude --bg --plugin-dir \S+ failed in /)
  assert.ok(line.includes(`failed in ${trusted}:`), line)
  assert.ok(line.includes('npm run types -w @feishu-cc/mod -- <trusted directory>'), line)
  assert.ok(line.includes('CLAUDE_CONFIG_DIR'), line)
  assert.equal(ran.calls.length, 1)
  assert.match(ran.calls[0] ?? '', /^--bg --plugin-dir /)
})

test('with no directory given, claude runs in packages/mod, the current directory under npm run -w, and the line says so', (t) => {
  const ran = runTypes(t, `echo "Workspace not trusted." >&2\nexit 1`, [])
  assert.equal(ran.status, 1)
  const line = lastLine(ran)
  // process.cwd() is the real path; a copy of the workspace (mutator's) may sit behind a symbolic link.
  const cwd = realpathSync(MOD)
  assert.ok(line.includes(`failed in ${cwd}:`), line)
  assert.ok(line.includes(`(without it, ${cwd} is used)`), line)
})

test('claude on PATH missing, or claude --bg printing no session id: one line each, exit 1', (t) => {
  const missing = runTypes(t, undefined, [])
  assert.equal(missing.status, 1)
  assert.match(
    lastLine(missing),
    /^npm run types: claude is not on PATH: put the Claude Code you use on PATH, then run again$/,
  )
  const silent = runTypes(t, `echo "something else"\nexit 0`, [])
  assert.equal(silent.status, 1)
  assert.match(lastLine(silent), /^npm run types: claude --bg printed no session id \("something else"\): run again/)
  assert.equal(silent.calls.length, 1)
})
