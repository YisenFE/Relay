// Asks a small model what a session wants of the person (spec §12.5). Under `asked:<session>` the plugin's store holds
// that it was asked, for which stop, and what it said: once for a stop, whatever the session's terminal does meanwhile
// and however often the bridge starts. That it is asked is written down before.

import type { PluginLog, SessionsService, Store } from '../../host/contract.ts'
import { latestAnswer } from '../takeover/cards.ts'
import { askedAbout, lineOf, SYSTEM } from './brief.ts'
import type { Asked, Waiting } from './stops.ts'

export const ASKED = 'asked:'

export interface AskerParts {
  readonly sessions: Pick<SessionsService, 'history' | 'ask'>
  /** Aborted once the generation is disposed: its store and services answer no more. */
  readonly signal: AbortSignal
  readonly store: Store
  readonly log: PluginLog
  /** Whether Feishu may be told of the session. */
  readonly isAdmitted: (sessionId: string) => boolean
  /** What it said is there to be shown. */
  readonly done: () => void
}

export class Asker {
  private readonly parts: AskerParts
  /** The session it is asked about now, one at a time: each is a process that takes some ten seconds. */
  private current: string | undefined

  constructor(parts: AskerParts) {
    this.parts = parts
  }

  /** What it was asked of the stop of `sessionId` that began at `since`. */
  of(sessionId: string, since: number): Asked | undefined {
    const asked = this.parts.store.get(`${ASKED}${sessionId}`) as Asked | undefined
    return asked?.since === since ? asked : undefined
  }

  /** The session went on: what was said of its stop holds no more. */
  forget(sessionId: string): void {
    this.parts.store.delete(`${ASKED}${sessionId}`)
  }

  /** Has the model say in a line what the session wants; nobody waits for it. */
  ask({ session: { sessionId }, stop: { since } }: Waiting): void {
    if (this.current !== undefined) return
    this.current = sessionId
    this.keep(sessionId, { since, line: null })
    void this.lineFor(sessionId).then((line) => {
      this.current = undefined
      if (this.isOver()) return
      if (this.of(sessionId, since) !== undefined) this.keep(sessionId, { since, line })
      this.parts.done()
    })
  }

  /** What the model says the session wants; null when it says nothing, or that failed. */
  private async lineFor(sessionId: string): Promise<string | null> {
    try {
      return lineOf(await this.said(sessionId))
    } catch (error) {
      if (!this.isOver()) this.parts.log.write('warn', 'next-in-line.not-asked', { session: sessionId, error })
      return null
    }
  }

  private async said(sessionId: string): Promise<string | undefined> {
    const { sessions } = this.parts
    const answer = latestAnswer(await sessions.history(sessionId, null))
    // Its directory may have been taken out of Feishu meanwhile.
    if (this.isOver() || answer === undefined || !this.parts.isAdmitted(sessionId)) return undefined
    return sessions.ask(sessionId, SYSTEM, askedAbout(answer))
  }

  private keep(sessionId: string, asked: Asked): void {
    this.parts.store.set(`${ASKED}${sessionId}`, { ...asked })
  }

  private isOver(): boolean {
    return this.parts.signal.aborted
  }
}
