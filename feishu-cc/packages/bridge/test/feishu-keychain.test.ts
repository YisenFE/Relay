// The real shell of the `feishu` plugin's keychain port (brief seam 2; spec §8.9 "测试", §16.3 "读法"): readKeychain
// run on a fake `security`, a script the test writes to its own directory, which records the arguments it got and its
// process ID, and then prints, fails or hangs as the test asks, by a file of shell commands beside it that it reads.
// The keychain itself is never read. Each script ends by itself: the one that hangs sleeps 30 s, should the shell fail
// to kill it (CONTRIBUTING, "Nothing left behind").

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { NOT_FOUND, READ_LIMIT_MS, readKeychain, SECURITY, SERVICE } from '../src/plugins/feishu/keychain.ts'
import { APP_ID, scratch } from './helpers.ts'

/** A secret the tests can look for wherever it must not be. */
const SECRET = 'fake-secret-5f0c2e9a'

/**
 * A fake `security` in a directory of the test's own: it writes down its arguments and process ID, then runs the shell
 * commands `body`, which `does` replaces for its next run.
 */
function fakeSecurity(t: TestContext, body: string) {
  const dir = scratch(t, '')
  const command = join(dir, 'security')
  const does = (next: string): void => {
    writeFileSync(join(dir, 'body'), `${next}\n`)
  }
  does(body)
  const lines = ['#!/bin/sh', `echo $$ > '${dir}/pid'`, `printf '%s\\n' "$@" > '${dir}/args'`, `. '${dir}/body'`, '']
  writeFileSync(command, lines.join('\n'), { mode: 0o755 })
  return {
    command,
    does,
    /** The arguments it was last run with, one by one. */
    args: (): string[] => readFileSync(join(dir, 'args'), 'utf8').split('\n').slice(0, -1),
    /** The process ID of its last run. */
    pid: (): number => Number(readFileSync(join(dir, 'pid'), 'utf8')),
  }
}

/** The message `read` rejects with. */
async function rejection(read: Promise<string>): Promise<string> {
  try {
    await read
  } catch (error) {
    assert.ok(error instanceof Error)
    return error.message
  }
  return assert.fail('the read did not reject')
}

test('the command is run as find-generic-password -s feishu-cc -a <App ID> -w; what it prints is the secret, without the line end', async (t) => {
  const security = fakeSecurity(t, `printf '${SECRET}\\n'`)
  assert.equal(await readKeychain(APP_ID, security.command), SECRET)
  assert.deepEqual(security.args(), ['find-generic-password', '-s', 'feishu-cc', '-a', APP_ID, '-w'])
  security.does(`printf '${SECRET}'`)
  assert.equal(await readKeychain(APP_ID, security.command), SECRET, 'printed without a line end, it is taken whole')
})

test('by default it runs /usr/bin/security, by its absolute path, for the service feishu-cc, and waits 5 s at most', () => {
  assert.deepEqual([SECURITY, SERVICE, READ_LIMIT_MS], ['/usr/bin/security', 'feishu-cc', 5000])
})

test('no such item in the keychain, the exit status 44, is said as such', async (t) => {
  const stderr = 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'
  const security = fakeSecurity(t, `echo '${stderr}' >&2\nexit ${String(NOT_FOUND)}`)
  assert.equal(await rejection(readKeychain(APP_ID, security.command)), `钥匙串里没有 feishu-cc / ${APP_ID}`)
  assert.equal(NOT_FOUND, 44)
})

test('another failure says how the command ended and what it wrote to stderr, never what it printed', async (t) => {
  const item = `feishu-cc / ${APP_ID}`
  const security = fakeSecurity(t, `printf '${SECRET}\\n'\necho '  the keychain said no  ' >&2\nexit 51`)
  const failed = await rejection(readKeychain(APP_ID, security.command))
  assert.equal(failed, `读钥匙串里的 ${item} 失败：security 以 51 退出：the keychain said no`)
  assert.ok(!failed.includes(SECRET))
  security.does('exit 36')
  assert.equal(
    await rejection(readKeychain(APP_ID, security.command)),
    `读钥匙串里的 ${item} 失败：security 以 36 退出`,
  )
  security.does('kill -TERM $$')
  assert.equal(
    await rejection(readKeychain(APP_ID, security.command)),
    `读钥匙串里的 ${item} 失败：security 被 SIGTERM 结束`,
  )
})

test('a command that cannot start says why', async (t) => {
  const missing = join(scratch(t, ''), 'no-such-security')
  assert.equal(
    await rejection(readKeychain(APP_ID, missing)),
    `读钥匙串里的 feishu-cc / ${APP_ID} 失败：spawn ${missing} ENOENT`,
  )
})

test('a command that hangs is killed at the time limit, and the read rejects saying so; no process is left', async (t) => {
  // macOS checks an executable the first time it runs it, which took 70 to 300 ms here: the script runs once before it
  // hangs, so that it has written its process ID well within the limit.
  const security = fakeSecurity(t, `printf '${SECRET}'`)
  assert.equal(await readKeychain(APP_ID, security.command), SECRET)
  security.does('exec sleep 30')
  const limitMs = 1000
  const begun = Date.now()
  const failed = await rejection(readKeychain(APP_ID, security.command, limitMs))
  assert.ok(Date.now() - begun >= limitMs - 100, 'not before the limit')
  assert.equal(failed, `读钥匙串里的 feishu-cc / ${APP_ID} 超过 1 秒没有结果，已结束 security`)
  const pid = security.pid()
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `process ${String(pid)} is gone`)
})
