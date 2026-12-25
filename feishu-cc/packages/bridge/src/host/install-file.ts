// The installation's mod token, from install.json in the configuration directory (spec §3.3, §7.2 "鉴权"): written by
// `feishu-cc install` (M7), read by the bridge. It is read again for every request outside /admin/, synchronously: the
// file is small, a request answered after a change of it already goes by the new one, and the bridge needs no watch of
// it, stalled or not. A file that is not there, cannot be read or holds no token gives no mod token, and every path
// outside /admin/ answers 401. Each change of what the file gives is logged once. Its `configDirs`, the config
// directories the mod was installed into, are read again for each call of the factory's `installed()` (spec §5.2
// "工厂收到的东西", §3.3), and logged by nobody: the token's reads already tell of a file that is missing or broken.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Log } from './log.ts'

export const INSTALL_FILE = 'install.json'

/** What `feishu-cc run` passes as the mod token: read it from install.json, again for each request. */
export const FROM_INSTALL: unique symbol = Symbol('install.json')

/** What reading install.json gave: the token, or why there is none. */
type Read = { readonly token: string } | { readonly missing: true } | { readonly problem: string }

export class InstallFile {
  readonly path: string
  private readonly log: Log
  /** What the last read gave, as logged; undefined before the first. */
  private last: Read | undefined

  constructor(configDir: string, log: Log) {
    this.path = join(configDir, INSTALL_FILE)
    this.log = log
    this.last = undefined
  }

  /** The mod token install.json holds now; undefined when it holds none. */
  token(): string | undefined {
    const read = readInstall(this.path)
    if (!sameRead(read, this.last)) this.note(read)
    this.last = read
    return 'token' in read ? read.token : undefined
  }

  /** Logs what a read gave, without the token. */
  private note(read: Read): void {
    const file = this.path
    if ('token' in read) this.log.write('info', 'install.loaded', { detail: { file } })
    else if ('missing' in read) this.log.write('info', 'install.missing', { detail: { file } })
    else this.log.write('warn', 'install.invalid', { detail: { file, problem: read.problem } })
  }
}

/**
 * The config directories install.json in `configDir` lists in `configDirs` now: what the factory's `installed()`
 * returns (spec §5.2 "工厂收到的东西"). None while the file is not there, cannot be read or is not JSON, has no
 * `configDirs`, or has one that is not a list of strings.
 */
export function installedDirs(configDir: string): readonly string[] {
  const read = parsedInstall(join(configDir, INSTALL_FILE))
  const dirs = 'value' in read ? keyOf(read.value, 'configDirs') : undefined
  return isStrings(dirs) ? dirs : []
}

function isStrings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/** install.json at `path`, parsed, or why it cannot be. */
type Parsed = { readonly value: unknown } | { readonly missing: true } | { readonly problem: string }

/** install.json at `path`: its token, or why there is none. */
export function readInstall(path: string): Read {
  const read = parsedInstall(path)
  return 'value' in read ? tokenIn(read.value) : read
}

function parsedInstall(path: string): Parsed {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : String(error)
    return code === 'ENOENT' ? { missing: true } : { problem: `读不了（${code}）` }
  }
  try {
    return { value: JSON.parse(text) }
  } catch {
    return { problem: '不是 JSON' }
  }
}

/** The `token` of install.json's content, a non-empty string; the other keys are install's (spec §3.3). */
function tokenIn(value: unknown): Read {
  const token = keyOf(value, 'token')
  return typeof token === 'string' && token !== '' ? { token } : { problem: '没有 token（非空字符串）' }
}

/** The value of `key` in `value` when that is an object; undefined otherwise. */
function keyOf(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

/** Whether two reads gave the same: the same token, both no file, or the same problem. */
function sameRead(a: Read, b: Read | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
