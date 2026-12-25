// The instance's link to the bridge: registering the session the process is on (hello, then register, until the
// registration answered is for the session the process is on now), and what the bridge last said this instance is
// there: the holder, a member standing by, or an older load of the process that the bridge no longer counts (protocol
// rules 1 and 16). The role comes from the bridge's answers alone; this side keeps the person's uses (uses.ts) and
// registers again when it has one the bridge did not adopt.

import { backoffDelay } from './backoff.ts'
import { type BridgeClient, BridgeError } from './client.ts'
import {
  type Activity,
  PROTOCOL_VERSION,
  type Registration,
  type RegistrationResponse,
  type Turn,
  type Unfinished,
} from './protocol.ts'
import { Serial } from './serial.ts'
import type { StatusLine } from './status.ts'
import type { Uses } from './uses.ts'

/**
 * `unregistered`: the next round registers. `fresh`: the bridge took the registration as the holder's, and no poll was
 * answered since. `holding`: the instance holds the session, and its polls are answered. `standby`: another member
 * holds it, or nobody yet; the instance polls as one standing by, until the bridge chooses it or the person uses this
 * process. `replaced`: a newer load of the mod in this process is the one the bridge counts, for good. `stopped`: the
 * mod was turned off.
 */
export type LinkState = 'unregistered' | 'fresh' | 'holding' | 'standby' | 'replaced' | 'stopped'

/** What does not change while the instance lives: the process, and how and where the mod was installed. */
export type Identity = Pick<
  Registration,
  'instanceId' | 'cwd' | 'pid' | 'launch' | 'configDir' | 'configDirEnv' | 'claudeVersion' | 'modVersion'
> & {
  /** When this load of the mod began, in ms since the epoch. */
  readonly loadedAt: number
  /** When the process started, in ms since the epoch; undefined when it could not be read. */
  readonly startedAt: number | undefined
  /** Whether this load came as the process entered its session: no prompt or command there before it (uses.ts). */
  readonly enteredNow: boolean
}

/** What a registration says about the session now, read after event `seq`. */
export interface Snapshot {
  /** The transcript of the session the process is on now: a move changes it. */
  readonly transcriptPath: string
  readonly activity: Activity
  readonly turn: Turn | undefined
  readonly seq: number
  readonly unfinished: readonly Unfinished[]
}

export interface LinkPorts {
  readonly client: BridgeClient
  readonly identity: Identity
  readonly status: StatusLine
  readonly uses: Uses
  sessionId(): string
  /** The session's state now; it reads the session id again first, and a move found then is handled as any other. */
  snapshot(): Promise<Snapshot>
  /** The bridge took this registration as the holder's, for the session the process is on now: events may go. */
  took(registration: Registration): void
  /** The instance no longer holds the session (a failed round, another member, another session): events wait. */
  released(): void
  /** Another member holds the session, or a newer load: what this one held and did not confirm is not its own. */
  lost(): void
  /** The takeover changed; false drops what was gathered for Feishu and not sent. */
  takeoverChanged(takeover: boolean): void
}

/**
 * How long a mod the bridge refuses outright (a token of another installation, another protocol version) waits before
 * it asks again. Installing rewrites the mod's files, which reloads it as a new instance at once; the slow retry covers
 * a bridge that learns the new token or protocol only after the mod was rewritten.
 */
export const PARKED_RETRY_MS = 60_000

export class Link {
  private readonly ports: LinkPorts
  private state: LinkState = 'unregistered'
  /** The takeover the bridge last gave; undefined while unknown, or while the session is another member's. */
  private shownTakeover: boolean | undefined
  /** The link of the session's topic, as the bridge last gave it. */
  private shownTopic: string | undefined
  /** Failed rounds in a row. */
  private failures: number
  /**
   * Registrations the bridge answered since it last answered a poll as the holder's or a standby's. A member asked to
   * register again more than once in a row is one the bridge cannot keep (it cannot read its process, protocol rule
   * 17): asked once is a handover that came between the registration and the poll.
   */
  private registeredUnpolled: number
  /** One registration at a time, whoever asks. */
  private readonly registrations = new Serial()

  constructor(ports: LinkPorts) {
    this.failures = 0
    this.registeredUnpolled = 0
    this.ports = ports
  }

  /** Whether a loop may run: one that registers or polls. */
  get live(): boolean {
    return this.state !== 'replaced' && this.state !== 'stopped'
  }

  /** Whether this instance holds the session: only then do commands run and events go. */
  get holds(): boolean {
    return this.state === 'fresh' || this.state === 'holding'
  }

  /** The role a poll says it believes it has. */
  get role(): 'holder' | 'standby' {
    return this.holds ? 'holder' : 'standby'
  }

  /** Whether the session is taken over, as far as this instance knows. */
  get takeover(): boolean {
    return this.shownTakeover === true
  }

  /** The link of the session's topic, when it is known to have one. */
  get topicUrl(): string | undefined {
    return this.shownTopic
  }

  /** How long a retry of a failed request waits now: the loop's backoff. */
  retryDelay(): number {
    return backoffDelay(this.failures)
  }

  /** Registers until the bridge answered for the session the process is on now. */
  connect(): Promise<void> {
    return this.registrations.run(() => this.registerUntilSettled())
  }

  /** A poll was answered `holder`, with the takeover and the topic's link: the link works. Whether either changed. */
  answered(takeover: boolean, topicUrl?: string): boolean {
    this.failures = 0
    this.registeredUnpolled = 0
    if (this.state === 'fresh') this.become('holding')
    this.ports.status.note('answered')
    return this.takeoverIs(takeover, topicUrl)
  }

  /**
   * A poll was answered `standby`: another member holds the session, or nobody yet. One that thought it held it lets
   * go of it. A use the bridge has not adopted is registered all the same: by the use's own path when the person just
   * used the process (Instance.afterUse), or else at the start of the next round (Instance.catchUp).
   */
  standingBy(): void {
    this.failures = 0
    this.registeredUnpolled = 0
    this.release()
    this.ports.lost()
    // Turned off, or replaced, meanwhile: that is final.
    if (!this.become('standby')) return
    this.ports.status.note('standby')
  }

  /**
   * A poll answered `register`: the bridge chose this member, or does not know this instance (it restarted). Right
   * after it took a registration as the holder's, or again after a registration it answered so, it is a bridge at
   * fault, or one that cannot keep this member (registeredUnpolled), and fails the round instead, so that such a bridge
   * is not asked in a tight loop.
   */
  forgotten(): void {
    if (this.state === 'fresh' || this.registeredUnpolled > 1)
      throw new BridgeError('refused', 'the bridge asked again for a registration it had just answered')
    this.release()
  }

  /**
   * A newer load of the mod in this process is the one the bridge counts: this one stops, for good. If no newer load
   * wrote its load order where Claude Code keeps it, this is the newest load the process has, shut out by an older
   * one (docs/limits.md item 6), and the status line says so.
   */
  async replaced(): Promise<void> {
    this.release()
    this.ports.lost()
    if (!this.become('replaced')) return
    if (await this.ports.uses.newestLoad()) this.ports.status.note('replaced')
  }

  /**
   * A round failed: register again, after the backoff, or after PARKED_RETRY_MS when the bridge refuses this mod
   * outright; a member standing by registers again too, since the bridge may have restarted. Anything but a
   * BridgeError counts as refused: something is wrong, and the line says so if it lasts.
   */
  failed(error: unknown): number {
    const kind = error instanceof BridgeError ? error.kind : 'refused'
    this.failures += 1
    if (this.live) this.release()
    this.ports.status.note(kind)
    return kind === 'unauthorized' || kind === 'incompatible' ? PARKED_RETRY_MS : backoffDelay(this.failures)
  }

  /**
   * The person used this process. A member standing by, or one that thought it held the session and was not adopted,
   * registers the use. An instance told it was replaced never registers again (protocol rule 16): a use only it heard
   * (a prompt hook still running in it after the reload) is kept, and the newer load reports it. Whether a registration
   * is due.
   */
  needsRegistration(): boolean {
    return !this.holds && this.become('unregistered')
  }

  /** The holder's `used` event was not adopted: the bridge has another member as the holder; register the use. */
  notAdopted(): void {
    if (this.holds) this.release()
  }

  /**
   * The process moved to another session, by the person's hand or the bridge's command: it left the old one, and
   * registers the new one (protocol rule 10).
   */
  rebound(): void {
    if (this.live) this.release()
  }

  stop(): void {
    this.state = 'stopped'
  }

  /** Registers again on the next round; a holder no longer holds, and its events wait from now on. */
  private release(): void {
    const held = this.holds
    this.become('unregistered')
    this.shownTakeover = undefined
    if (held) this.ports.released()
  }

  /** Moves to `next`, unless the link is done for good: `stopped` and `replaced` are final. Whether it moved. */
  private become(next: LinkState): boolean {
    if (!this.live) return false
    this.state = next
    return true
  }

  /** The bridge said whether the session is taken over, and where its topic is; whether that changed what was known. */
  private takeoverIs(takeover: boolean, topicUrl: string | undefined): boolean {
    const changed = takeover !== this.shownTakeover
    const moved = topicUrl !== this.shownTopic
    this.shownTakeover = takeover
    this.shownTopic = topicUrl
    this.ports.status.takeover(takeover, topicUrl)
    if (changed) this.ports.takeoverChanged(takeover)
    return changed || moved
  }

  /** Whether a registration is still due: the mod may have been turned off, or replaced, while one was being made. */
  private registering(): boolean {
    return this.state === 'unregistered'
  }

  private async registerUntilSettled(): Promise<void> {
    while (this.state === 'unregistered') await this.registerOnce()
  }

  private async registerOnce(): Promise<void> {
    const { client, identity, uses } = this.ports
    await client.hello({ protocol: PROTOCOL_VERSION, modVersion: identity.modVersion })
    const registration = await this.registration()
    // Turned off meanwhile: a registration now would undo the leave.
    if (!this.registering()) return
    const answer = await client.register(registration)
    // Turned off meanwhile: nothing it says matters any more.
    if (!this.registering()) return
    if (answer.kind === 'replaced') {
      await this.replaced()
      return
    }
    if (answer.kind === 'unverified') throw new BridgeError('unverified', 'the bridge could not read this process')
    await uses.adopted(registration.useSeq, answer.usedAt)
    // Answered for a session the process has left since: the loop registers the one it is on now.
    if (registration.sessionId !== this.ports.sessionId()) return
    await this.settle(answer, registration)
  }

  /**
   * The registration was answered for the session the process is on: the role it says, unless a use came meanwhile,
   * or the mod was turned off (both final).
   */
  private async settle(answer: Extract<RegistrationResponse, { usedAt: number }>, registration: Registration) {
    if (answer.kind === 'standby') {
      if (await this.ports.uses.pending()) return
      if (!this.become('standby')) return
      this.registeredUnpolled += 1
      this.ports.lost()
      this.ports.status.note('standby')
      return
    }
    if (!this.become('fresh')) return
    this.registeredUnpolled += 1
    this.ports.took(registration)
    this.ports.status.note('registered')
    this.takeoverIs(answer.takeover, answer.topicUrl)
  }

  private async registration(): Promise<Registration> {
    const snapshot = await this.ports.snapshot()
    const uses = await this.ports.uses.fields()
    const { turn, ...rest } = snapshot
    const { loadedAt: _loadedAt, startedAt: _startedAt, enteredNow: _enteredNow, ...identity } = this.ports.identity
    return {
      ...identity,
      sessionId: this.ports.sessionId(),
      ...uses,
      ...rest,
      ...(turn === undefined ? {} : { turn }),
    }
  }
}
