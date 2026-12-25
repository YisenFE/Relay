// config.yaml on disk (spec §16.1): read once at start, watched while the bridge runs, written back by the host.
//
// The watch follows docs/research/config-file-watching.md: it is on the directory, filtered by the file's name, never on
// the file (a write that replaces the file's inode silences a watch on the file), and blind to the event type. Each
// event restarts a 200 ms timer, and the file is read when it fires. A read whose content hashes the same as the last
// one taken in is ignored: that holds back the echo of our own writes and the repeated events of one save. The last one
// taken in counts whether it validated or not, so that putting a file back the way it was after a broken save is a
// change; it is never compared with the configuration in effect, or a file put back while a reload runs would be lost.
//
// The watch alone does not bound when a save is seen (ticket 46): on macOS a write made soon after the watch is attached
// can go unreported for good, a watch opened or closed elsewhere in the process can swallow events, and under load an
// event can come seconds late. So every 2 s the file is also read and hashed, and content that differs from the last
// one taken in counts as an event: a save is read within POLL_MS + DEBOUNCE_MS of the bridge's clock, reported or not.

import { createHash } from 'node:crypto'
import { type FSWatcher, mkdirSync, readFileSync, statSync, watch } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { type Document, isMap, isScalar, parseDocument, stringify } from 'yaml'
import type { Clock } from './clock.ts'
import { type Config, type Parsed, type Problem, parseConfig, placeText, problemText } from './config-schema.ts'
import type { Log } from './log.ts'
import { CONFIG_FILE } from './paths.ts'
import { writeWhole } from './whole-file.ts'

/** How long after the last event of the file the watch reads it. */
export const DEBOUNCE_MS = 200

/** How often the file is read to catch a save the watch did not report (spec §16.1 "监听"). */
export const POLL_MS = 2000

/** Why a write-back is refused when the file on disk does not validate: it may be the user's unfinished edit. */
export const CURRENT_INVALID = '配置文件当前有错，先在电脑上改对'

/** How a refused write-back's reason begins when the changes are at fault: the file would not validate after them. */
export const CHANGE_INVALID = '改动后的配置不合格'

/** What the configuration tells the rest of the host. */
export interface ConfigPorts {
  readonly clock: Clock
  readonly log: Log
  /** A host notice (spec §18 "宿主提示"): the log, with `detail`, and the status summary's recent problems. */
  notice(event: string, message: string, detail: Readonly<Record<string, unknown>>): void
  /** A read that validated, at `readAt` (ISO 8601, UTC), is the latest configuration to apply. */
  loaded(config: Config, readAt: string): void
}

/** The status summary's part for the configuration (spec §18). Times are ISO 8601, UTC. */
export interface ConfigStatus {
  /**
   * When the latest read that validated was read; null before any did. Once the kernel is made, the status summary
   * gives instead when the configuration in effect was read (src/host/driver.ts, Driver.loadedAt).
   */
  readonly loadedAt: string | null
  /** The file's latest content, when it did not validate and so is not in effect: when it was read, and why not. */
  readonly pending: { readonly readAt: string; readonly problems: readonly string[] } | null
}

/** One change of a write-back: the value at `path`, or the key removed when `value` is undefined. */
export interface ConfigChange {
  readonly path: readonly string[]
  readonly value: unknown
}

export type WriteResult = { readonly ok: true } | { readonly ok: false; readonly reason: string }

export class ConfigFile {
  readonly path: string
  private readonly dir: string
  private readonly ports: ConfigPorts
  private watcher: FSWatcher | undefined
  private cancelRead: (() => void) | undefined
  private cancelPoll: (() => void) | undefined
  /** The hash of the last content taken in, valid or not. */
  private lastHash: string | undefined
  private config: Config | undefined
  private loadedAt: number | undefined
  private pending: ConfigStatus['pending']
  /** The unknown keys of the last read that validated, by path, each with its content. */
  private unknown: Map<string, string>

  constructor(dir: string, ports: ConfigPorts) {
    this.dir = dir
    this.path = join(dir, CONFIG_FILE)
    this.ports = ports
    this.watcher = undefined
    this.cancelRead = undefined
    this.cancelPoll = undefined
    this.lastHash = undefined
    this.config = undefined
    this.loadedAt = undefined
    this.pending = null
    this.unknown = new Map()
  }

  /** The current configuration (spec §16.1): the last read that validated, which a reload applies; undefined while none has. */
  get current(): Config | undefined {
    return this.config
  }

  /**
   * Makes the directory, watches it, reads the file once, and starts polling it. Watching a directory that does not
   * exist throws, and a file written before the watch is attached would be missed, so the order is fixed (spec §16.1
   * "监听").
   *
   * The watcher gets no `error` listener on purpose: one that only logged would leave a dead watch and a bridge that
   * silently stops seeing changes, while an unhandled error ends the process and launchd starts a fresh one.
   */
  start(): void {
    mkdirSync(this.dir, { recursive: true })
    this.watcher = watch(this.dir, (_event, name) => {
      this.changed(name)
    })
    this.read()
    this.schedulePoll()
  }

  /** Stops watching and polling; a read that was due does not happen. */
  stop(): void {
    this.watcher?.close()
    this.watcher = undefined
    this.cancelRead?.()
    this.cancelRead = undefined
    this.cancelPoll?.()
    this.cancelPoll = undefined
  }

  status(): ConfigStatus {
    const loadedAt = this.loadedAt === undefined ? null : new Date(this.loadedAt).toISOString()
    return { loadedAt, pending: this.pending }
  }

  /**
   * Why config.yaml as it is on disk now does not validate, each problem in words with its place; none when it does.
   * Read now, as `write` reads it before it writes, and not taken from the last read, which the debounce may not have
   * reached yet: what a write-back made now would be refused for (spec §16.3 "写白名单").
   */
  problems(): readonly string[] {
    const found = parsed(readText(this.path))
    return found.ok ? [] : found.problems.map(problemText)
  }

  /**
   * Writes changes back (spec §16.1 "写回"), through yaml's document interface so that comments and order stay: the
   * file as it is on disk now must validate, every change must be made, and the result must validate, or nothing is
   * written. Changes that leave every value as it was write nothing and queue no reload: yaml's output is not the
   * user's text byte for byte, so writing it anyway would restyle the file and reload for nothing. An inline collection
   * is written without padding inside its brackets, the way the spec's examples write them (`["ou_old"]`, not
   * `[ "ou_old" ]`). The new text goes to a temporary file renamed over config.yaml, so a reader sees the old file or
   * the new one, whole. The text written is then taken in as the last read, so the watch's echo of it hashes the same
   * and is ignored.
   */
  write(changes: readonly ConfigChange[]): WriteResult {
    const current = readText(this.path)
    if (typeof current !== 'string' || !parseConfig(current).ok) return { ok: false, reason: CURRENT_INVALID }
    const edited = editConfig(current, changes)
    if ('reason' in edited) return { ok: false, reason: `${CHANGE_INVALID}：${edited.reason}` }
    if (edited.text === current) return { ok: true }
    const { text, parsed } = edited
    writeWhole(this.path, text, statSync(this.path).mode & 0o777)
    this.ports.log.write('info', 'config.written', { detail: { file: this.path } })
    this.take(text, parsed)
    return { ok: true }
  }

  private changed(name: string | null): void {
    if (name !== CONFIG_FILE) return
    this.ports.log.write('debug', 'config.event', { detail: { file: this.path } })
    this.due()
  }

  private schedulePoll(): void {
    this.cancelPoll = this.ports.clock.setTimeout(() => {
      this.poll()
      this.schedulePoll()
    }, POLL_MS)
  }

  /** Content other than the last taken in is a save the watch has not reported yet, if ever: it counts as an event. */
  private poll(): void {
    if (fingerprint(readText(this.path)) === this.lastHash) return
    this.ports.log.write('debug', 'config.polled', { detail: { file: this.path } })
    this.due()
  }

  /** (Re)starts the timer after which the file is read. */
  private due(): void {
    this.cancelRead?.()
    this.cancelRead = this.ports.clock.setTimeout(() => {
      this.cancelRead = undefined
      this.read()
    }, DEBOUNCE_MS)
  }

  /** Reads the file now, synchronously, so no write-back can land between reading it and taking it in. */
  private read(): void {
    const text = readText(this.path)
    this.take(text, parsed(text))
  }

  private take(text: string | Problem, parsed: Parsed): void {
    const hash = fingerprint(text)
    if (hash === this.lastHash) {
      this.ports.log.write('debug', 'config.unchanged', { detail: { file: this.path } })
      return
    }
    this.lastHash = hash
    const now = new Date(this.ports.clock.now()).toISOString()
    if (!parsed.ok) {
      const problems = parsed.problems.map(problemText)
      this.pending = { readAt: now, problems }
      this.ports.log.write('warn', 'config.invalid', { detail: { file: this.path, problems } })
      return
    }
    this.config = parsed.config
    this.loadedAt = this.ports.clock.now()
    this.pending = null
    this.ports.log.write('info', 'config.loaded', { detail: { file: this.path } })
    this.noticeUnknown(parsed.unknown)
    this.ports.loaded(parsed.config, now)
  }

  /**
   * One notice for each unknown key that is new or whose content changed since the last read that validated (spec
   * §16.1 "未知的键"). The memory is this process's: a restarted bridge notices them all again.
   */
  private noticeUnknown(keys: readonly { path: string; line: number | undefined; value: string }[]): void {
    const now = new Map<string, string>()
    for (const key of keys) {
      now.set(key.path, key.value)
      if (this.unknown.get(key.path) !== key.value) {
        this.ports.notice('config.unknown-key', `不认识的键 ${placeText(key)}，已忽略`, {
          file: this.path,
          key: key.path,
        })
      }
    }
    this.unknown = now
  }
}

/** A configuration's text with changes made in it, and what it parses to; or why it cannot be so changed. */
export type Edited =
  | { readonly text: string; readonly parsed: Extract<Parsed, { readonly ok: true }> }
  | { readonly reason: string }

/**
 * The configuration `current` with `changes` made through yaml's document interface, comments and order kept; its text
 * as it was when they leave every value as it was. `feishu-cc install` edits the file with it too (spec §3.5).
 */
export function editConfig(current: string, changes: readonly ConfigChange[]): Edited {
  const read = parseDocument(current)
  if (read.errors.length > 0) return { reason: problemsOf(parseConfig(current)) }
  const before: unknown = read.toJS()
  const doc = parseDocument(changes.reduce(filled, current))
  const unmade = edit(doc, changes)
  if (unmade !== undefined) return { reason: unmade }
  const text = isDeepStrictEqual(doc.toJS(), before) ? current : doc.toString({ flowCollectionPadding: false })
  const parsed = parseConfig(text)
  return parsed.ok ? { text, parsed } : { reason: problemsOf(parsed) }
}

/** Why a configuration does not validate, in one line; empty when it does. */
export function problemsOf(parsed: Parsed): string {
  return parsed.ok ? '' : parsed.problems.map(problemText).join('；')
}

/**
 * Makes `changes` in `doc`; what kept one from being made, or undefined when all were. A change names a key, so an empty
 * path is refused rather than taken as the whole file. Removing a key that is not there changes nothing, even under a
 * key that is not there either; setting a key below one that holds no mapping (`yaml` throws) is refused.
 */
function edit(doc: Document, changes: readonly ConfigChange[]): string | undefined {
  for (const change of changes) {
    if (change.path.length === 0) return '改动没有指明键'
    if (change.value === undefined) {
      if (doc.hasIn(change.path)) doc.deleteIn(change.path)
      continue
    }
    try {
      doc.setIn(change.path, change.value)
    } catch (error) {
      return `${change.path.join('.')} 写不进去（${error instanceof Error ? error.message : String(error)}）`
    }
  }
  return undefined
}

/**
 * `text` with `change` written on lines of its own under the section above it that is `key:` with nothing after it.
 * yaml's setIn does not write into one, and given a mapping there it would indent the comments that follow, which may
 * be whole sections the person has yet to uncomment. The text as it was when there is no such section.
 */
function filled(text: string, { path, value }: ConfigChange): string {
  const doc = parseDocument(text)
  if (value === undefined || doc.errors.length > 0) return text
  for (let end = 1; end < path.length; end += 1) {
    const place = emptyAt(doc, path.slice(0, end))
    if (place === undefined) continue
    const below = path.slice(end).reduceRight<unknown>((inner, key) => ({ [key]: inner }), value)
    const indent = ' '.repeat(place.key - (text.lastIndexOf('\n', place.key - 1) + 1) + 2)
    const lines = stringify(below).trimEnd().split('\n')
    const [head, tail] = [text.slice(0, place.from), text.slice(place.to)]
    const lineEnd = tail.includes('\n') ? tail.indexOf('\n') : tail.length
    const next = [head + tail.slice(0, lineEnd), ...lines.map((line) => indent + line)].join('\n') + tail.slice(lineEnd)
    return parseDocument(next).errors.length === 0 ? next : text
  }
  return text
}

/** Where the key `path` and its value are in the text, when the value is null; undefined for any other. */
function emptyAt(doc: Document, path: readonly string[]) {
  const pair = pairAt(doc, path)
  if (!isScalar(pair?.value) || pair.value.value !== null) return undefined
  const [key, value] = [rangeOf(pair.key), rangeOf(pair.value)]
  return key && value ? { key: key[0], from: value[0], to: value[1] } : undefined
}

/** The key `path` with its value, as they stand in the document. */
function pairAt(doc: Document, path: readonly string[]) {
  const above = path.length === 1 ? doc.contents : doc.getIn(path.slice(0, -1), true)
  return isMap(above) ? above.items.find(({ key }) => isScalar(key) && key.value === path.at(-1)) : undefined
}

function rangeOf(node: unknown) {
  return isScalar(node) ? node.range : undefined
}

/** The file's text parsed and validated; a file that could not be read does not validate, for the reason it could not. */
function parsed(text: string | Problem): Parsed {
  return typeof text === 'string' ? parseConfig(text) : { ok: false, problems: [text] }
}

/** What two reads are compared by: the content's hash, or the problem that kept the file from being read. */
function fingerprint(text: string | Problem): string {
  return typeof text === 'string' ? createHash('sha256').update(text).digest('hex') : problemText(text)
}

/** The file's text, or the problem that kept it from being read: not there, or not readable. */
function readText(path: string): string | Problem {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : String(error)
    const message = code === 'ENOENT' ? `配置文件不在：${path}` : `读不了配置文件（${code}）：${path}`
    return { path: '', line: undefined, message }
  }
}
