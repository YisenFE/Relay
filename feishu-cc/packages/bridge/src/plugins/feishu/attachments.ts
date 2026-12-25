// The attachment cache (spec §2, §3.3 "附件缓存"): what `download` fetched from Feishu, under the plugin's cache
// directory as `attachments/<message ID>/<file>`, kept 7 days. The plugin sweeps it in setup() and before each download,
// with no timer of its own: everything downloaded more than 7 days before is deleted, and a message's directory with it
// once empty. A file's modification time is when it was downloaded, on the plugin's clock: the download sets it so,
// and the sweep reads it so. The host does not make the cache directory; the first download does, its directories
// their owner's alone (0700) and its files too (0600), as the log's are (spec §17 item 3), since they are whatever the
// person sent. Writing a file, its directory made first, is one synchronous step, as a sweep is: a sweep never finds a
// directory a download has just made still empty, and removes it.

import { existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { Clock, PluginLog } from '../../host/contract.ts'

/** How long a downloaded attachment is kept: 7 days, in ms (spec §3.3). */
export const KEEP_MS = 604_800_000

/** The attachment cache under the plugin's cache directory. */
export class Attachments {
  /** `<cacheDir>/attachments`. */
  readonly root: string
  private readonly clock: Clock
  private readonly log: PluginLog

  constructor(cacheDir: string, clock: Clock, log: PluginLog) {
    this.root = join(cacheDir, 'attachments')
    this.clock = clock
    this.log = log
  }

  /**
   * Deletes what was downloaded more than KEEP_MS ago, and the message directories that leaves empty; nothing when the
   * cache is not there yet. A failure is logged and ends this sweep, never thrown: the next sweep tries again, and a
   * download or a setup does not fail for it.
   */
  sweep(): void {
    try {
      sweepUnder(this.root, this.clock.now())
    } catch (error) {
      this.log.write('warn', 'attachments.sweep-failed', { error, detail: { root: this.root } })
    }
  }

  /** Writes `bytes` as `<root>/<messageId>/<name>`, downloaded now on the plugin's clock, and gives its path. */
  save(messageId: string, name: string, bytes: Uint8Array): string {
    const dir = join(this.root, messageId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, name)
    writeFileSync(path, bytes, { mode: 0o600 })
    const now = new Date(this.clock.now())
    utimesSync(path, now, now)
    return path
  }
}

/** Sweeps every message directory under `root`, and deletes what else is there once it is old. */
function sweepUnder(root: string, now: number): void {
  if (!existsSync(root)) return
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) sweepMessage(path, now)
    else dropOld(path, now)
  }
}

/** Deletes the old files of one message's directory, and the directory once nothing is left in it. */
function sweepMessage(dir: string, now: number): void {
  for (const name of readdirSync(dir)) dropOld(join(dir, name), now)
  if (readdirSync(dir).length === 0) rmdirSync(dir)
}

/**
 * Deletes `path`, whatever it is, when it was last changed more than KEEP_MS before `now`. Nothing else deletes in the
 * cache, so a path that vanished meanwhile is a failure of the sweep like any other.
 */
function dropOld(path: string, now: number): void {
  if (now - lstatSync(path).mtimeMs > KEEP_MS) rmSync(path, { recursive: true })
}

/** A file name's extension worth keeping: a dot and 1 to 10 letters or digits. */
const EXTENSION = /^\.[\dA-Za-z]{1,10}$/

/** The file name a Content-Disposition gives: `filename="…"`, `filename=…` or `filename*=UTF-8''…`. */
const DISPOSITION = /filename\*?=(?:UTF-8'')?"?([^";]+)/i

/** A picture's subtype in a Content-Type: `png` of `image/png`. */
const PICTURE = /^image\/(\w+)/i

/**
 * The extension a downloaded resource is saved with, so that a program that goes by it (Claude's reading of a picture)
 * sees what it is: the extension of the file name Feishu gives it, else a picture's subtype (`.png`); none when neither
 * tells.
 */
export function extensionOf(headers: Readonly<Record<string, string>>): string {
  const named = DISPOSITION.exec(header(headers, 'content-disposition'))?.[1]
  const extension = named === undefined ? '' : extname(named)
  if (EXTENSION.test(extension)) return extension
  const subtype = PICTURE.exec(header(headers, 'content-type'))?.[1]
  return subtype === undefined ? '' : `.${subtype}`
}

/** A header's value; empty when there is none. */
function header(headers: Readonly<Record<string, string>>, name: string): string {
  return headers[name] ?? ''
}
