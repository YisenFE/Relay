// The bridge's log: one JSON object per line (spec §18), in bridge.log in the log directory, rotated by day and kept 14
// days. One sink owns the file: the host's log and every plugin's (a view bound to its name, `Log.bound`) write through
// it, so that only one of them rotates the file at a time in this process. The day is the UTC date of a line's time,
// as the time itself is UTC. A line goes to bridge.log while the file holds that day's lines; at the first line of a
// later day, the file is renamed bridge.log.<the day it holds> and a new one started, and the dated files 14 days old
// or older are deleted. The day the file holds is read from its first line, not kept from the last write: another
// process (a second `feishu-cc run`, which logs that it found one running) or an earlier run may have written it. A
// line's message content (the text of a message) is written only while `log.include_content` is true (spec §17 item 3),
// and the log is its owner's alone: the directory 0700, its files 0600, as made and wherever found wider (spec §18).

import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import type { Clock } from './clock.ts'

export type Level = 'debug' | 'info' | 'warn' | 'error'

/** What a line carries beyond its time, level, plugin and event. */
export interface LogExtra {
  readonly session?: string
  readonly error?: unknown
  readonly detail?: Readonly<Record<string, unknown>>
  /**
   * Message content, such as the text of a message from Feishu: merged into `detail` only while the configuration in
   * effect has `log.include_content` true, and dropped otherwise (spec §17 item 3).
   */
  readonly content?: Readonly<Record<string, unknown>>
}

/** One line of the log. `plugin` is null for what the host writes. */
export interface LogLine {
  readonly time: string
  readonly level: Level
  readonly plugin: string | null
  readonly session: string | null
  readonly event: string
  readonly error?: string
  readonly detail?: Readonly<Record<string, unknown>>
}

/** The log directory's mode: its owner's alone, since a line may carry the text of a message (spec §18). */
const DIR_MODE = 0o700

/** The mode of the log's files, bridge.log and the dated ones: read and written by their owner alone. */
const FILE_MODE = 0o600

/** The file the log writes to, in the log directory. */
export const LOG_FILE = 'bridge.log'

/** How many days of logs are kept: today's file and the dated files of the 13 days before it. */
export const KEEP_DAYS = 14

const DAY_MS = 86_400_000

/** A dated file of an earlier day: bridge.log.YYYY-MM-DD. */
const DATED = /^bridge\.log\.(\d{4}-\d{2}-\d{2})$/

/** How much of the file's start is read for its first line's time; a line's time comes within its first bytes. */
const HEAD_BYTES = 256

/** The UTC date (YYYY-MM-DD) of an ISO 8601 time. */
function dayOf(time: string): string {
  return time.slice(0, 10)
}

/** The file of a day before today, in the log directory `dir`. */
export function datedFile(dir: string, day: string): string {
  return join(dir, `${LOG_FILE}.${day}`)
}

/**
 * The day of the first line of the file at `path`: the date of its `time`. Undefined when the file is missing or
 * empty, or its start is no line with a time (a file of no known shape is taken as today's and written on).
 */
export function firstDay(path: string): string | undefined {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return undefined
  }
  try {
    const head = Buffer.alloc(HEAD_BYTES)
    const read = readSync(fd, head, 0, HEAD_BYTES, 0)
    return timeDay(head.subarray(0, read).toString('utf8'))
  } finally {
    closeSync(fd)
  }
}

/** The date of the `time` a line of the log starts with (`{"time":"…"`); undefined for anything else. */
function timeDay(head: string): string | undefined {
  const found = /^\{"time":"(\d{4}-\d{2}-\d{2})T/.exec(head)
  return found?.[1]
}

/**
 * Deletes the dated files in `dir` whose day is `KEEP_DAYS` or more days before `today`; any other file stays.
 * Returns the names it deleted.
 */
export function prune(dir: string, today: string): string[] {
  const cutoff = new Date(Date.parse(`${today}T00:00:00.000Z`) - KEEP_DAYS * DAY_MS).toISOString().slice(0, 10)
  const old = readdirSync(dir).filter((name) => {
    const day = DATED.exec(name)?.[1]
    return day !== undefined && day <= cutoff
  })
  for (const name of old) rmSync(join(dir, name), { force: true })
  return old
}

/**
 * Narrows the log's files in `dir`, bridge.log and the dated files, to `FILE_MODE`; any other file stays as it is. A
 * file the log makes is made with that mode; this is for those an earlier version, or someone else, left wider.
 */
function narrow(dir: string): void {
  for (const name of readdirSync(dir)) if (name === LOG_FILE || DATED.test(name)) chmodSync(join(dir, name), FILE_MODE)
}

/**
 * Moves bridge.log in `dir`, which holds the lines of `day`, to its dated file. A dated file of that day that exists
 * already (a run that rotated it, then a line of that day written after) gets the lines appended, rather than lost.
 */
function rotate(dir: string, day: string): void {
  const current = join(dir, LOG_FILE)
  const dated = datedFile(dir, day)
  if (!existsSync(dated)) {
    renameSync(current, dated)
    return
  }
  appendFileSync(dated, readFileSync(current))
  rmSync(current)
}

/** Where every log of a bridge writes: one file, rotated by day, in the log directory. */
export class LogSink {
  readonly dir: string
  readonly file: string
  private readonly clock: Clock
  /** The day the lines last written went to bridge.log for; undefined before the first. */
  private day: string | undefined
  /** Whether message content is written: the configuration's `log.include_content`; false until one is in effect. */
  private content: () => boolean

  constructor(dir: string, clock: Clock) {
    // Made with its mode, so it is never wider while it exists; found wider, narrowed before anything is written in it.
    mkdirSync(dir, { recursive: true, mode: DIR_MODE })
    chmodSync(dir, DIR_MODE)
    this.dir = dir
    this.file = join(dir, LOG_FILE)
    this.clock = clock
    this.day = undefined
    this.content = never
  }

  /** Writes message content while `when` says so (the configuration in effect's `log.include_content`). */
  showContent(when: () => boolean): void {
    this.content = when
  }

  /** The time of a line written now: ISO 8601, UTC, on the injected clock. */
  now(): string {
    return new Date(this.clock.now()).toISOString()
  }

  /** `content` as the line carries it: as given while content is written, otherwise none. */
  shown(content: Readonly<Record<string, unknown>> | undefined): Readonly<Record<string, unknown>> {
    return content !== undefined && this.content() ? content : {}
  }

  /** Appends `line` to bridge.log, first rotating the file when it holds an earlier day's lines. */
  append(line: LogLine): void {
    const today = dayOf(line.time)
    if (today !== this.day) this.turn(today)
    appendFileSync(this.file, `${JSON.stringify(line)}\n`, { mode: FILE_MODE })
  }

  /**
   * The first line of `today` in this process: the log's files found wider are narrowed, before any is written or
   * renamed; bridge.log is rotated when its first line is of an earlier day; the dated files past keeping are deleted.
   */
  private turn(today: string): void {
    narrow(this.dir)
    const held = firstDay(this.file)
    if (held !== undefined && held < today) rotate(this.dir, held)
    prune(this.dir, today)
    this.day = today
  }
}

function never(): boolean {
  return false
}

/** A log writer bound to one plugin, or to the host (`plugin` null), writing through a sink. */
export class Log {
  private readonly sink: LogSink
  private readonly plugin: string | null

  constructor(sink: LogSink, plugin: string | null) {
    this.sink = sink
    this.plugin = plugin
  }

  /** Writes message content while `when` says so: the host passes the configuration in effect's `log.include_content`. */
  showContent(when: () => boolean): void {
    this.sink.showContent(when)
  }

  /** A log writing through the same sink, bound to `plugin`: what the plugin's factory gets (spec §5.2). */
  bound(plugin: string): Log {
    return new Log(this.sink, plugin)
  }

  write(level: Level, event: string, extra: LogExtra = {}): void {
    const detail = detailOf(extra.detail, this.sink.shown(extra.content))
    const line: LogLine = {
      time: this.sink.now(),
      level,
      plugin: this.plugin,
      session: extra.session ?? null,
      event,
      ...(extra.error === undefined ? {} : { error: errorText(extra.error) }),
      ...(detail === undefined ? {} : { detail }),
    }
    this.sink.append(line)
  }
}

/** A line's `detail`: what was given, with the content shown; none when both are empty or absent. */
function detailOf(
  detail: Readonly<Record<string, unknown>> | undefined,
  content: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | undefined {
  if (Object.keys(content).length === 0) return detail
  return { ...detail, ...content }
}

/** The host's log, writing to bridge.log in `dir` on `clock`; plugins get views of it (`Log.bound`). */
export function openLog(dir: string, clock: Clock): Log {
  return new Log(new LogSink(dir, clock), null)
}

/** An error as the log shows it: its stack when it has one, which starts with its message. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message
  return String(error)
}
