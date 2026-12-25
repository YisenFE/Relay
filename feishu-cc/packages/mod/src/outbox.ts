// Reports the session's events to the bridge in order, one request at a time, each event numbered (protocol rule 3).
// turn.step text arrives in pieces of about 8 characters every 20 ms (measured), so it is gathered for TEXT_BATCH_MS
// and sent as one event. Events go only while the instance holds the session, and wait otherwise. A registration answered
// replaces every event numbered before its snapshot was read, which are dropped then; the ones after it go to the
// registered session, the only one they can be about: a session.end of the session the process leaves comes before the
// move, and so before the next registration's snapshot.

import { messageOf } from './message.ts'
import { MAX_WAITING, type SessionEvent } from './protocol.ts'
import { Serial } from './serial.ts'

export const TEXT_BATCH_MS = 300

/** An event as the instance hands it over; the outbox numbers it. */
export type Unnumbered = SessionEvent extends infer E ? (E extends SessionEvent ? Omit<E, 'seq'> : never) : never

export interface OutboxPorts {
  after(ms: number, fn: () => void): void
  /**
   * Sends events of one session, in order. Resolves once the bridge answered, whether it took them or refused them
   * (sending them again would not change its answer); rejects when no answer came, and they are kept.
   */
  send(sessionId: string, events: readonly SessionEvent[]): Promise<void>
  debug(text: string): void
}

interface Gathered {
  readonly turnId: string
  text: string
}

export class Outbox {
  private readonly ports: OutboxPorts
  private waiting: SessionEvent[] = []
  private gathered: Gathered | undefined
  private armed: boolean
  /** The session events go to while the instance is registered; undefined while they wait. */
  private openFor: string | undefined
  /** The number of the last event taken. */
  private seq: number
  private readonly flushes = new Serial()

  constructor(ports: OutboxPorts) {
    this.armed = false
    this.seq = 0
    this.ports = ports
  }

  /** The number of the last event taken; the next one is numbered above it. */
  lastSeq(): number {
    return this.seq
  }

  /** Adds a piece of a turn's text, sent with the rest gathered within TEXT_BATCH_MS of the first. */
  text(turnId: string, piece: string): void {
    if (this.gathered !== undefined && this.gathered.turnId !== turnId) this.takeText()
    if (this.gathered === undefined) this.gathered = { turnId, text: piece }
    else this.gathered.text += piece
    if (this.armed) return
    this.armed = true
    this.ports.after(TEXT_BATCH_MS, () => {
      this.timerFired()
    })
  }

  /** Adds an event after any text gathered so far, and sends. */
  push(event: Unnumbered): void {
    this.takeText()
    this.add(event)
    void this.flush()
  }

  /** Registered on `sessionId` with a snapshot read after event `seq`: the events up to it are replaced, the rest go. */
  open(sessionId: string, seq: number): void {
    this.waiting = numberedAfter(this.waiting, seq)
    this.openFor = sessionId
    void this.flush()
  }

  /** Not registered: events wait. */
  close(): void {
    this.openFor = undefined
  }

  /** The process left the session: events wait, and text gathered of its turn goes. */
  leave(): void {
    this.close()
    this.dropText()
  }

  /** Text gathered and not yet numbered goes: nobody follows the session in Feishu any more, or it is another's. */
  dropText(): void {
    this.gathered = undefined
  }

  /**
   * Sends what waits, one request at a time, one flush at a time; resolves once everything that waited when it was
   * called has been sent, or kept because the bridge did not answer.
   */
  flush(): Promise<void> {
    return this.flushes.run(() => this.drain())
  }

  private async drain(): Promise<void> {
    try {
      for (let to = this.target(); to !== undefined; to = this.target()) await this.send(to)
    } catch (error) {
      // Kept for the next flush; the command loop notices the bridge is away and registers again.
      this.ports.debug(`events kept for later: ${messageOf(error)}`)
    }
  }

  /** The session to send to, while there is something to send and the instance is registered. */
  private target(): string | undefined {
    return this.waiting.length > 0 ? this.openFor : undefined
  }

  private async send(sessionId: string): Promise<void> {
    // Everything waiting is numbered up to `through`; events added meanwhile are numbered after it, and stay.
    const through = this.seq
    await this.ports.send(sessionId, this.waiting.slice())
    this.waiting = numberedAfter(this.waiting, through)
  }

  private timerFired(): void {
    this.armed = false
    this.takeText()
    void this.flush()
  }

  private takeText(): void {
    if (this.gathered === undefined) return
    const { turnId, text } = this.gathered
    this.gathered = undefined
    this.add({ kind: 'text', turnId, text })
  }

  /** Numbers the event; past MAX_WAITING the oldest goes, so a bridge away does not grow the session's memory. */
  private add(event: Unnumbered): void {
    this.seq += 1
    this.waiting.push({ ...event, seq: this.seq })
    if (this.waiting.length > MAX_WAITING) this.waiting.shift()
  }
}

/** The events numbered after `seq`, in order. */
function numberedAfter(events: readonly SessionEvent[], seq: number): SessionEvent[] {
  const kept: SessionEvent[] = []
  for (const event of events) if (event.seq > seq) kept.push(event)
  return kept
}
