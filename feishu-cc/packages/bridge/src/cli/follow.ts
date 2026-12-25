// `feishu-cc logs` (spec §3.5): prints the last lines of bridge.log, then each line written to it after, until a signal
// stops it, as `tail -F` does. It reads the file and nothing else, so it works whether the bridge runs or not. The file
// is read through a descriptor kept open, by polling: the bridge renames bridge.log when the day turns
// (src/host/log.ts), and the follower, seeing another file at the path, reads what is left of the old one and then
// the new one from its start. A file that is not there yet is waited for.

import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'

/** How many of the lines already in the file are printed first. */
export const TAIL_LINES = 100

/** How often the file is looked at for new lines, in real milliseconds. */
export const POLL_MS = 200

const CHUNK_BYTES = 65_536

/** The file being read: its descriptor, its inode, how far it has been read, and the start of a line not ended yet. */
interface Reading {
  readonly fd: number
  readonly ino: number
  offset: number
  readonly decoder: StringDecoder
  partial: string
}

export class Follower {
  private readonly path: string
  private readonly print: (line: string) => void
  private reading: Reading | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped: boolean

  constructor(path: string, print: (line: string) => void) {
    this.path = path
    this.print = print
    this.reading = undefined
    this.timer = undefined
    this.stopped = false
  }

  /** Prints the last TAIL_LINES lines of the file, or says it is not there yet, and starts following it. */
  start(): void {
    this.reading = this.open()
    if (this.reading === undefined) this.print(`还没有日志：${this.path}，等它写出来`)
    else for (const line of this.lines(this.reading).slice(-TAIL_LINES)) this.print(line)
    this.schedule()
  }

  /** Stops following: no more polls, and the file is closed. */
  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
    if (this.reading !== undefined) closeSync(this.reading.fd)
    this.reading = undefined
  }

  /**
   * One look at the file: the new lines of the one being read are printed; when another file is at the path, what is
   * left of the old one, then the new one's lines from its start.
   */
  poll(): void {
    const old = this.reading
    if (old !== undefined) this.printAll(old)
    const now = inodeAt(this.path)
    if (now === undefined || now === old?.ino) return
    if (old !== undefined) closeSync(old.fd)
    this.reading = this.open()
    if (this.reading !== undefined) this.printAll(this.reading)
  }

  private schedule(): void {
    if (this.stopped) return
    this.timer = setTimeout(() => {
      this.poll()
      this.schedule()
    }, POLL_MS)
  }

  private printAll(reading: Reading): void {
    for (const line of this.lines(reading)) this.print(line)
  }

  /** The file at the path, opened at its start; undefined when there is none. */
  private open(): Reading | undefined {
    let fd: number
    try {
      fd = openSync(this.path, 'r')
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return undefined
      throw error
    }
    return { fd, ino: fstatSync(fd).ino, offset: 0, decoder: new StringDecoder('utf8'), partial: '' }
  }

  /** The whole lines written to the file since it was last read; a line not ended yet waits for its end. */
  private lines(reading: Reading): string[] {
    const chunk = Buffer.alloc(CHUNK_BYTES)
    let text = reading.partial
    for (;;) {
      const read = readSync(reading.fd, chunk, 0, CHUNK_BYTES, reading.offset)
      if (read === 0) break
      reading.offset += read
      text += reading.decoder.write(chunk.subarray(0, read))
    }
    const lines = text.split('\n')
    reading.partial = lines.pop() ?? ''
    return lines
  }
}

/** The inode of the file at `path`; undefined when there is none. */
function inodeAt(path: string): number | undefined {
  try {
    return statSync(path).ino
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw error
  }
}

/** The system error code (ENOENT, ECONNREFUSED…) of what node:fs or node:http threw. */
export function codeOf(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}
