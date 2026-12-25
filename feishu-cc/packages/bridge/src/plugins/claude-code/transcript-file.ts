// The real shell of the `claude-code` plugin's port that follows a transcript (spec §7.4 item 1): the file read-only,
// never locked, from its start. A watch on the file, and every 2 s a read in case the watch told nothing, as the
// configuration file is polled (spec §16.1; M4 ticket 46 saw a watch miss events under load): both read what the file
// gained since the last read. Only the bytes up to the last newline are taken, so a half line waits for the next read
// (a character cut between reads included, the bytes being split before they are decoded); a file that shrank is read
// anew from its start, after a `reset` (never seen, guarded against). A file that is not there yet reads as empty and
// is watched once it is; one that cannot be read otherwise, or is gone once some of it was read, tells nothing until it
// can be read again, and is then read on from where it was: it is never taken for emptied. Claude Code appends whole
// lines and never rewrites one (docs/research/m6-transcript.md §2), so the watch is on the file itself, whose inode an
// append keeps. A listener that throws is logged
// (`transcript.listener-failed`) and following goes on: the lines it was told are not told again.

import { closeSync, openSync, readSync, statSync, watch } from 'node:fs'
import type { Clock, PluginLog } from '../../host/contract.ts'
import type { Following, FollowTranscript, TranscriptListener } from './plugin.ts'

/** How often the file is read whether the watch told anything or not (spec §7.4 item 1, as §16.1's poll). */
export const FOLLOW_POLL_MS = 2000

/** A watch on a file, as `fs.watch` gives one: closed when the following stops, or when it fails. */
export interface Watcher {
  close(): void
  on(event: 'error', listener: (error: Error) => void): unknown
}

/** Attaches a watch to the file at `path` that calls `changed` on any event; throws when the file is not there. */
export type Watch = (path: string, changed: () => void) => Watcher

/** The real watch: `fs.watch` on the file. */
export function watchFile(path: string, changed: () => void): Watcher {
  return watch(path, () => {
    changed()
  })
}

/** The port on `clock`, logging to `log`, the file watched with `watchWith`. */
export function transcriptFollower(clock: Clock, log: PluginLog, watchWith: Watch = watchFile): FollowTranscript {
  return (path, listener) => new TranscriptFile(path, listener, { clock, log, watchWith }).start()
}

/** What a followed transcript works with besides its path and listener. */
export interface FileParts {
  readonly clock: Clock
  readonly log: PluginLog
  readonly watchWith: Watch
}

/** The size of the file at `path`; `missing` when there is none, undefined when it cannot be read. */
function sizeOf(path: string): number | 'missing' | undefined {
  try {
    return statSync(path).size
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : undefined
  }
}

/**
 * The bytes of the file at `path` from `offset` up to `end`, or fewer when one read gives fewer (the rest is read the
 * next time); undefined when it cannot be read.
 */
function bytesOf(path: string, offset: number, end: number): Buffer | undefined {
  const bytes = Buffer.alloc(end - offset)
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, offset))
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * One transcript followed. Each read tells the listener once, with the whole lines it found, none when it found none;
 * the first, made before `start` returns, holds what the file had then; one that finds the file shrunk tells `reset`
 * first, and then the lines the file has from its start; one that cannot read the file tells nothing.
 */
export class TranscriptFile implements Following {
  private readonly path: string
  private readonly listener: TranscriptListener
  private readonly parts: FileParts
  /** How many bytes of the file have been read, the half line kept included. */
  private offset: number
  /** The bytes after the last newline read: a line not yet whole. */
  private rest: Buffer
  private watcher: Watcher | undefined
  private cancelPoll: (() => void) | undefined
  private stopped: boolean

  constructor(path: string, listener: TranscriptListener, parts: FileParts) {
    this.path = path
    this.listener = listener
    this.parts = parts
    this.offset = 0
    this.rest = Buffer.alloc(0)
    this.watcher = undefined
    this.cancelPoll = undefined
    this.stopped = false
  }

  /** Reads what the file has now, and goes on following it. */
  start(): this {
    this.read()
    this.schedulePoll()
    return this
  }

  stop(): void {
    this.stopped = true
    this.detach()
    this.cancelPoll?.()
    this.cancelPoll = undefined
  }

  private schedulePoll(): void {
    this.cancelPoll = this.parts.clock.setTimeout(() => {
      this.schedulePoll()
      this.read()
    }, FOLLOW_POLL_MS)
  }

  /** Watches the file, unless it is watched already or not there; the poll tries again until it is. */
  private attach(): void {
    if (this.watcher !== undefined) return
    try {
      const watcher = this.parts.watchWith(this.path, () => {
        this.read()
      })
      watcher.on('error', () => {
        this.detach()
      })
      this.watcher = watcher
    } catch {
      this.watcher = undefined
    }
  }

  private detach(): void {
    this.watcher?.close()
    this.watcher = undefined
  }

  /** Reads what the file gained, and tells the listener its whole lines. */
  private read(): void {
    if (this.stopped) return
    this.attach()
    const found = sizeOf(this.path)
    // A file gone may come back as another one, which the watch would not see.
    if (typeof found !== 'number') this.detach()
    const size = found === 'missing' && this.offset === 0 ? 0 : found
    if (typeof size !== 'number') return
    if (size < this.offset) this.shrank()
    const gained = size === 0 ? Buffer.alloc(0) : bytesOf(this.path, this.offset, size)
    if (gained === undefined) return
    this.offset += gained.length
    const bytes = Buffer.concat([this.rest, gained])
    const end = bytes.lastIndexOf(0x0a) + 1
    this.rest = Buffer.from(bytes.subarray(end))
    const lines = bytes.subarray(0, end).toString('utf8').split('\n')
    this.tell(() => {
      this.listener.lines(lines.filter((line) => line !== ''))
    })
  }

  /** Tells the listener; one that throws is logged, and following goes on. */
  private tell(told: () => void): void {
    try {
      told()
    } catch (error) {
      this.parts.log.write('error', 'transcript.listener-failed', { error, detail: { path: this.path } })
    }
  }

  /** The file shrank: it is read anew from its start, and watched anew, whatever file is there now. */
  private shrank(): void {
    this.offset = 0
    this.rest = Buffer.alloc(0)
    this.detach()
    this.attach()
    this.tell(() => {
      this.listener.reset?.()
    })
  }
}

/** How much of the end of a transcript is read for its title. */
const TAIL = 65_536

/** The whole lines at the end of the file at `path`; none when it cannot be read. */
export function lastLines(path: string): readonly string[] {
  const size = sizeOf(path)
  if (typeof size !== 'number') return []
  const from = Math.max(0, size - TAIL)
  const lines = (bytesOf(path, from, size)?.toString('utf8') ?? '').split('\n')
  // The first is the end of a line, unless it is the first of the file.
  return from === 0 ? lines : lines.slice(1)
}
