// Test doubles for the instance: a clock the test moves, a host that records what the mod asked of Claude Code, and a
// bridge that reads every request with the protocol's own readers, as the real bridge will.

import { setImmediate } from 'node:timers/promises'
import { ReferenceBridge } from '../e2e/bridge.ts'
import { type ProcessStart, UNREADABLE } from '@feishu-cc/bridge/claude-code/process-start'
import { BridgeClient, type HttpAnswer, type HttpRequest, type Transport } from '../src/client.ts'
import type { Host, Kept, Measured, SubmitOutcome } from '../src/host.ts'
import { Instance } from '../src/instance.ts'
import type { Identity } from '../src/link.ts'
import {
  type Activity,
  askRequest,
  type AskRequest,
  type Command,
  type DoneRequest,
  doneRequest,
  type EventsRequest,
  eventsRequest,
  HELLO_PATH,
  helloRequest,
  leaveRequest,
  parse,
  type PollRequest,
  pollRequest,
  PROTOCOL_VERSION,
  type Registration,
  registration,
  SESSIONS_PATH,
  type SettledRequest,
  settledRequest,
  type SessionRoute,
  sessionRoute,
  startRequest,
  TERMINAL_COMMAND_PATH,
  terminalCommandRequest,
} from '../src/protocol.ts'

export interface ReferenceOptions {
  readonly takeover?: boolean
  /** The bridge's clock; the test's by default. */
  readonly now?: () => number
  /** The pids whose process is gone. */
  readonly gone?: ReadonlySet<number>
  /** How the bridge reads the start of the process with a pid: undefined when none runs. Overrides `gone`. */
  readonly startOf?: (pid: number) => ProcessStart
  readonly sessionOf?: (configDir: string, pid: number) => string | typeof UNREADABLE
  readonly recordedOn?: (configDirs: ReadonlySet<string>, sessionId: string) => boolean
  /** The config dirs the bridge installed the mod into; none by default. */
  readonly installedIn?: readonly string[]
}

/**
 * The reference bridge on a test's clock, every session taken over unless `takeover` says otherwise. A process runs
 * unless its pid is in `gone`, or `startOf` says otherwise.
 */
export function referenceBridge(clock: FakeClock, options: ReferenceOptions = {}): ReferenceBridge {
  const { takeover = true, gone = new Set<number>() } = options
  const startOf = options.startOf ?? ((pid: number) => (gone.has(pid) ? undefined : 'started'))
  return new ReferenceBridge('', 'tok', {
    after: (ms, fn) => clock.after(ms, fn),
    now: options.now ?? (() => clock.now),
    startOf,
    sessionOf: options.sessionOf ?? (() => UNREADABLE),
    recordedOn: options.recordedOn ?? (() => false),
    installedIn: options.installedIn ?? [],
    takeover,
  })
}

/**
 * Lets every promise that can settle now settle: before the event loop's next turn, every microtask runs, and every one
 * those queue. The fakes use no real timer and no real I/O, so nothing else is pending. (It used to take 20 turns,
 * which cost the explorer most of its time and settled nothing more: the tests pass alike.)
 */
export async function settle(): Promise<void> {
  await setImmediate()
}

const MAX_TIMERS_AT_ONE_INSTANT = 100

interface Timer {
  readonly at: number
  readonly fn: () => void
}

/** Where a FakeClock starts: a second after IDENTITY's load, so that a use of the process is later than the load. */
export const CLOCK_START = 1_700_000_001_000

export class FakeClock {
  now = CLOCK_START
  timers: Timer[] = []

  /** Calls `fn` once `ms` have passed; the answer cancels it. */
  after(ms: number, fn: () => void): () => void {
    const timer = { at: this.now + ms, fn }
    this.timers.push(timer)
    return () => {
      this.timers = this.timers.filter((other) => other !== timer)
    }
  }

  /** The delays of the timers waiting now, from the present. */
  waiting(): number[] {
    return this.timers.map((timer) => timer.at - this.now)
  }

  /**
   * Moves time on by `ms`, running each timer that falls due, in order, and what it sets off. Timers that keep setting
   * off more at the same instant are a loop that would never let time move: that fails at once instead of hanging.
   */
  async advance(ms: number): Promise<void> {
    const end = this.now + ms
    for (let sameInstant = 0; ;) {
      await settle()
      const due = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0]
      if (due === undefined) break
      sameInstant = due.at === this.now ? sameInstant + 1 : 0
      if (sameInstant > MAX_TIMERS_AT_ONE_INSTANT) throw new Error(`timers keep firing at ${String(this.now)} ms`)
      this.timers = this.timers.filter((timer) => timer !== due)
      this.now = due.at
      due.fn()
    }
    this.now = end
    await settle()
  }

  /**
   * The machine sleeps for `ms`: nothing runs meanwhile, and the time jumps. Timers that count the time asleep fall due
   * at once on waking, in order; ones that do not are pushed back by `ms`.
   */
  async sleep(ms: number, timersCountSleep: boolean): Promise<void> {
    const wake = this.now + ms
    this.timers = this.timers.map((timer) => ({
      at: timersCountSleep ? Math.min(timer.at, wake) : timer.at + ms,
      fn: timer.fn,
    }))
    this.now = wake
    await this.advance(0)
  }
}

export class FakeHost implements Host {
  readonly clock: FakeClock
  activityNow: Activity = { status: 'idle' }
  /** The transcript of the session the process is on, as Claude Code says it now. */
  transcriptNow = '/u/.claude/projects/p/s-1.jsonl'
  submitOutcome: SubmitOutcome = { entered: true }
  commandOutput: string | undefined = undefined
  failNextCall: Error | undefined
  readonly statuses: string[] = []
  readonly debugLines: string[] = []
  readonly submitted: string[] = []
  readonly commands: string[] = []
  readonly aborted: string[] = []
  /** What `$.state` keeps for the process on its session; a test world shares one between the loads of a process. */
  keptValue: Kept | undefined
  /** The session Claude Code says the process is on; undefined: it cannot be read, and the instance keeps its own. */
  sessionNow: string | undefined

  /** What Claude Code counts of the session; undefined: it cannot be read. */
  measuredNow: Measured | undefined

  constructor(clock: FakeClock) {
    this.clock = clock
  }

  get lastStatus(): string | undefined {
    return this.statuses.at(-1)
  }

  after(ms: number, fn: () => void): void {
    this.clock.after(ms, fn)
  }

  now(): number {
    return this.clock.now
  }

  debug(text: string): void {
    this.debugLines.push(text)
  }

  status(text: string): void {
    this.statuses.push(text)
  }

  activity(): Promise<Activity> {
    return Promise.resolve(this.activityNow)
  }

  submit(text: string): Promise<SubmitOutcome> {
    this.maybeFail()
    this.submitted.push(text)
    return Promise.resolve(this.submitOutcome)
  }

  runCommand(name: string, args: string): Promise<string | undefined> {
    this.maybeFail()
    this.commands.push(`/${name} ${args}`.trim())
    return Promise.resolve(this.commandOutput)
  }

  abortTurn(turnId: string): Promise<void> {
    this.aborted.push(turnId)
    return Promise.resolve()
  }

  sessionId(): Promise<string | undefined> {
    return Promise.resolve(this.sessionNow)
  }

  transcriptPath(): Promise<string> {
    return Promise.resolve(this.transcriptNow)
  }

  measured(): Promise<Measured | undefined> {
    return Promise.resolve(this.measuredNow)
  }

  kept(): Promise<Kept | undefined> {
    return Promise.resolve(this.keptValue)
  }

  keep(value: Kept): Promise<void> {
    this.keptValue = value
    return Promise.resolve()
  }

  private maybeFail(): void {
    const error = this.failNextCall
    this.failNextCall = undefined
    if (error !== undefined) throw error
  }
}

interface HeldPoll {
  readonly sessionId: string
  readonly request: PollRequest
  readonly answer: (body: unknown) => void
}

/** One request the bridge took, read with the protocol's readers. */
export type Seen =
  | { readonly path: 'hello' }
  | { readonly path: 'register'; readonly body: Registration }
  | { readonly path: 'poll'; readonly sessionId: string; readonly body: PollRequest }
  | { readonly path: 'leave'; readonly sessionId: string; readonly instanceId: string }
  | { readonly path: 'start'; readonly sessionId: string; readonly commandId: string }
  | { readonly path: 'done'; readonly sessionId: string; readonly commandId: string; readonly body: DoneRequest }
  | { readonly path: 'events'; readonly sessionId: string; readonly body: EventsRequest }
  | { readonly path: 'terminal'; readonly args: string }
  | { readonly path: 'ask'; readonly sessionId: string; readonly questionId: string; readonly body: AskRequest }
  | { readonly path: 'settled'; readonly sessionId: string; readonly questionId: string; readonly body: SettledRequest }

export class FakeBridge {
  /** No socket: every request rejects, as when the bridge is not running. */
  down = false
  /** Takes every request and never answers; this waits out the caller's time limit, as the transport does. */
  hang: ((timeoutMs: number) => Promise<never>) | undefined
  /** Answers 401, as for a mod of an older installation. */
  wrongToken = false
  protocol = PROTOCOL_VERSION
  takeover = false
  /**
   * Per command id, what start answers; `lost` takes the confirmation but loses the answer, `held` keeps the answer
   * back until releaseStart.
   */
  readonly decisions = new Map<string, 'execute' | 'void' | 'lost' | 'held'>()
  private readonly heldStarts: ((decision: 'execute' | 'void' | 'lost') => void)[] = []
  /** Per command id answered `void`, the new attempt the answer names (`again`, protocol rule 5). */
  readonly agains = new Map<string, string>()
  /** Answers 500 to /feishu. */
  refuseTerminal = false
  /** Answers 404 to event reports, as a bridge that no longer knows the session. */
  refuseEvents = false
  /** Fails this many done requests after taking them, as lost answers. */
  doneLosses = 0
  /** Whether a `used` event is adopted, as from the session's holder. */
  adoptUses = true
  readonly seen: Seen[] = []
  readonly held: HeldPoll[] = []
  readonly heldAsks: ((body: unknown) => void)[] = []
  /** Answered to registrations, in turn; `holder` with the takeover as it stands once they run out. */
  readonly registerAnswers: unknown[] = []
  readonly headers: Readonly<Record<string, string>>[] = []
  /** Answered to the next poll at once, instead of holding it. */
  readonly queued: unknown[] = []

  readonly transport: Transport = (request) => this.handle(request)

  of<P extends Seen['path']>(path: P): Extract<Seen, { readonly path: P }>[] {
    return this.seen.filter((seen): seen is Extract<Seen, { readonly path: P }> => seen.path === path)
  }

  /** Answers the oldest start held back; `lost` loses the answer. */
  releaseStart(decision: 'execute' | 'void' | 'lost'): void {
    const release = this.heldStarts.shift()
    if (release === undefined) throw new Error('no start is held')
    release(decision)
  }

  /** Answers the oldest held ask of a question. */
  answerAsk(body: unknown): void {
    const answer = this.heldAsks.shift()
    if (answer === undefined) throw new Error('no question is asked')
    answer(body)
  }

  /** Answers the oldest held poll. */
  answer(body: unknown): void {
    const poll = this.held.shift()
    if (poll === undefined) throw new Error('no poll is held')
    poll.answer(body)
  }

  /** Answers the oldest held poll as the holder's, with these commands and the takeover as it stands. */
  send(...commands: Command[]): void {
    this.answer({ kind: 'holder', takeover: this.takeover, commands })
  }

  events(): EventsRequest['events'][number][] {
    return this.of('events').flatMap((seen) => seen.body.events)
  }

  private async handle(request: HttpRequest): Promise<HttpAnswer> {
    await Promise.resolve()
    if (this.down) throw new Error('connect ENOENT bridge.sock')
    if (this.hang !== undefined) return this.hang(request.timeoutMs)
    this.headers.push(request.headers)
    if (this.wrongToken) return { status: 401, text: 'no' }
    if (request.path === HELLO_PATH) return this.hello(request.body)
    if (request.path === SESSIONS_PATH) return this.register(request.body)
    if (request.path === TERMINAL_COMMAND_PATH) return this.terminal(request.body)
    const route = sessionRoute(request.path)
    if (route === undefined) return { status: 404, text: 'no route' }
    return this.session(route, request.body)
  }

  private hello(body: string): HttpAnswer {
    parse(helloRequest, body)
    this.seen.push({ path: 'hello' })
    return ok({ protocol: this.protocol, bridgeVersion: '0.0.0' })
  }

  private register(body: string): HttpAnswer {
    this.seen.push({ path: 'register', body: parse(registration, body) })
    const read = this.seen.at(-1)
    const usedAt = read?.path === 'register' ? read.body.usedAt : 0
    return ok(this.registerAnswers.shift() ?? { kind: 'holder', takeover: this.takeover, usedAt })
  }

  private terminal(body: string): HttpAnswer {
    if (this.refuseTerminal) return { status: 500, text: 'no' }
    const { args } = parse(terminalCommandRequest, body)
    this.seen.push({ path: 'terminal', args })
    return ok({ text: `bridge says: ${args}` })
  }

  private session(route: SessionRoute, body: string): HttpAnswer | Promise<HttpAnswer> {
    const { sessionId } = route
    switch (route.endpoint) {
      case 'poll':
        return this.poll(sessionId, body)
      case 'leave':
        this.seen.push({ path: 'leave', sessionId, instanceId: parse(leaveRequest, body).instanceId })
        return ok({})
      case 'events':
        return this.receiveEvents(sessionId, body)
      case 'start':
        return this.start(sessionId, route.commandId, body)
      case 'done':
        return this.done(sessionId, route.commandId, body)
      case 'ask':
        this.seen.push({ path: 'ask', sessionId, questionId: route.questionId, body: parse(askRequest, body) })
        return new Promise((resolve) => {
          this.heldAsks.push((answer) => {
            resolve(ok(answer))
          })
        })
      case 'settled':
        this.seen.push({ path: 'settled', sessionId, questionId: route.questionId, body: parse(settledRequest, body) })
        return ok({})
    }
  }

  /** A `used` event is adopted unless `adoptUses` says otherwise (protocol rule 3). */
  private receiveEvents(sessionId: string, body: string): HttpAnswer {
    if (this.refuseEvents) return { status: 404, text: 'unknown session' }
    const read = parse(eventsRequest, body)
    this.seen.push({ path: 'events', sessionId, body: read })
    const used = read.events.findLast((event) => event.kind === 'used')
    if (!this.adoptUses || used?.kind !== 'used') return ok({})
    return ok({ used: { useSeq: used.useSeq, usedAt: used.usedAt } })
  }

  private poll(sessionId: string, body: string): HttpAnswer | Promise<HttpAnswer> {
    const request = parse(pollRequest, body)
    this.seen.push({ path: 'poll', sessionId, body: request })
    if (this.queued.length > 0) return ok(this.queued.shift())
    return new Promise((resolve) => {
      this.held.push({
        sessionId,
        request,
        answer: (answer) => {
          resolve(ok(answer))
        },
      })
    })
  }

  private start(sessionId: string, commandId: string, body: string): HttpAnswer | Promise<HttpAnswer> {
    parse(startRequest, body)
    this.seen.push({ path: 'start', sessionId, commandId })
    const decision = this.decisions.get(commandId) ?? 'execute'
    if (decision === 'execute' || decision === 'void') return ok(this.answerOf(commandId, decision))
    this.decisions.delete(commandId)
    if (decision === 'lost') throw new Error('socket hang up')
    return new Promise((resolve, reject) => {
      this.heldStarts.push((answer) => {
        if (answer === 'lost') reject(new Error('socket hang up'))
        else resolve(ok(this.answerOf(commandId, answer)))
      })
    })
  }

  private answerOf(commandId: string, decision: 'execute' | 'void'): unknown {
    const again = decision === 'void' ? this.agains.get(commandId) : undefined
    return again === undefined ? { decision } : { decision, again }
  }

  private done(sessionId: string, commandId: string, body: string): HttpAnswer {
    this.seen.push({ path: 'done', sessionId, commandId, body: parse(doneRequest, body) })
    if (this.doneLosses === 0) return ok({})
    this.doneLosses -= 1
    throw new Error('socket hang up')
  }
}

function ok(body: unknown): HttpAnswer {
  return { status: 200, text: JSON.stringify(body) }
}

// --- a started instance ------------------------------------------------------------------------------------------------

/** A load at the process's start: its first registration is the process opening the session, a use. */
export const IDENTITY: Identity = {
  instanceId: 'i-1',
  loadedAt: 1_700_000_000_000,
  startedAt: 1_699_999_999_990,
  enteredNow: true,
  cwd: '/work',
  pid: 4242,
  launch: { kind: 'terminal' },
  configDir: '/u/.claude',
  configDirEnv: null,
  claudeVersion: '2.1.337',
  modVersion: '0.0.0',
}

export interface World {
  readonly clock: FakeClock
  readonly host: FakeHost
  readonly bridge: FakeBridge
  readonly instance: Instance
}

export function takenOver(world: Omit<World, 'instance'>): void {
  world.bridge.takeover = true
}

/** An instance on session s-1 with the bridge `bridge`, its first round run; `prepare` sets the world up first. */
export async function started(prepare?: (world: Omit<World, 'instance'>) => void): Promise<World> {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  prepare?.({ clock, host, bridge })
  const instance = new Instance(host, new BridgeClient(bridge.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  return { clock, host, bridge, instance }
}
