// The real shell of the `feishu` plugin's keychain port (spec §8.9 "分层", §16.3 "读法"): macOS's `security` command in
// a child process, by an absolute path and within a time limit, and no native module, which would be one more
// dependency to build. The tests run it on fake commands of their own, never on the keychain.

import { type ExecException, execFile } from 'node:child_process'

/** macOS's command-line front end to the keychain, by its absolute path (spec §16.3). */
export const SECURITY = '/usr/bin/security'

/** The service the App Secret is kept under in the keychain; its account is the App ID (spec §16.3 "密钥"). */
export const SERVICE = 'feishu-cc'

/**
 * How long a read may take before its process is killed: a keychain that asks the user to allow the read waits for
 * them, and setup() must not wait with it (spec §5.5 item 1).
 */
export const READ_LIMIT_MS = 5000

/** What `security` exits with when the keychain holds no such item: the low byte of errSecItemNotFound (-25300). */
export const NOT_FOUND = 44

/**
 * The App Secret of the app `appId`, as `<command> find-generic-password -s feishu-cc -a <appId> -w` prints it, the line
 * end it adds removed. Rejects with why it could not be read: the keychain holds no such item; the command failed or
 * could not start, with how and what it wrote to stderr; or it gave no answer within `limitMs`, and was killed. Its
 * output is read only when it succeeds, so the secret is never part of a rejection.
 */
export function readKeychain(appId: string, command = SECURITY, limitMs = READ_LIMIT_MS): Promise<string> {
  const args = ['find-generic-password', '-s', SERVICE, '-a', appId, '-w']
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: limitMs, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      if (error === null) resolve(stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout)
      else reject(new Error(unread(`${SERVICE} / ${appId}`, error, stderr, limitMs)))
    })
  })
}

/** Why the secret of the keychain item `item` (`feishu-cc / <App ID>`) was not read, in the words of a host notice. */
function unread(item: string, error: ExecException, stderr: string, limitMs: number): string {
  if (error.code === NOT_FOUND) return `钥匙串里没有 ${item}`
  if (error.killed === true) return `读钥匙串里的 ${item} 超过 ${String(limitMs / 1000)} 秒没有结果，已结束 security`
  const said = stderr.trim()
  return `读钥匙串里的 ${item} 失败：${said === '' ? ended(error) : `${ended(error)}：${said}`}`
}

/** How `security` ended, or why it did not start: its exit status, the signal that ended it, or node's error. */
function ended(error: ExecException): string {
  if (typeof error.code === 'number') return `security 以 ${String(error.code)} 退出`
  if (typeof error.signal === 'string') return `security 被 ${error.signal} 结束`
  return error.message
}
