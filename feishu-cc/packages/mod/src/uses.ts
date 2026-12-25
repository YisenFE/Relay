// What the mod knows of the person's uses of its process on the session it is on (protocol rules 2 and 16): when the
// process was last used there, how many uses it saw, which of them the bridge adopted, and where this load stands among
// the process's loads. It is kept through Claude Code (host.ts Kept), so that a reload of the mod, or turning it off and
// on, goes on from it rather than counting as a use, and it is read again before each registration, since an older
// load of the process may have counted a use meanwhile (a hook still running in it after the reload). Every step runs
// in turn after the first read, whoever asks for it, so a use the person makes before that read is not lost.

import type { Host, Kept } from './host.ts'
import { messageOf } from './message.ts'
import { Serial } from './serial.ts'

/** A read of what is kept that failed, told apart from one that found nothing. */
const UNREADABLE = Symbol('unreadable')

/** What a read found, a failed read counting as nothing. */
function known(read: Kept | undefined | typeof UNREADABLE): Kept | undefined {
  return read === UNREADABLE ? undefined : read
}

/** What this load of the mod in its process is, as far as uses go. */
export interface LoadFacts {
  readonly pid: number
  /** When this load began, in ms since the epoch. */
  readonly loadedAt: number
  /** When the process started, in ms since the epoch; undefined when it could not be read. */
  readonly startedAt: number | undefined
  /**
   * Whether this load's first hook found no prompt or command yet on the session in the process (`$.session.info()`
   * has no `promptId`): the process has just entered the session (measured, Claude Code 2.1.337: a start, `--resume`,
   * the picker, a first prompt given on the command line, a background session; every load a command makes, as
   * /reload-plugins or the /plugin menu, finds that command's id).
   */
  readonly enteredNow: boolean
}

/** A use, as a `used` event names it. */
export interface Use {
  readonly usedAt: number
  readonly useSeq: number
}

/** What a registration says of the uses (protocol `registration`). */
export interface UseFields {
  readonly usedAt: number
  readonly useSeq: number
  readonly fresh: boolean
  readonly observedAt?: number
  readonly loadSeq: number
}

export class Uses {
  private readonly host: Host
  private readonly facts: LoadFacts
  private readonly steps = new Serial()
  private sessionId: string
  private usedAt: number
  private useSeq: number
  /** The latest use the bridge adopted. */
  private adoptedSeq: number
  /** The wall clock at the latest use; it says something only while the bridge has not adopted that use. */
  private observedAt: number | undefined
  private loadSeq: number
  /** Whether an earlier load of the mod ran in this process (it kept something). */
  private follows: boolean

  constructor(host: Host, facts: LoadFacts, sessionId: string) {
    this.usedAt = 0
    this.useSeq = 0
    this.adoptedSeq = 0
    this.loadSeq = 0
    this.follows = false
    this.host = host
    this.facts = facts
    this.sessionId = sessionId
    void this.steps.run(() => this.begin())
  }

  /** Whether an earlier load of the mod ran in this process: this one is a reload, or the mod turned on again. */
  followsLoad(): Promise<boolean> {
    return this.steps.run(() => Promise.resolve(this.follows))
  }

  /**
   * Whether this is the newest load of the process as far as what Claude Code keeps says: no later load order was
   * written over this load's. What cannot be read says no.
   */
  newestLoad(): Promise<boolean> {
    return this.steps.run(async () => {
      const read = await this.readAnywhere()
      return read !== UNREADABLE && read !== undefined && read.loadSeq <= this.loadSeq
    })
  }

  /** Whether a use the bridge has not adopted waits to be sent. */
  pending(): Promise<boolean> {
    return this.steps.run(() => Promise.resolve(this.useSeq > this.adoptedSeq))
  }

  /**
   * A use the bridge has not adopted, after reading what is kept again: an older load of the process may have counted
   * one that this load never heard (a prompt hook still running in it after the reload). Undefined when there is none.
   */
  unreported(): Promise<Use | undefined> {
    return this.steps.run(async () => {
      this.merge(await this.read())
      return this.useSeq > this.adoptedSeq ? { usedAt: this.usedAt, useSeq: this.useSeq } : undefined
    })
  }

  /**
   * The person used the process at `at`, counted after what is kept, read again: another load of the process may have
   * counted a use meanwhile (an old load's prompt hook, still running after a reload), and the same count for two uses
   * would make the bridge take the second for one it adopted. The use, as a `used` event names it.
   */
  used(at: number): Promise<Use> {
    return this.steps.run(async () => {
      this.merge(await this.read())
      this.count(Math.max(this.usedAt, at), at)
      await this.write()
      return { usedAt: this.usedAt, useSeq: this.useSeq }
    })
  }

  /** The process moved to `sessionId` at `at`: a use of it there, where nothing of this process is kept yet. */
  moved(sessionId: string, at: number): Promise<void> {
    return this.steps.run(async () => {
      this.sessionId = sessionId
      this.count(at, at)
      await this.write()
    })
  }

  /**
   * The bridge adopted the uses up to `useSeq`, and keeps the member's time as `usedAt`. Written only when that changes
   * what is kept: a later time, or a use kept as not adopted that now is.
   */
  adopted(useSeq: number, usedAt: number): Promise<void> {
    return this.steps.run(async () => {
      const settled = this.useSeq > this.adoptedSeq && useSeq >= this.useSeq
      this.adoptedSeq = Math.max(this.adoptedSeq, useSeq)
      if (usedAt <= this.usedAt && !settled) return
      this.usedAt = Math.max(this.usedAt, usedAt)
      await this.write()
    })
  }

  /** What the next registration says, after reading what is kept again. */
  fields(): Promise<UseFields> {
    return this.steps.run(async () => {
      this.merge(await this.read())
      const fresh = this.useSeq > this.adoptedSeq
      const observedAt = fresh ? this.observedAt : undefined
      const { usedAt, useSeq, loadSeq } = this
      return { usedAt, useSeq, fresh, ...(observedAt === undefined ? {} : { observedAt }), loadSeq }
    })
  }

  /**
   * The first read. What an earlier load kept goes on, and this load comes after it. With nothing kept, either the
   * process has just entered the session (`enteredNow`), which is a use, or the mod was loaded into a process already
   * on it (installed, turned on there, or turned on after a move made with it off), which is not: the process's start
   * then stands for when it entered the session, since nothing records a move made with the mod off. What cannot be
   * read counts as the latter: a reload must never pass for entering the session.
   */
  private async begin(): Promise<void> {
    const read = await this.readAnywhere()
    const anywhere = known(read)
    this.follows = read !== undefined
    const { loadedAt } = this.facts
    this.loadSeq = anywhere === undefined ? loadedAt : Math.max(loadedAt, anywhere.loadSeq + 1)
    if (anywhere?.sessionId === this.sessionId) this.merge(anywhere)
    else if (read !== UNREADABLE && this.facts.enteredNow) {
      const now = this.host.now()
      this.count(now, now)
    } else this.usedAt = this.facts.startedAt ?? 0
    await this.write()
  }

  /**
   * What another load of the process kept on this session is this process's too: its later time, and its uses. A use
   * kept with the clock it was seen at was not adopted yet; one kept without it was (written once the bridge adopted
   * it).
   */
  private merge(kept: Kept | undefined): void {
    if (kept === undefined) return
    this.usedAt = Math.max(this.usedAt, kept.usedAt)
    if (kept.useSeq < this.useSeq) return
    this.useSeq = kept.useSeq
    this.observedAt = kept.observedAt
    if (kept.observedAt === undefined) this.adoptedSeq = kept.useSeq
  }

  private count(usedAt: number, observedAt: number): void {
    this.usedAt = usedAt
    this.useSeq += 1
    this.observedAt = observedAt
  }

  /** What is kept for this process on its session now; anything else, or nothing readable, is nothing. */
  private async read(): Promise<Kept | undefined> {
    const kept = known(await this.readAnywhere())
    return kept?.sessionId === this.sessionId ? kept : undefined
  }

  /**
   * What is kept for this process, whatever session it names: an older load may have written it for a session this
   * load has not heard of yet (a /clear just before this load hooked session.load), and its load order still holds.
   */
  private async readAnywhere(): Promise<Kept | undefined | typeof UNREADABLE> {
    try {
      const kept = await this.host.kept()
      return kept?.pid === this.facts.pid ? kept : undefined
    } catch (error) {
      this.host.debug(`what the mod keeps could not be read: ${messageOf(error)}`)
      return UNREADABLE
    }
  }

  /**
   * Writes what this load knows, after taking in what another load of the process wrote since (two loads may write at
   * once, around a reload): a use, and a later load order, are never written over.
   */
  private async write(): Promise<void> {
    const kept = known(await this.readAnywhere())
    if (kept?.sessionId === this.sessionId) this.merge(kept)
    const { sessionId, usedAt, useSeq, observedAt } = this
    const loadSeq = kept === undefined ? this.loadSeq : Math.max(this.loadSeq, kept.loadSeq)
    const seen = useSeq > this.adoptedSeq && observedAt !== undefined ? { observedAt } : {}
    try {
      await this.host.keep({ sessionId, pid: this.facts.pid, usedAt, useSeq, loadSeq, ...seen })
    } catch (error) {
      this.host.debug(`what the mod keeps could not be written: ${messageOf(error)}`)
    }
  }
}
