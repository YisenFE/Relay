// What survives a restart: which stops are done with, and when 叫号机 was used. IDs and times only, no text and no names.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Went } from './ghostty.ts'

export type Act = 'start' | 'shown' | 'later' | 'done' | Went

export class Store {
  readonly done: Map<string, string>
  readonly #dir: string

  constructor(dir = join(homedir(), '.local/state/next-in-line')) {
    this.#dir = dir
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.done = new Map(this.#read())
  }

  finish(sessionId: string, stopId: string): void {
    this.done.delete(sessionId)
    this.done.set(sessionId, stopId)
    writeFileSync(join(this.#dir, 'done.json'), JSON.stringify([...this.done].slice(-500)), { mode: 0o600 })
  }

  log(act: Act, extra: { session?: string; waitedMs?: number; waiting?: number } = {}): void {
    appendFileSync(join(this.#dir, 'events.jsonl'), `${JSON.stringify({ at: Date.now(), act, ...extra })}\n`, { mode: 0o600 })
  }

  #read(): [string, string][] {
    try {
      return JSON.parse(readFileSync(join(this.#dir, 'done.json'), 'utf8'))
    } catch {
      return []
    }
  }
}
