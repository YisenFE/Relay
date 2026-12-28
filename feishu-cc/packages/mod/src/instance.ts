// One mod instance: this load of the mod in this process. It hears what Claude Code tells the hooks module, and runs
// the command loop: a long poll per round, as the holder or as a member standing by, rounds chained on the host's
// clock so that no hook ever waits on the bridge. The parts: the link to the bridge (link.ts), the person's uses
// (uses.ts), the commands (commands.ts), the events (outbox.ts) and the status line (status.ts StatusLine). What it
// needs from Claude Code comes through Host (host.ts), which src/hooks.ts builds from `$`.

import { BridgeClient, BridgeError } from './client.ts'
import { Commands } from './commands.ts'
import type { Host } from './host.ts'
import { type Identity, Link, type Snapshot } from './link.ts'
import { messageOf } from './message.ts'
import { Outbox, type Unnumbered } from './outbox.ts'
import {
  type Activity,
  type Asked,
  type Figures,
  figures,
  type PollResponse,
  type Registration,
  type SessionEvent,
  type Turn,
} from './protocol.ts'
import { Question } from './questions.ts'
import { Serial } from './serial.ts'
import { type LoadResult, SessionTracker } from './session.ts'
import { failureText, StatusLine } from './status.ts'
import { type Use, Uses } from './uses.ts'

/**
 * A poll answered sooner than this with nothing new is followed by the next one only once this much has passed since it
 * went: a bridge that answers at once with nothing, say one that keeps listing a command it voided, costs a request a
 * second instead of a tight loop. A bridge that keeps protocol rule 4 never answers so.
 */
/**
 * When a new load looks for a use only the old load heard: a prompt hook that was running in the old load at the reload
 * ends after the new load began (measured once at about 800 ms), keeping its use before it returns. Every round looks as
 * well, so a hook slower than this is found within POLL_HOLD_MS.
 */
export const LATE_HOOK_MS = 2000

export const MIN_EMPTY_ROUND_MS = 1000

/** Where a prompt came from, as `prompt.submit` says: `composer` is the person's own Enter at the terminal. */
export interface PromptOrigin {
  readonly kind: string
}

export class Instance {
  private readonly host: Host
  private readonly client: BridgeClient
  private readonly identity: Identity
  private readonly session: SessionTracker
  private readonly status: StatusLine
  private readonly outbox: Outbox
  private readonly uses: Uses
  private readonly link: Link
  private readonly commands: Commands
  private turn: Turn | undefined
  /** The figures last sent under the registration that holds, as text; undefined before the first. */
  private told: string | undefined
  /** One reading of the figures at a time, so that an earlier one never goes out after a later one. */
  private readonly measuring = new Serial()
  /**
   * Which loop is the live one. A new session id, or taking the session back, starts a loop of its own at once, rather
   * than when the old loop's request comes back (up to POLL_HOLD_MS later); the old loop then ends, its answer unread.
   */
  private loop: number

  constructor(host: Host, client: BridgeClient, identity: Identity, sessionId: string) {
    this.loop = 0
    this.host = host
    this.client = client
    this.identity = identity
    this.session = new SessionTracker(sessionId)
    this.status = new StatusLine((text, takenOver, topicUrl) => {
      host.status(text, takenOver, topicUrl)
    })
    this.outbox = new Outbox({
      after: (ms, fn) => {
        host.after(ms, fn)
      },
      send: (session, events) => this.sendEvents(session, events),
      debug: (text) => {
        host.debug(text)
      },
    })
    this.uses = new Uses(host, identity, sessionId)
    this.link = new Link({
      client,
      identity,
      status: this.status,
      uses: this.uses,
      sessionId: () => this.sessionId,
      snapshot: () => this.snapshot(),
      took: (registration) => {
        this.took(registration)
      },
      released: () => {
        this.outbox.close()
      },
      lost: () => {
        this.commands.dropHeld()
      },
      takeoverChanged: (takeover) => {
        this.takeoverChanged(takeover)
      },
    })
    this.commands = new Commands({
      host,
      client,
      instanceId: identity.instanceId,
      sessionId: () => this.sessionId,
      turnId: () => this.turn?.turnId,
      accepting: () => this.link.holds,
      retryDelay: () => this.link.retryDelay(),
    })
  }

  get sessionId(): string {
    return this.session.current
  }

  /** Starts the loop. The caller's hook returns at once: the first round runs on the host's clock. */
  start(): void {
    this.schedule(this.loop, 0)
    void this.watchOldLoad()
  }

  // --- what Claude Code tells the instance ---------------------------------------------------------------------------

  activityChanged(activity: Activity): void {
    this.report({ kind: 'activity', activity })
    this.commands.activityChanged(activity)
  }

  /**
   * `prompt.submit` entered a prompt. One the person typed in this terminal is a use of this process: the bridge learns
   * of it, and a session another process holds is taken back (protocol rule 2). Nothing else is, the bridge's own
   * submits included, so two processes left open never take a session from each other on their own.
   */
  promptSubmitted(origin: PromptOrigin): Promise<void> {
    this.commands.turnBegins()
    if (origin.kind !== 'composer') return Promise.resolve()
    const use = this.uses.used(this.host.now())
    this.afterUse(use).catch((error: unknown) => {
      this.host.debug(`taking the session back: ${messageOf(error)}`)
    })
    return use.then(() => undefined)
  }

  /** `turn.start`: only the main loop's turns are the session's (a subagent's carry `agentId`). */
  turnStarted(turnId: string, agentId: string | undefined, promptId: string | undefined): void {
    if (agentId !== undefined) return
    this.commands.turnBegins()
    this.turn = promptId === undefined ? { turnId } : { turnId, promptId }
    this.report({ kind: 'turn.start', ...this.turn })
  }

  /**
   * A piece of a main-loop turn's answer text. Sent only while the session is taken over: the bridge reads the
   * transcript for the record, so a session nobody follows in Feishu needs no preview. What Claude Code says about the
   * session's data rules plays no part (see the README): the person decides what to take over.
   */
  textArrived(turnId: string, agentId: string | undefined, text: string): void {
    if (agentId !== undefined || text === '') return
    if (this.link.takeover) this.outbox.text(turnId, text)
  }

  turnCompleted(turnId: string, agentId: string | undefined, reason: string): void {
    if (agentId !== undefined) return
    if (this.turn?.turnId === turnId) this.turn = undefined
    this.report({ kind: 'turn.complete', turnId, reason })
    this.commands.turnEnded()
    this.measure()
  }

  /** What Claude Code counts of the session may have moved: read beside the hook that says so, which never waits. */
  measure(): void {
    void this.measuring.run(() => this.reportFigures())
  }

  /**
   * Resolves once the report is sent or kept: the hooks module waits for it within session.end's short bound, since on
   * an exit the process may be gone before a report sent later (measured: without the wait none arrived). `unload` is
   * the mod being turned off for this session: its loop stops, but the report still goes.
   */
  sessionEnded(reason: string, sessionId: string): Promise<void> {
    // Sent first: once the mod is turned off, what comes later in the hook may never go (measured; protocol rule 11).
    const left = reason === 'unload' ? this.leave(sessionId) : Promise.resolve()
    this.outbox.push({ kind: 'session.end', reason })
    const sent = this.outbox.flush()
    if (reason === 'unload') this.link.stop()
    return Promise.all([left, sent]).then(() => undefined)
  }

  /** `session.load` resolved. A new id registers at once, rather than when the loop's request returns. */
  sessionBound(result: LoadResult): void {
    const moved = this.session.bound(result)
    if (moved === undefined) return
    this.turn = undefined
    void this.uses.moved(moved, this.host.now())
    this.link.rebound()
    this.outbox.leave()
    this.commands.dropHeld()
    this.commands.sessionMoved()
    this.newLoop()
  }

  /** A question the session puts to the person now, asked of the bridge under its tool call's id (protocol rule 19). */
  ask(questionId: string, asked: Asked): Question {
    return new Question({ host: this.host, client: this.client }, this.sessionId, questionId, asked)
  }

  /**
   * `/feishu <args>`: the bridge answers with one line. Typed by the person, it is a use of this process: a session
   * another process holds is taken back first.
   */
  async terminalCommand(args: string, byHand: boolean): Promise<string> {
    try {
      if (byHand) await this.afterUse(this.uses.used(this.host.now()))
      const request = { sessionId: this.sessionId, instanceId: this.identity.instanceId, args }
      return await this.client.terminalCommand(request)
    } catch (error) {
      return error instanceof BridgeError ? failureText(error.kind, error.message) : messageOf(error)
    }
  }

  // --- the loop ------------------------------------------------------------------------------------------------------

  /**
   * The person used this process: once the use is counted and kept, a holder tells the bridge with a `used` event, and
   * resolves once the bridge said it adopted it; a holder whose use was not adopted (another member took the session
   * meanwhile), and a member standing by, register the use, and resolve once that is answered (protocol rule 2).
   */
  private async afterUse(counted: Promise<Use>): Promise<void> {
    const use = await counted
    if (this.link.holds) {
      this.report({ kind: 'used', ...use })
      await this.outbox.flush()
      if (!(await this.uses.pending())) return
      this.link.notAdopted()
    }
    if (!this.link.needsRegistration()) return
    this.newLoop()
    await this.link.connect()
  }

  /** Ends the loop that runs, if one does, and starts another at once. */
  private newLoop(): void {
    this.loop += 1
    this.schedule(this.loop, 0)
  }

  private schedule(loop: number, ms: number): void {
    this.host.after(ms, () => void this.round(loop))
  }

  /** Whether `loop` is the live loop: a new loop ends the old one, and an ended link ends them all. */
  private live(loop: number): boolean {
    return loop === this.loop && this.link.live
  }

  private async round(loop: number): Promise<void> {
    if (!this.live(loop)) return
    try {
      const next = await this.cycle(loop)
      if (next !== undefined) this.schedule(loop, next)
    } catch (error) {
      if (!this.live(loop)) return
      this.host.debug(`round failed: ${messageOf(error)}`)
      this.schedule(loop, this.link.failed(error))
    }
  }

  /**
   * Registered and one poll taken: how long until the next round, or undefined when this loop ended meanwhile (each
   * await may have seen a new session id, the session taken back, or the end of the link). Results are reported beside
   * the loop, never in it: a report the bridge is slow to answer holds up no poll, and so no abort.
   */
  private async cycle(loop: number): Promise<number | undefined> {
    await this.catchUp()
    await this.link.connect()
    if (!this.live(loop)) return undefined
    const sentAt = this.host.now()
    const taken = await this.poll(loop)
    if (taken === undefined) return undefined
    return taken === 'new' ? 0 : this.paced(sentAt)
  }

  /**
   * A use an older load of the process counted and nobody reported: the holder reports it as its own, a member standing
   * by registers it (protocol rules 2 and 16). Whether a registration is due.
   */
  private async catchUp(): Promise<boolean> {
    const use = await this.uses.unreported()
    if (use === undefined) return false
    if (!this.link.holds) return this.link.needsRegistration()
    this.report({ kind: 'used', ...use })
    return false
  }

  /**
   * A load that came after another in this process looks again LATE_HOOK_MS after it began: a prompt hook still running
   * in the old load (measured: one ends after the new load began, and only what it awaits gets done) has kept its use
   * by then, and it is reported at once.
   */
  private async watchOldLoad(): Promise<void> {
    if (!(await this.uses.followsLoad())) return
    this.host.after(LATE_HOOK_MS, () => {
      void this.lateUse()
    })
  }

  private async lateUse(): Promise<void> {
    if (await this.catchUp()) this.newLoop()
  }

  /**
   * One poll, as the holder or as a member standing by (protocol rule 4): whether its answer brought anything new, or
   * undefined when the loop ended while it was out. Only the holder has commands held; both list what they run.
   */
  private async poll(loop: number): Promise<'new' | 'nothing' | undefined> {
    this.commands.pump()
    const role = this.link.role
    const poll = this.commands.polling()
    const answer = await this.client.poll(this.sessionId, {
      instanceId: this.identity.instanceId,
      role,
      takeover: this.link.takeover,
      ...(this.link.topicUrl === undefined ? {} : { topicUrl: this.link.topicUrl }),
      held: role === 'holder' ? this.commands.held() : [],
      running: this.commands.running(),
    })
    return this.live(loop) ? this.take(answer, role, poll) : undefined
  }

  /** Takes the answer to poll `poll`, sent as `role`: whether it brought anything new. */
  private async take(answer: PollResponse, role: 'holder' | 'standby', poll: number): Promise<'new' | 'nothing'> {
    switch (answer.kind) {
      case 'replaced':
        await this.link.replaced()
        return 'new'
      case 'register':
        this.link.forgotten()
        return 'new'
      case 'standby':
        this.link.standingBy()
        return role === 'standby' && this.link.live ? 'nothing' : 'new'
      case 'holder':
        return this.held(answer, poll)
    }
  }

  /**
   * A poll answered `holder`. One sent by a member standing by cannot be (the bridge makes a holder only of a
   * registration it takes, protocol rule 1): the instance registers, as for `register`.
   */
  private held(
    { takeover, topicUrl, commands }: Extract<PollResponse, { kind: 'holder' }>,
    poll: number,
  ): 'new' | 'nothing' {
    if (!this.link.holds) {
      this.link.forgotten()
      return 'new'
    }
    const changed = this.link.answered(takeover, topicUrl)
    const added = this.commands.offer(this.sessionId, commands, poll)
    this.commands.pump()
    return changed || added ? 'new' : 'nothing'
  }

  /**
   * How long the next request waits after an answer that brought nothing new (MIN_EMPTY_ROUND_MS), never longer: the
   * clock set back while the request was out would otherwise make the wait as long as the jump.
   */
  private paced(sentAt: number): number {
    return Math.min(MIN_EMPTY_ROUND_MS, Math.max(0, MIN_EMPTY_ROUND_MS - (this.host.now() - sentAt)))
  }

  // --- registration and events ---------------------------------------------------------------------------------------

  /**
   * Read after the last event numbered so far: an event after it is newer than what the registration says. The session
   * id is read again first: a move Claude Code made before this load hooked session.load (a /clear in the few ms
   * between) is found here, and handled as a move to another session. Only an id the process was never on counts: what
   * Claude Code answers while a session.load hook runs was not measured, and an answer of the id being left must not
   * move the instance back.
   */
  private async snapshot(): Promise<Snapshot> {
    const id = await this.host.sessionId()
    if (id !== undefined && !this.session.knows(id)) this.sessionBound({ id })
    const seq = this.outbox.lastSeq()
    const [activity, transcriptPath] = await Promise.all([this.host.activity(), this.host.transcriptPath()])
    return { transcriptPath, activity, turn: this.turn, seq, unfinished: this.commands.unfinished() }
  }

  /** Nobody follows the session in Feishu any more: the text gathered for it goes. */
  private takeoverChanged(takeover: boolean): void {
    if (!takeover) this.outbox.dropText()
  }

  /**
   * A registration taken as the holder's. What the instance held came from before it, maybe from an earlier holding:
   * the bridge may have queued a message again ahead of those since, so they wait for its next listing, in its order.
   */
  private took(registration: Registration): void {
    this.commands.dropHeld()
    this.commands.registered(registration.unfinished)
    this.outbox.open(registration.sessionId, registration.seq)
    this.told = undefined
    this.measure()
  }

  /** Sends the figures, when they are not what was sent last; none of a session the process left meanwhile. */
  private async reportFigures(): Promise<void> {
    const { sessionId } = this
    const measured = await this.host.measured()
    if (measured === undefined || sessionId !== this.sessionId || !this.link.holds) return
    const told = JSON.stringify(measured)
    if (told === this.told) return
    const checked = this.checked({ ...measured, version: this.identity.claudeVersion, at: this.host.now() })
    if (checked === undefined) return
    this.told = told
    this.report({ kind: 'figures', figures: checked })
  }

  /**
   * The figures as the bridge will read them; undefined when it would not. Claude Code's own values go into them as they
   * are, and one the bridge cannot read has it refuse the whole request, the events beside it included (rule 3).
   */
  private checked(value: Figures): Figures | undefined {
    try {
      return figures(value, '')
    } catch (error) {
      this.host.debug(`figures left out: ${messageOf(error)}`)
      return undefined
    }
  }

  /**
   * A bridge that answered and refused keeps refusing: those events are dropped, not retried ahead of later ones. The
   * answer says whether a `used` event among them was adopted (protocol rule 3).
   */
  private async sendEvents(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    try {
      const answer = await this.client.events(sessionId, { instanceId: this.identity.instanceId, events })
      if (answer.used !== undefined) await this.uses.adopted(answer.used.useSeq, answer.used.usedAt)
    } catch (error) {
      if (!(error instanceof BridgeError) || error.kind === 'unreachable') throw error
      this.host.debug(`events dropped: ${error.message}`)
    }
  }

  private report(event: Unnumbered): void {
    this.outbox.push(event)
  }

  /** Tells the bridge the mod is turned off here; it no longer counts this process for the session (protocol rule 11). */
  private async leave(sessionId: string): Promise<void> {
    try {
      await this.client.leave(sessionId, { instanceId: this.identity.instanceId })
    } catch (error) {
      this.host.debug(`the leave of ${sessionId} got no answer: ${messageOf(error)}`)
    }
  }
}
