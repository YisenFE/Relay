// The reference bridge: the endpoints of src/protocol.ts, keeping every rule of its opening comment, and reading every
// request with the protocol's own readers. It is the contract the real bridge is checked against (the bridge's
// packages/bridge/test/claude-code-contract.test.ts runs one set of cases against both, through the protocol and what a
// person in Feishu does), and the bridge the mod's tests and the end-to-end run talk to: unit tests call
// it in-process through `transport`, with their own clock; the end-to-end run serves it over a Unix socket. Who holds
// each session, and the policy behind it, is the bridge's own members' logic (packages/bridge/src/plugins/claude-code/
// members.ts), imported by the bridge's package name; the commands, events and the requests' answers are here.
//
// Besides answering, it judges the mod: a request the protocol says an instance never sends, given what the bridge had
// answered that instance by then, is recorded in `violations`. A test that drives the mod against it asserts there are
// none. What a faulty bridge would do instead (refuse polls, never answer a done, keep listing a command) is asked for
// through `faults`, kept apart from the rules.

import { once } from 'node:events'
import { rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { HttpAnswer, HttpRequest, Transport } from '../src/client.ts'
import {
  askRequest,
  AUTHORIZATION,
  bearer,
  CALL_TIMEOUT_MS,
  type Command,
  type CommandResult,
  type DoneRequest,
  doneRequest,
  type EventsRequest,
  eventsRequest,
  HELLO_PATH,
  helloRequest,
  leaveRequest,
  LIVENESS_CHECK_MS,
  parse,
  POLL_HOLD_MS,
  type PollRequest,
  pollRequest,
  PROTOCOL_VERSION,
  refusedFromFeishu,
  type Registration,
  registration,
  type SessionEvent,
  SESSIONS_PATH,
  settledRequest,
  type SessionRoute,
  sessionRoute,
  startRequest,
  TERMINAL_COMMAND_PATH,
  terminalCommandRequest,
} from '../src/protocol.ts'
import { processStart, type ProcessStart, UNREADABLE } from '@feishu-cc/bridge/claude-code/process-start'
import { recordedOn, recordedSession } from '@feishu-cc/bridge/claude-code/records'
import { Members, type MembersPorts } from '@feishu-cc/bridge/claude-code/members'

/**
 * What this bridge's ports give for a read that failed (rule 17), the very value it compares them with. A test that fakes
 * the ports takes it from here: the bridge's own tests, importing it by the bridge's package name, would in the
 * bridge's mutator worker get another copy of the module, whose symbol this bridge would not know
 * (packages/bridge/test/claude-code-contract.test.ts).
 */
export { UNREADABLE }

/** What the bridge knows outside its store (protocol rule 18). */
/** How sure the bridge is that an instance knows it stands by (`ReferenceBridge.told`). */
interface Told {
  state: 'told' | 'learned' | 'certain'
}

interface Memory {
  /** The highest event number taken from each instance. */
  readonly lastSeq: Map<string, number>
}

function newMemory(): Memory {
  return { lastSeq: new Map() }
}

/**
 * One attempt at a command: the message from Feishu (`key`) and its attempt number name it, as `key` for the first and
 * `key~n` after. Where it stands: sent and not confirmed, confirmed by `by`, unknown (its confirmer is gone: its process
 * ended, or a newer load replaced it), done, replaced by a new attempt (rules 5, 6, 7, 9), rejected (never sent, the
 * person told, rules 1 and 6) or withdrawn by the bridge before anyone confirmed it (rule 8); the last four are final
 * for this id. `order`: where the message stands in its session's queue, which a new attempt keeps.
 */
interface Kept {
  readonly command: Command
  readonly key: string
  readonly attempt: number
  readonly order: number
  sessionId: string
  state: 'sent' | 'confirmed' | 'unknown' | 'done' | 'replaced' | 'rejected' | 'withdrawn'
  by?: string
}

export interface Record {
  readonly at: number
  readonly what: string
  readonly sessionId?: string
  readonly body?: unknown
}

/** Calls `fn` after `ms`; the answer cancels it. */
export type After = (ms: number, fn: () => void) => () => void

/** A held poll: whether it has something to answer now, and how it ends (cut: unanswered). */
interface Waiter {
  readonly ready: () => boolean
  readonly finish: (cut: boolean) => void
}

/** No answer: the request was cut (the bridge closed), or the test holds it. */
const NO_ANSWER = Symbol('no answer')

function realAfter(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms)
  return () => {
    clearTimeout(timer)
  }
}

/** What a faulty bridge does; none of it is a rule. */
export interface Faults {
  /** Answers polls with 500. */
  refusePolls: boolean
  /** Takes the done of these commands but never answers it, as a bridge that went away before it could. */
  readonly stallDone: Set<string>
  /** Lists these commands in polls even once unknown, as a bridge that slipped would, until a start of one is voided. */
  readonly listUnknown: Set<string>
  /** Queues the slash commands rule 9 refuses, to see what the mod does with one. */
  sendRefused: boolean
}

export interface BridgeOptions {
  readonly after?: After
  /** The bridge's clock, in ms since the epoch. */
  readonly now?: () => number
  /** The start of the process with a pid (protocol rule 17); the end-to-end run asks the system, tests decide. */
  readonly startOf?: (pid: number) => ProcessStart
  /** The session Claude Code's record of a process names (protocol rule 1); the end-to-end run reads the file. */
  readonly sessionOf?: (configDir: string, pid: number) => string | typeof UNREADABLE
  /** Whether Claude Code's records show a running process on the session (rule 1); the end-to-end run reads them. */
  readonly recordedOn?: (configDirs: ReadonlySet<string>, sessionId: string) => boolean
  /** The takeover of a session the bridge has not seen yet. */
  readonly takeover?: boolean
  /** The config dirs the bridge installed the mod into, whose records it reads (rule 1). */
  readonly installedIn?: readonly string[]
}

export class ReferenceBridge {
  readonly socketPath: string
  readonly token: string
  readonly faults: Faults = { refusePolls: false, stallDone: new Set(), listUnknown: new Set(), sendRefused: false }
  /** What the mod sent that the protocol says it never does. */
  readonly violations: string[] = []
  readonly log: Record[] = []
  /** Every registration taken, for the tests to look at: no rule reads it, and a restart would lose it (rule 18). */
  readonly registrations: Registration[] = []
  /** The events taken from each session's holder, in order, once each. */
  readonly events: { sessionId: string; event: SessionEvent }[] = []
  /** Events missing between the ones taken, per instance (protocol rule 3). */
  readonly gaps = new Map<string, number>()
  readonly results = new Map<string, CommandResult>()
  private readonly after: After
  private readonly now: () => number
  private readonly startOf: (pid: number) => ProcessStart
  private readonly recordedSessionOf: (configDir: string, pid: number) => string | typeof UNREADABLE
  private readonly recordedOn: (configDirs: ReadonlySet<string>, sessionId: string) => boolean
  private readonly defaultTakeover: boolean
  private readonly installedIn: readonly string[]
  private members: Members
  private takeovers = new Map<string, boolean>()
  private commands = new Map<string, Kept>()
  /**
   * Sessions waiting on the person (a dialog open in the terminal, or a question, permission or plan), and the holder's
   * instance that said so: the wait is its, and ends with its holding (rules 1, 6).
   */
  private waitingOnPerson = new Map<string, string>()
  /** Cancels the next look at the sessions messages are queued on, while one is due. */
  private stopWatch: (() => void) | undefined
  /** What the bridge knows outside its store (rule 18): a restart loses it, whether the store is kept or not. */
  private memory = newMemory()
  /** The commands each instance was ever listed in a poll, for judging its starts across restarts. */
  private everListed = new Map<string, Set<string>>()
  /** The commands each instance asked to start. */
  private askedBy = new Map<string, Set<string>>()
  /** How many messages were queued: the next one's order. */
  private queued = 0
  /**
   * Instance and session pairs answered `standby`, and how sure the bridge is that the instance knows: it polled as one
   * standing by (`learned`), and CALL_TIMEOUT_MS have passed since, so that nothing it sent before can still be on its
   * way (`certain`, rule 14). Only then is a request of a holder's from it a violation.
   */
  private told = new Map<string, Told>()
  /** Instances answered `replaced`. */
  private toldReplaced = new Set<string>()
  /** The latest `usedAt` each instance sent on each session, and its latest `useSeq` anywhere. */
  private sentAt = new Map<string, number>()
  private sentSeq = new Map<string, number>()
  /** The session each instance last registered. */
  private sentOn = new Map<string, string>()
  private readonly waiters = new Set<Waiter>()
  private server: Server | undefined

  readonly transport: Transport = (request) => this.answer(request)

  constructor(socketPath: string, token: string, options: BridgeOptions = {}) {
    this.socketPath = socketPath
    this.token = token
    this.after = options.after ?? realAfter
    this.now = options.now ?? Date.now
    this.startOf = options.startOf ?? processStart
    this.recordedSessionOf = options.sessionOf ?? recordedSession
    this.recordedOn = options.recordedOn ?? ((dirs, sessionId) => recordedOn(dirs, sessionId, this.startOf))
    this.defaultTakeover = options.takeover ?? false
    this.installedIn = options.installedIn ?? []
    this.members = this.newMembers()
  }

  async listen(): Promise<void> {
    rmSync(this.socketPath, { force: true })
    this.server = createServer((request, response) => {
      void this.handle(request, response)
    })
    this.server.listen(this.socketPath)
    await once(this.server, 'listening')
  }

  /**
   * Stops answering, as a bridge that exits: the requests it held are cut, unanswered. It keeps its state, as a restart
   * with its store does (protocol rule 18); `forget` is a restart that lost it.
   */
  async close(): Promise<void> {
    this.cutHeld()
    this.stopWatch?.()
    this.stopWatch = undefined
    const server = this.server
    this.server = undefined
    if (server === undefined) return
    server.closeAllConnections()
    server.close()
    await once(server, 'close')
  }

  /** Cuts every held request, unanswered. */
  cutHeld(): void {
    for (const waiter of this.waiters) waiter.finish(true)
  }

  /**
   * A restart that kept its store (rule 18): the members, the holder, each session's takeover and the queue survive,
   * and nothing else the bridge knew; the holder the store kept is chosen, not registered, until it registers.
   */
  restart(): void {
    this.cutHeld()
    this.waitingOnPerson = new Map()
    this.members = Members.restored(this.membersPorts(), this.members.store())
    this.memory = newMemory()
  }

  /** A restart that lost its store: every instance is unknown to it, and has to register again. */
  forget(): void {
    this.cutHeld()
    this.members = this.newMembers()
    this.takeovers = new Map()
    this.waitingOnPerson = new Map()
    this.commands = new Map()
    this.memory = newMemory()
    this.everListed = new Map()
    this.askedBy = new Map()
    this.told = new Map()
    this.toldReplaced = new Set()
    this.sentAt = new Map()
    this.sentSeq = new Map()
    this.sentOn = new Map()
  }

  /**
   * Queues a command for a session, and a held poll of that session answers at once. A slash command rule 9 refuses is
   * not queued, nor is a message for a session that only a terminal with its mod off is on (rule 1), or that waits on the
   * person (rule 6): rejected, the person told. Whether it was queued.
   */
  enqueue(sessionId: string, command: Command): boolean {
    if (command.kind === 'slash' && refusedFromFeishu(command.name, command.args) && !this.faults.sendRefused) {
      this.record('refuse', sessionId, command)
      return false
    }
    const why = this.rejection(sessionId, command)
    if (why !== undefined) {
      this.record('rejected', sessionId, { command, why })
      this.commands.set(command.id, { command, key: command.id, attempt: 1, order: 0, sessionId, state: 'rejected' })
      return false
    }
    this.queued += 1
    this.commands.set(command.id, {
      command,
      key: command.id,
      attempt: 1,
      order: this.queued,
      sessionId,
      state: 'sent',
    })
    this.record('enqueue', sessionId, command)
    this.watchQueued()
    this.wake()
    return true
  }

  /**
   * The bridge takes back the message of `commandId`, any attempt of it, as it stands now: its latest attempt, if nobody
   * confirmed it (rule 8). The person cancelled it, the turn was interrupted, or it waited past its limit (rule 1). It
   * is listed no more; a start for it is answered `void`, and it is not queued again (rule 5). Whether it was taken back:
   * not once confirmed, since it may be running.
   */
  withdraw(commandId: string): boolean {
    const key = this.commands.get(commandId)?.key
    const kept = key === undefined ? undefined : this.commands.get(this.latestOf(key) ?? key)
    if (kept?.state !== 'sent') return false
    kept.state = 'withdrawn'
    this.record('withdrawn', kept.sessionId, { commandId })
    return true
  }

  /** Feishu turns the takeover of a session on or off; its holder's held poll answers at once. */
  setTakeover(sessionId: string, takeover: boolean): void {
    this.takeovers.set(sessionId, takeover)
    this.wake()
  }

  takeoverOf(sessionId: string): boolean {
    return this.takeovers.get(sessionId) ?? this.defaultTakeover
  }

  /** Something changed (a process went away, in tests): held polls look again. */
  wake(): void {
    for (const waiter of this.waiters) if (waiter.ready()) waiter.finish(false)
  }

  stateOf(commandId: string): Kept['state'] | undefined {
    return this.commands.get(commandId)?.state
  }

  /** The id of the latest attempt at the command first queued as `key`. */
  latestOf(key: string): string | undefined {
    let latest: Kept | undefined
    for (const kept of this.commands.values())
      if (kept.key === key && kept.attempt > (latest?.attempt ?? 0)) latest = kept
    return latest?.command.id
  }

  /** The session the command `commandId` is queued on, or was run on. */
  sessionOf(commandId: string): string | undefined {
    return this.commands.get(commandId)?.sessionId
  }

  /** The result of whichever attempt at `key` was reported. */
  resultOf(key: string): CommandResult | undefined {
    for (const kept of this.commands.values()) {
      const result = kept.key === key ? this.results.get(kept.command.id) : undefined
      if (result !== undefined) return result
    }
    return undefined
  }

  /** The newest instance of the session's holder; undefined while nobody holds it, or it is handed over. */
  instanceOf(sessionId: string): string | undefined {
    return this.members.holderOf(sessionId)
  }

  /** The newest instance of the member chosen to hold the session, which may not have registered yet (rule 1). */
  chosenOf(sessionId: string): string | undefined {
    return this.members.chosenOf(sessionId)
  }

  /** Whether the session has an eligible member, one that can hold it (rule 1). */
  hasEligible(sessionId: string): boolean {
    return this.members.hasEligible(sessionId)
  }

  /**
   * Whether a process is present on the session: a member's, or one Claude Code's records show there that is no member
   * (a terminal that moved there with its mod off, or one without the mod). None is the condition for resuming the
   * session in the background (rule 1).
   */
  hasPresent(sessionId: string): boolean {
    if (this.members.hasPresent(sessionId)) return true
    return this.recordedOn(new Set([...this.installedIn, ...this.members.configDirs()]), sessionId)
  }

  of(what: string): Record[] {
    const found: Record[] = []
    for (const entry of this.log) if (entry.what === what) found.push(entry)
    return found
  }

  /** One request, as the socket server answers it; rejects when it is cut, as a connection the bridge closed. */
  async answer(request: HttpRequest): Promise<HttpAnswer> {
    if (request.headers[AUTHORIZATION] !== bearer(this.token)) return { status: 401, text: '{"error":"token"}' }
    try {
      const answer = await this.route(request.path, request.body)
      if (answer === NO_ANSWER) throw new Error('socket hang up')
      return { status: 200, text: JSON.stringify(answer) }
    } catch (error) {
      if (error instanceof Error && error.message === 'socket hang up') throw error
      this.record('error', undefined, String(error))
      return { status: 500, text: JSON.stringify({ error: String(error) }) }
    }
  }

  private newMembers(): Members {
    return new Members(this.membersPorts())
  }

  private membersPorts(): MembersPorts {
    return {
      now: () => this.now(),
      startOf: (pid) => this.startOf(pid),
      sessionOf: (configDir, pid) => this.recordedSessionOf(configDir, pid),
      ended: (instanceIds) => {
        for (const instanceId of instanceIds) this.unknownOf(instanceId)
        // Looked at once the members are settled: who is left may now be only a terminal with its mod off.
        this.after(0, () => {
          this.rejectStranded()
        })
      },
    }
  }

  private record(what: string, sessionId?: string, body?: unknown): void {
    this.log.push({ at: Date.now(), what, ...(sessionId === undefined ? {} : { sessionId }), body })
  }

  private violated(what: string): void {
    this.violations.push(what)
    this.record('violation', undefined, what)
  }

  /** Whether the instance surely knows another member holds the session (`told`). */
  private learned(instanceId: string, sessionId: string): boolean {
    return this.told.get(`${instanceId} ${sessionId}`)?.state === 'certain'
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const headers = { [AUTHORIZATION]: String(request.headers[AUTHORIZATION]) }
    const body = Buffer.concat(chunks).toString('utf8')
    try {
      const answer = await this.answer({ path: String(request.url), body, headers, timeoutMs: 0 })
      response.writeHead(answer.status, { 'content-type': 'application/json' })
      response.end(answer.text)
    } catch {
      response.destroy()
    }
  }

  private route(path: string, body: string): unknown {
    if (path === HELLO_PATH) {
      this.record('hello', undefined, parse(helloRequest, body))
      return { protocol: PROTOCOL_VERSION, bridgeVersion: '0.0.0-reference' }
    }
    if (path === SESSIONS_PATH) return this.register(parse(registration, body))
    if (path === TERMINAL_COMMAND_PATH) {
      const read = parse(terminalCommandRequest, body)
      this.record('terminal-command', read.sessionId, read)
      return { text: `reference bridge: ${read.args}` }
    }
    const route = sessionRoute(path)
    if (route === undefined) throw new Error(`no route ${path}`)
    return this.routeSession(route, body)
  }

  private routeSession(route: SessionRoute, body: string): unknown {
    switch (route.endpoint) {
      case 'poll':
        return this.poll(route.sessionId, parse(pollRequest, body))
      case 'events':
        return this.receiveEvents(route.sessionId, parse(eventsRequest, body))
      case 'leave':
        return this.leave(route.sessionId, parse(leaveRequest, body).instanceId)
      case 'start':
        return this.start(route.sessionId, route.commandId, parse(startRequest, body).instanceId)
      case 'done':
        return this.done(route.sessionId, route.commandId, parse(doneRequest, body))
      // It has no person to answer: every question is left to the terminal (rule 19).
      case 'ask':
        this.record('ask', route.sessionId, parse(askRequest, body))
        return { kind: 'pass' }
      case 'settled':
        this.record('settled', route.sessionId, parse(settledRequest, body))
        return {}
    }
  }

  // --- registration (rules 1, 2, 7, 10, 16) --------------------------------------------------------------------------

  private register(read: Registration): unknown {
    this.registrations.push(read)
    this.record('register', read.sessionId, read)
    // A process it cannot read is one it cannot tell from another with the same pid; one it finds none for cannot have
    // ended already (it just sent this), so it is out of the bridge's sight: no member either way (17).
    if (typeof this.startOf(read.pid) !== 'string') return { kind: 'unverified' }
    this.judgeRegistration(read)
    const arrival = this.members.arrive(read)
    if (!arrival.counts) return this.replacedRegistration(read)
    if (arrival.retired !== undefined) this.unknownOf(arrival.retired)
    const joined = this.members.join(read)
    this.memory.lastSeq.set(read.instanceId, Math.max(this.memory.lastSeq.get(read.instanceId) ?? 0, read.seq))
    this.reconcile(read)
    this.rejectStranded()
    this.wake()
    const key = `${read.instanceId} ${read.sessionId}`
    if (joined.holds) {
      this.told.delete(key)
      this.noteWaiting(read.sessionId, read.instanceId, read.activity.status === 'waiting')
      return { kind: 'holder', takeover: this.takeoverOf(read.sessionId), usedAt: joined.usedAt }
    }
    if (!this.told.has(key)) this.told.set(key, { state: 'told' })
    const holder =
      joined.holderPid === undefined ? {} : { holderPid: joined.holderPid, takeover: this.takeoverOf(read.sessionId) }
    return { kind: 'standby', usedAt: joined.usedAt, ...holder }
  }

  /**
   * An older load that registers before it heard it was replaced (rule 16): the use it carries counts for its process;
   * of what it lists, only results are taken (rule 7).
   */
  private replacedRegistration(read: Registration): unknown {
    this.members.credit(read)
    for (const item of read.unfinished) if (item.phase === 'finished') this.finish(read.sessionId, item.id, item.result)
    this.toldReplaced.add(read.instanceId)
    this.wake()
    return { kind: 'replaced' }
  }

  /** A registration of another session than the instance's last starts its `usedAt` there again (rule 2). */
  private judgeRegistration(read: Registration): void {
    if (this.sentOn.get(read.instanceId) !== read.sessionId) this.sentAt.delete(`${read.instanceId} ${read.sessionId}`)
    this.sentOn.set(read.instanceId, read.sessionId)
    this.judgeUse(read.instanceId, read.sessionId, read.usedAt, read.useSeq)
  }

  /** On one session, an instance's `usedAt` never runs back; its `useSeq` never does on any. */
  private judgeUse(instanceId: string, sessionId: string, usedAt: number, useSeq: number): void {
    const key = `${instanceId} ${sessionId}`
    const before = this.sentAt.get(key) ?? usedAt
    const seq = this.sentSeq.get(instanceId) ?? useSeq
    if (usedAt < before) this.violated(`${instanceId}: usedAt on ${sessionId} ran back`)
    if (useSeq < seq) this.violated(`${instanceId}: useSeq ran back`)
    this.sentAt.set(key, Math.max(usedAt, before))
    this.sentSeq.set(instanceId, Math.max(useSeq, seq))
  }

  /** What `instanceId` confirmed and never reported is unknown now: the instance is gone (rules 6, 16, 17). */
  private unknownOf(instanceId: string): void {
    for (const kept of this.commands.values())
      if (kept.state === 'confirmed' && kept.by === instanceId) kept.state = 'unknown'
  }

  /** Rule 7: results listed are taken; what this instance confirmed and does not list was never started: queue again. */
  private reconcile(read: Registration): void {
    const listed = new Set<string>()
    for (const item of read.unfinished) {
      listed.add(item.id)
      if (item.phase === 'finished') this.finish(read.sessionId, item.id, item.result)
    }
    for (const [id, kept] of this.commands) {
      const confirmedHere = kept.by === read.instanceId && (kept.state === 'confirmed' || kept.state === 'unknown')
      if (confirmedHere && !listed.has(id)) this.requeue(kept)
    }
  }

  /** A new attempt, with a new id, on the session the command was queued on; this one is replaced for good (rule 8). */
  private requeue(kept: Kept): void {
    kept.state = 'replaced'
    const { sessionId } = kept
    const attempt = kept.attempt + 1
    const command = { ...kept.command, id: `${kept.key}~${String(attempt)}` }
    this.commands.set(command.id, { command, key: kept.key, attempt, order: kept.order, sessionId, state: 'sent' })
    this.record('requeue', sessionId, { from: kept.command.id, to: command.id })
    this.watchQueued()
  }

  // --- polls (rules 1, 4) --------------------------------------------------------------------------------------------

  private async poll(sessionId: string, request: PollRequest): Promise<unknown> {
    this.record('poll', sessionId, request)
    this.judgePoll(sessionId, request)
    this.judgeRunning(request)
    if (this.faults.refusePolls) throw new Error('refusing polls')
    const ready = (): boolean => this.pollReady(sessionId, request)
    if (!ready() && (await this.hold(ready))) return NO_ANSWER
    return this.pollAnswer(sessionId, request.instanceId)
  }

  /** A poll as the holder never comes from one that heard it stands by; none comes from one told it was replaced. */
  private judgePoll(sessionId: string, { instanceId, role }: PollRequest): void {
    const key = `${instanceId} ${sessionId}`
    if (role === 'holder' && this.learned(instanceId, sessionId))
      this.violated(`${instanceId}: polled ${sessionId} as the holder, standing by`)
    const told = this.told.get(key)
    if (role === 'standby' && told?.state === 'told') {
      told.state = 'learned'
      this.after(CALL_TIMEOUT_MS, () => {
        if (told.state === 'learned') told.state = 'certain'
      })
    }
    if (this.toldReplaced.has(instanceId)) this.violated(`${instanceId}: polled ${sessionId}, told it was replaced`)
  }

  /** `running` names only commands this instance was answered `execute` for. */
  private judgeRunning({ instanceId, running }: PollRequest): void {
    for (const id of running) {
      if (!this.mayHaveExecuted(id, instanceId)) this.violated(`${instanceId}: listed ${id} as running, never executed`)
    }
  }

  /** Whether the bridge answered this instance `execute` for the command, or forgot the command (a restart). */
  private mayHaveExecuted(commandId: string, instanceId: string): boolean {
    const kept = this.commands.get(commandId)
    return kept === undefined || kept.by === instanceId
  }

  /**
   * Whether a poll has something to answer: its role is not the one it believes, or it is chosen, replaced or unknown,
   * or (the holder's) the takeover changed or a command came.
   */
  private pollReady(sessionId: string, { instanceId, role, takeover, held }: PollRequest): boolean {
    const standing = this.members.standing(sessionId, instanceId)
    if (standing === 'standby') return role !== 'standby'
    if (standing !== 'holder') return true
    if (role !== 'holder' || takeover !== this.takeoverOf(sessionId)) return true
    for (const command of this.listed(sessionId)) if (!held.includes(command.id)) return true
    return false
  }

  private pollAnswer(sessionId: string, instanceId: string): unknown {
    switch (this.members.standing(sessionId, instanceId)) {
      case 'replaced':
        this.toldReplaced.add(instanceId)
        return { kind: 'replaced' }
      case 'unknown':
      case 'chosen':
        return { kind: 'register' }
      case 'holder': {
        const commands = this.listed(sessionId)
        for (const command of commands) this.note(this.everListed, instanceId, command.id)
        return { kind: 'holder', takeover: this.takeoverOf(sessionId), commands }
      }
      case 'standby':
        return this.standbyAnswer(sessionId, instanceId)
    }
  }

  private standbyAnswer(sessionId: string, instanceId: string): unknown {
    const key = `${instanceId} ${sessionId}`
    if (!this.told.has(key)) this.told.set(key, { state: 'told' })
    const holderPid = this.members.holderPid(sessionId)
    return holderPid === undefined
      ? { kind: 'standby' }
      : { kind: 'standby', holderPid, takeover: this.takeoverOf(sessionId) }
  }

  /**
   * The commands a poll lists, in the order their messages were queued: those sent and not confirmed, and the unknown
   * ones a fault asks to list.
   */
  private listed(sessionId: string): Command[] {
    const listed: Kept[] = []
    for (const kept of this.commands.values())
      if (kept.sessionId === sessionId && this.listable(kept)) listed.push(kept)
    return listed.sort((a, b) => a.order - b.order).map((kept) => kept.command)
  }

  private listable(kept: Kept): boolean {
    // A `sent` command answered `void` is replaced by a new attempt at once (5), so its id is never listed again (8).
    return kept.state === 'sent' || (kept.state === 'unknown' && this.faults.listUnknown.has(kept.command.id))
  }

  /**
   * Until `ready`, or POLL_HOLD_MS; whether the request was cut instead. It looks again every LIVENESS_CHECK_MS, which
   * checks the members' processes (rule 17).
   */
  private hold(ready: () => boolean): Promise<boolean> {
    return new Promise((resolve) => {
      const cancels: (() => void)[] = []
      const waiter: Waiter = {
        ready,
        finish: (cut) => {
          for (const cancel of cancels) cancel()
          this.waiters.delete(waiter)
          resolve(cut)
        },
      }
      this.waiters.add(waiter)
      cancels.push(
        this.after(POLL_HOLD_MS, () => {
          waiter.finish(false)
        }),
      )
      this.lookEvery(waiter, cancels)
    })
  }

  private lookEvery(waiter: Waiter, cancels: (() => void)[]): void {
    cancels.push(
      this.after(LIVENESS_CHECK_MS, () => {
        if (waiter.ready()) waiter.finish(false)
        else this.lookEvery(waiter, cancels)
      }),
    )
  }

  // --- events and leaving (rules 2, 3, 11) ---------------------------------------------------------------------------

  /** Events apply from the holder's newest instance alone; a `used` event counts from any load of its process. */
  private receiveEvents(sessionId: string, { instanceId, events }: EventsRequest): unknown {
    this.record('events', sessionId, events)
    if (this.learned(instanceId, sessionId)) this.violated(`${instanceId}: sent events of ${sessionId}, standing by`)
    let adopted: { useSeq: number; usedAt: number } | undefined
    for (const event of events) {
      if (event.kind !== 'used') continue
      this.judgeUse(instanceId, sessionId, event.usedAt, event.useSeq)
      adopted = this.members.used(sessionId, instanceId, event.usedAt, event.useSeq) ?? adopted
    }
    if (this.instanceOf(sessionId) === instanceId) this.take(sessionId, instanceId, events)
    return adopted === undefined ? {} : { used: adopted }
  }

  private take(sessionId: string, instanceId: string, events: readonly SessionEvent[]): void {
    let last = this.memory.lastSeq.get(instanceId) ?? 0
    for (const event of events) {
      if (event.seq <= last) continue
      if (event.seq > last + 1) this.gaps.set(instanceId, (this.gaps.get(instanceId) ?? 0) + event.seq - last - 1)
      last = event.seq
      this.events.push({ sessionId, event })
      if (event.kind === 'activity') this.noteWaiting(sessionId, instanceId, event.activity.status === 'waiting')
    }
    this.memory.lastSeq.set(instanceId, last)
  }

  /**
   * Whether the session waits on the person now, as its holder `instanceId` says: until an activity event, or its next
   * registration, says it is idle or busy again (rule 6).
   */
  private noteWaiting(sessionId: string, instanceId: string, waiting: boolean): void {
    if (waiting) this.waitingOnPerson.set(sessionId, instanceId)
    else this.waitingOnPerson.delete(sessionId)
  }

  /** A leave from the process's newest instance: the member is not eligible, and what it confirmed is unknown (11). */
  private leave(sessionId: string, instanceId: string): unknown {
    const taken = this.members.leave(sessionId, instanceId)
    this.record('leave', sessionId, { instanceId, taken })
    if (taken) {
      this.unknownOf(instanceId)
      this.rejectStranded()
      this.wake()
    }
    return {}
  }

  /**
   * Whether the session has nobody to run its messages and must not be resumed in the background either: no eligible
   * member, but one present, a terminal with its mod turned off still on it (rule 1).
   */
  private stranded(sessionId: string): boolean {
    return !this.members.hasEligible(sessionId) && this.hasPresent(sessionId)
  }

  /**
   * While messages are queued, looks at their sessions every LIVENESS_CHECK_MS, which checks the holder's process
   * (17). A session can become stranded with no request to say so: the holder ends while paused, or Claude Code's
   * records show a terminal with its mod off arriving on it; a real bridge looks again before resuming one in the
   * background (1).
   */
  private watchQueued(): void {
    if (this.stopWatch !== undefined) return
    if (![...this.commands.values()].some((kept) => kept.state === 'sent')) return
    this.stopWatch = this.after(LIVENESS_CHECK_MS, () => {
      this.stopWatch = undefined
      this.rejectStranded()
      this.watchQueued()
    })
  }

  /**
   * Why a command for the session is not sent, the person told instead (rules 1, 6); undefined when it is. An abort is
   * not held up by a wait on the person (6), only by nobody being able to run it (1).
   */
  private rejection(sessionId: string, command: Command): 'modOff' | 'waitingOnPerson' | undefined {
    if (this.stranded(sessionId)) return 'modOff'
    if (command.kind !== 'submit' && command.kind !== 'slash') return undefined
    // A wait the holder said it is in ends when another member holds the session, or none does (its process ended).
    const waiting = this.waitingOnPerson.get(sessionId)
    return waiting !== undefined && waiting === this.members.chosenOf(sessionId) ? 'waitingOnPerson' : undefined
  }

  /** Messages queued, not yet handed out, on a stranded session: not run, and the person is told (rule 1). */
  private rejectStranded(): void {
    for (const kept of this.commands.values()) {
      if (kept.state !== 'sent' || !this.stranded(kept.sessionId)) continue
      kept.state = 'rejected'
      this.record('rejected', kept.sessionId, kept.command)
    }
  }

  // --- commands (rules 5, 6, 8) --------------------------------------------------------------------------------------

  /**
   * `execute` only for the newest instance of the holder of the session a command is queued on, when nobody confirmed
   * it. A start asked again for a command confirmed and not reported is `void`, and the message is queued again where
   * it stood: the mod asks again only when no answer came, so it ran nothing (rule 5).
   */
  private start(sessionId: string, commandId: string, instanceId: string): unknown {
    const kept = this.commands.get(commandId)
    this.judgeStart(sessionId, commandId, instanceId, kept)
    this.note(this.askedBy, instanceId, commandId)
    const execute = kept !== undefined && this.mayStart(kept, sessionId, instanceId)
    if (execute) {
      kept.state = 'confirmed'
      kept.by = instanceId
      this.record('start', sessionId, { commandId, instanceId, decision: 'execute' })
      return { decision: 'execute' }
    }
    this.faults.listUnknown.delete(commandId)
    if (kept !== undefined) this.voided(kept, instanceId)
    const again = kept === undefined ? undefined : this.waitingAttempt(kept)
    this.record('start', sessionId, { commandId, instanceId, decision: 'void', again })
    return again === undefined ? { decision: 'void' } : { decision: 'void', again }
  }

  /**
   * The attempt the message of `kept` stands as now, when it is another, queued and not yet confirmed: a `void` names it,
   * so that the mod keeps its place in the session's order (rule 5).
   */
  private waitingAttempt(kept: Kept): string | undefined {
    const latest = this.latestOf(kept.key)
    return latest !== kept.command.id && this.stateOf(latest ?? '') === 'sent' ? latest : undefined
  }

  /**
   * The instance drops an id it was answered `void` for, and the id is never listed again (rules 5, 8): the message is
   * queued again as a new attempt unless another instance confirmed it. Either that instance confirmed it and never
   * reported it (it asked again, so it ran nothing), or nobody did.
   */
  private voided(kept: Kept, instanceId: string): void {
    const askedAgain = (kept.state === 'confirmed' || kept.state === 'unknown') && kept.by === instanceId
    if (!askedAgain && kept.state !== 'sent') return
    this.requeue(kept)
    this.wake()
  }

  private mayStart(kept: Kept, sessionId: string, instanceId: string): boolean {
    return kept.state === 'sent' && kept.sessionId === sessionId && this.instanceOf(sessionId) === instanceId
  }

  /**
   * A start names a command listed to this instance; and once it heard it stands by, only one it asked about before
   * (its answer was lost, and it asks again whatever its role).
   */
  private judgeStart(sessionId: string, commandId: string, instanceId: string, kept: Kept | undefined): void {
    const askedBefore = this.askedBy.get(instanceId)?.has(commandId) === true
    if (this.learned(instanceId, sessionId) && !askedBefore)
      this.violated(`${instanceId}: asked to start ${commandId} for the first time, standing by`)
    // A command the bridge does not know (it restarted without its state) is answered void, and no fault of the mod.
    if (kept === undefined) return
    const listed = this.everListed.get(instanceId)?.has(commandId) === true || kept.by === instanceId
    if (!listed) this.violated(`${instanceId}: asked to start ${commandId}, never listed to it`)
  }

  /** Adds `id` to the set of `instanceId` in `sets`. */
  private note(sets: Map<string, Set<string>>, instanceId: string, id: string): void {
    const set = sets.get(instanceId) ?? new Set<string>()
    set.add(id)
    sets.set(instanceId, set)
  }

  private done(sessionId: string, commandId: string, { instanceId, result }: DoneRequest): unknown {
    if (!this.mayHaveExecuted(commandId, instanceId))
      this.violated(`${instanceId}: reported ${commandId}, never executed`)
    if (this.faults.stallDone.has(commandId)) {
      this.record('done-stalled', sessionId, { commandId, instanceId, result })
      return new Promise(() => undefined)
    }
    this.record('done', sessionId, { commandId, instanceId, result })
    this.finish(sessionId, commandId, result)
    return {}
  }

  /** The first result is the one; `sessionLeft` ran nothing, so the command is queued again as a new attempt. */
  private finish(sessionId: string, commandId: string, result: CommandResult): void {
    const kept = this.commands.get(commandId)
    if (kept === undefined || kept.state === 'done' || kept.state === 'replaced') return
    if (result.outcome === 'sessionLeft') {
      this.requeue(kept)
      this.wake()
      return
    }
    kept.state = 'done'
    this.results.set(commandId, result)
    // A `dialog` result starts no wait on the person: the activity events say it, and may have said it ended (6).
    this.record('result', sessionId, { commandId, result })
  }
}
