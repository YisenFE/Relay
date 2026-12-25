// Explores who holds a session by playing short sequences of events against two or three mod instances and the
// reference bridge, on one fake clock, and checking invariants that do not depend on how the mod implements holding
// (the rules of src/protocol.ts; what they knowingly leave open is docs/limits.md):
//
// Each process keeps what Claude Code keeps for it (`$.state`, host.ts Kept) as measured: one value per process, kept
// across reloads and the mod turned off and on, gone when the process moves to another session.
//
//  1. The holder of a session (a process) changes only for a reason: another process was used on it (opened it, a
//     prompt typed there, a /resume into it, a /clear that made it); or something re-decides it (the holder exited,
//     left the session or turned its mod off and said so, a process turned its mod back on, the bridge lost its
//     state) and the new holder is the eligible process used last. Pauses, sleep, clock jumps, lost answers and a
//     bridge restart that kept its state never change it.
//  2. Every message runs at most once, and only on the session it was sent to; in the end it is reported, or it can
//     still run: queued for a session whose holder is not working (gone, paused, mod off), or unknown only because the
//     load that confirmed it is gone. One confirmed by a load whose mod was turned off, the bridge hearing of it, is
//     unknown, not confirmed for good: that load never reports anything again (measured). A session that only
//     terminals with their mod off (the bridge hearing of it) are on is neither held nor resumed: its messages are
//     rejected, the person told, never left queued (protocol rule 1). One the bridge took back before anyone confirmed
//     it never runs, nor is queued again (rule 8).
//  3. Once things settle, nobody registers and nobody polls in a tight loop.
//  4. Every live process that is not paused and has its mod on keeps a working instance: its newest load keeps a
//     request out.
//  5. Once things settle, each session with eligible processes is held by the newest load of the eligible process used
//     last (or, while that process cannot register, paused or its mod off unheard, by none yet); one without has no
//     holder, so the bridge knows nobody can run its messages. Eligible: alive, on the session, mod on (or turned off
//     without the bridge hearing of it).
//  6. The reference bridge saw the mod send nothing the protocol says it never sends, and no event went missing.
//  7. Messages for one session enter it in the order they were sent, unless the earlier one's attempt that entered was
//     queued again only after the later one was confirmed: the bridge cannot hold a later message back behind one
//     another instance may be running (a /clear's `sessionLeft`, a start whose answer was lost before the session
//     changed hands; protocol rules 5, 6).
//
// "Used" is judged on the true clock; the hosts' clocks may be skewed (the `skew` step), as a machine's clock that is
// set back or forward is.
//
// `explore` runs seeded random sequences; `play` replays one; test/sequences.ts holds fixed ones. dev/explore.ts
// prints what fails, with the seed and the shortest sequence that still fails.

import type { ReferenceBridge } from '../e2e/bridge.ts'
import { UNREADABLE } from '@feishu-cc/bridge/claude-code/process-start'
import { BridgeClient, type HttpAnswer, type HttpRequest, type Transport } from '../src/client.ts'
import type { Kept } from '../src/host.ts'
import { Instance, LATE_HOOK_MS } from '../src/instance.ts'
import { POLL_HOLD_MS, USE_ON_THE_SPOT_MS } from '../src/protocol.ts'
import { FakeClock, FakeHost, IDENTITY, referenceBridge } from './fakes.ts'

export type RequestKind = 'hello' | 'register' | 'poll' | 'events' | 'start' | 'done' | 'leave' | 'other'

export type Step =
  | { readonly kind: 'type'; readonly process: number }
  | { readonly kind: 'feishu'; readonly process: number }
  | { readonly kind: 'reload'; readonly process: number; readonly lateUse: boolean }
  /** A reload whose old load still handles a /clear, after the new load registered. */
  | { readonly kind: 'reloadInClear'; readonly process: number }
  /**
   * A reload while the old load's prompt.submit hook still runs: it ends, a use of the process, after the new load
   * registered (measured: a hook still running in the old load runs to its end).
   */
  | { readonly kind: 'reloadLateHook'; readonly process: number }
  /** A /clear right after the new load read the session id and before it hooked session.load: only the old load hears it. */
  | { readonly kind: 'reloadMissClear'; readonly process: number }
  | { readonly kind: 'clear'; readonly process: number }
  | { readonly kind: 'resume'; readonly process: number; readonly into: number }
  | { readonly kind: 'exit'; readonly process: number }
  | { readonly kind: 'open'; readonly into: number }
  /** A terminal opens the session with the mod off; `on` then loads it for the first time in a running process. */
  | { readonly kind: 'openWithoutMod'; readonly into: number }
  /** The next read or write of what Claude Code keeps for the process fails. */
  | { readonly kind: 'stateFails'; readonly process: number }
  /** Ctrl+Z, a debugger, heavy paging: the process runs nothing until `continue`, and it is not gone. */
  | { readonly kind: 'pause'; readonly process: number }
  | { readonly kind: 'continue'; readonly process: number }
  /** The machine sleeps: every process and the bridge stop, the clock jumps. */
  | { readonly kind: 'sleep'; readonly ms: number; readonly timersCountSleep: boolean }
  /** The mod is turned off in a process that goes on; `leaveLost`: the bridge never hears of it. */
  | { readonly kind: 'off'; readonly process: number; readonly leaveLost: boolean }
  | { readonly kind: 'on'; readonly process: number }
  /** The machine's clock is set back (negative) or forward. */
  | { readonly kind: 'skew'; readonly ms: number }
  /** The bridge restarts: `keep`, with its state store; otherwise the store is lost, and the queue with it. */
  | { readonly kind: 'restart'; readonly keep: boolean }
  /** The computer restarts: every process is gone, their pids belong to other programs, the bridge keeps its store. */
  | { readonly kind: 'reboot' }
  /**
   * The bridge takes back the newest message nobody confirmed yet (the person cancelled it, the turn was interrupted, or
   * it waited past its limit), the mod's start for it perhaps on the wire.
   */
  | { readonly kind: 'withdraw' }
  | { readonly kind: 'lose'; readonly process: number; readonly request: RequestKind }
  | { readonly kind: 'wait'; readonly ms: number }

export interface Failure {
  readonly invariant: 1 | 2 | 3 | 4 | 5 | 6 | 7
  readonly text: string
}

export const INVARIANTS = [1, 2, 3, 4, 5, 6, 7] as const

/** How long a start or a done is on the wire, and a submit in the session. */
const START_MS = 400
const DONE_MS = 400
const SUBMIT_MS = 2000
/** How long passes between two steps: people and hooks do not act in the same millisecond. */
const STEP_MS = 250
/** How long a restarting bridge refuses connections. */
const RESTART_MS = 2000
/**
 * How long after the bridge is back a report that waited for it may still arrive: the mod's longest backoff (5 s) and a
 * registration.
 */
const HELD_UP_MS = 6000
/** How long after LATE_HOOK_MS the new load's report of a use only the old load heard may take to arrive. */
const LATE_REPORT_MS = 500
/** The longest a round takes: a held poll, and the mod's longest backoff with a registration after it. */
const ROUND_MS = POLL_HOLD_MS + HELD_UP_MS
const SETTLE_MS = 10 * 60_000
const QUIET_MS = 30 * 60_000
/** Where a message the bridge never sent, or took back, stands: final, and settled (protocol rules 1, 6, 8). */
const FINAL_UNRUN: ReadonlySet<string | undefined> = new Set(['rejected', 'withdrawn'])
const LOSABLE: readonly RequestKind[] = ['register', 'poll', 'events', 'start', 'done', 'leave']

interface Load {
  readonly instance: Instance
  readonly host: FakeHost
  readonly instanceId: string
  /** Unloaded, or a newer load began: its work stops (measured), but for the hooks it is still running. */
  dead: boolean
  /** Hooks running in it now: what they await still gets done. */
  inHook: number
  /** Its first read of what Claude Code keeps failed or found nothing: it could not learn the previous load order. */
  missedPrevious?: boolean
  /** When it began, on its host's clock. */
  readonly loadedAt: number
}

interface Process {
  readonly pid: number
  /** When the process started, on its host's clock, as Claude Code's session file says. */
  readonly startedAt: number
  /** When the process started, on the world's clock. */
  readonly openedAt: number
  /** The session the process was on when its mod was last turned off: the bridge keeps it a member there. */
  offFrom: string | undefined
  /**
   * A prompt or a command came on the session since the process entered it (`$.session.info().promptId` has a value,
   * measured): a load's first hook then knows it is not the one that entered the session.
   */
  prompted: boolean
  /** When its mod was last turned back on, on the world's clock. */
  onAt?: number
  /** When a read or write of `kept` failed, or an answer to it was lost, on the world's clock. */
  readonly hiccups: number[]
  readonly loads: Load[]
  session: string
  /** What Claude Code keeps for the process on its session (`$.state`). */
  kept: Kept | undefined
  /** The next read or write of `kept` fails. */
  stateFails: boolean
  gone: boolean
  paused: boolean
  /** The mod is off; `told`: and the bridge heard of it. */
  off: false | { told: boolean }
  /** The next request of these kinds loses its answer. */
  readonly lose: Set<RequestKind>
  /** The next request of these kinds never reaches the bridge. */
  readonly drop: Set<RequestKind>
  /** Resolves the requests and submits waiting for the process to continue. */
  waiting: (() => void)[]
}

interface Holding {
  readonly pid: number
  readonly since: number
}

export function kindOf(path: string): RequestKind {
  if (path === '/hello') return 'hello'
  if (path === '/sessions') return 'register'
  const last = path.split('/').at(-1)
  return LOSABLE.includes(last as RequestKind) ? (last as RequestKind) : 'other'
}

/** A small seeded generator (mulberry32): the same seed, the same sequence. */
export function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** A random step among those that make sense for `processes` processes. */
export function randomStep(next: () => number, processes: number): Step {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T
  const process = Math.floor(next() * processes)
  const flag = next() < 0.5
  const steps: Step[] = [
    { kind: 'type', process },
    { kind: 'type', process },
    { kind: 'feishu', process },
    { kind: 'feishu', process },
    { kind: 'reload', process, lateUse: flag },
    { kind: 'reloadInClear', process },
    { kind: 'clear', process },
    { kind: 'resume', process, into: (process + 1) % processes },
    { kind: 'exit', process },
    { kind: 'open', into: process },
    { kind: 'openWithoutMod', into: process },
    { kind: 'reloadLateHook', process },
    { kind: 'reloadMissClear', process },
    { kind: 'stateFails', process },
    { kind: 'pause', process },
    { kind: 'continue', process },
    { kind: 'sleep', ms: pick([60_000, 3_600_000]), timersCountSleep: flag },
    { kind: 'off', process, leaveLost: next() < 0.25 },
    { kind: 'on', process },
    { kind: 'skew', ms: pick([-3_600_000, -60_000, 60_000, 3_600_000]) },
    { kind: 'restart', keep: next() < 0.75 },
    { kind: 'reboot' },
    { kind: 'withdraw' },
    { kind: 'lose', process, request: pick(LOSABLE) },
    { kind: 'wait', ms: pick([0, 200, 500, 1500, 30_000, 120_000]) },
    { kind: 'wait', ms: pick([0, 200, 500]) },
  ]
  return pick(steps)
}

/** A step as `kind(field, …)`: processes as p0, p1, …, other fields as name=value. */
export function describe(step: Step): string {
  const fields = Object.entries(step).filter(([name]) => name !== 'kind')
  return `${step.kind}(${fields.map(([name, value]) => describeField(name, value)).join(', ')})`
}

function describeField(name: string, value: unknown): string {
  return name === 'process' || name === 'into' ? `p${String(value)}` : `${name}=${String(value)}`
}

/** A time the bridge was down, restarting. */
interface Down {
  readonly from: number
  readonly until: number
}

/** One world: two processes on session s-1 (p0 opened first, p1 a second later), the bridge, the clock. */
export class World {
  readonly clock = new FakeClock()
  /** The process that has each pid now, as the bridge reads its start: after a reboot, other programs have them. */
  readonly starts = new Map<number, string>()
  readonly bridge: ReferenceBridge
  readonly failures: Failure[] = []
  /**
   * What the invariants let pass because docs/limits.md says the design cannot help it: a process whose newest load
   * came after an older one but with a smaller load order (its `$.state` was empty and the clock went back), which the
   * bridge answers `replaced` (limits item 6).
   */
  readonly excused: string[] = []
  private readonly processes: Process[] = []
  /** When each process was last used on each session, on the true clock: `${pid} ${session}` → time. */
  private readonly uses = new Map<string, number>()
  private readonly holders = new Map<string, Holding>()
  /** When something last re-decided each session's holder (see invariant 1), or `*` for every session. */
  private readonly redecided = new Map<string, number>()
  /** Each message from Feishu (its first id, which is also its text) → the session it was sent to. */
  private readonly commands = new Map<string, string>()
  /** Messages the bridge took back (their first id) → the attempt it took back: it never runs, nor is queued again. */
  private readonly withdrawn = new Map<string, string>()
  /** Commands queued before a restart that lost the store: the bridge lost them, not the mod. */
  private readonly forgotten = new Set<string>()
  /** Registrations the bridge took, counted; how many it had taken when it last lost its store; each process's last. */
  private registrations = 0
  private lostAt = Number.NEGATIVE_INFINITY
  private readonly registered = new Map<number, number>()
  private sessions = 1
  private loads = 0
  private texts = 0
  /** How far the machine's clock is off the true one. */
  private skew = 0
  /** The bridge refuses connections until then (it is restarting). */
  private downUntil = 0
  /** When the bridge was down, restarting. */
  private readonly downs: Down[] = []
  /** When the clocks were set back, and when the bridge lost its store. */
  private readonly setBacks: number[] = []
  /** When the clocks jumped, and by how much. */
  private readonly jumps: { readonly at: number; readonly ms: number }[] = []
  /** Sleeps whose time asleep the timers did not count: a timer due during one fires that much later. */
  private readonly timersHeld: { readonly at: number; readonly ms: number }[] = []
  private readonly losses: number[] = []
  /** Each message that entered a session (its text, which is its first id), and the session it entered. */
  private readonly ranOn: { readonly text: string; readonly session: string }[] = []
  /** Uses only an old load's prompt hook heard, still running after a reload. */
  private readonly lateUses: { readonly pid: number; readonly at: number }[] = []

  constructor() {
    this.bridge = referenceBridge(this.clock, {
      startOf: (pid) => this.starts.get(pid),
      // Claude Code's record of the process names the session it is on (measured with the mod off, probe6).
      sessionOf: (_configDir, pid) =>
        this.processes.find((each) => each.pid === pid && !each.gone)?.session ?? UNREADABLE,
      // Every process keeps its record in the one config dir the mod was installed into, which the bridge reads only
      // if it knows of it (protocol rules 1, 18).
      recordedOn: (configDirs, session) =>
        configDirs.has(IDENTITY.configDir) &&
        this.processes.some((each) => !each.gone && each.session === session && each.off !== false),
      installedIn: [IDENTITY.configDir],
      now: () => this.clock.now + this.skew,
    })
  }

  async begin(): Promise<void> {
    await this.openProcess('s-1', true)
    await this.clock.advance(1000)
    await this.openProcess('s-1', true)
    await this.clock.advance(1000)
  }

  async step(step: Step): Promise<void> {
    const process = 'process' in step ? this.processes[step.process] : undefined
    if (process?.gone === true) return
    await this.apply(step, process)
    await this.clock.advance(STEP_MS)
  }

  /** Lets everything settle, then watches a quiet half hour, and checks invariants 2 to 5. */
  async finish(): Promise<void> {
    await this.clock.advance(SETTLE_MS)
    const registrations = this.bridge.registrations.length
    const before = this.requestsByInstance()
    await this.clock.advance(QUIET_MS)
    const after = this.requestsByInstance()
    this.checkQuiet(registrations, before, after)
    this.checkAlive(before, after)
    this.checkCommands()
    this.checkOrder()
    this.checkHolders()
    this.checkProtocol()
  }

  // --- steps ---------------------------------------------------------------------------------------------------------

  private async apply(step: Step, process: Process | undefined): Promise<void> {
    if (process === undefined) await this.applyToWorld(step)
    else await this.applyTo(step, process)
  }

  private async applyToWorld(step: Step): Promise<void> {
    switch (step.kind) {
      case 'wait':
        await this.clock.advance(step.ms)
        return
      case 'sleep':
        if (!step.timersCountSleep) this.timersHeld.push({ at: this.clock.now, ms: step.ms })
        await this.clock.sleep(step.ms, step.timersCountSleep)
        return
      case 'skew':
        this.skew += step.ms
        this.jumps.push({ at: this.clock.now, ms: step.ms })
        if (step.ms < 0) this.setBacks.push(this.clock.now)
        return
      case 'withdraw':
        this.withdraw()
        return
      default:
        await this.changeWorld(step)
    }
  }

  /** The bridge, the computer, a new terminal. */
  private async changeWorld(step: Step): Promise<void> {
    switch (step.kind) {
      case 'restart':
        this.restart(step.keep)
        return
      case 'reboot':
        this.reboot()
        return
      case 'open':
        await this.openProcess(this.processes[step.into]?.session ?? 's-1', true)
        return
      case 'openWithoutMod':
        await this.openProcess(this.processes[step.into]?.session ?? 's-1', false)
        return
      default:
    }
  }

  private async applyTo(step: Step, process: Process): Promise<void> {
    switch (step.kind) {
      case 'feishu':
        this.enqueue(process.session)
        return
      case 'exit':
        this.exit(process)
        return
      case 'lose':
        process.lose.add(step.request)
        return
      case 'pause':
        process.paused = true
        return
      case 'continue':
        this.continue(process)
        return
      case 'stateFails':
        process.stateFails = true
        return
      default:
        // The person and Claude Code act only in a process that runs.
        if (!process.paused) await this.act(step, process)
    }
  }

  private async act(step: Step, process: Process): Promise<void> {
    switch (step.kind) {
      case 'type':
        await this.type(process)
        return
      case 'clear':
        await this.move(process, this.newSession(), 'clear')
        return
      case 'resume':
        await this.resume(process, this.processes[step.into])
        return
      case 'off':
        await this.turnOff(process, step.leaveLost)
        return
      case 'on':
        this.turnOn(process)
        return
      default:
        await this.reloadBy(step, process)
    }
  }

  /**
   * The mod's files change: a new load in the process, and what its old load still does. The reload is a command
   * (/reload-plugins), whose prompt id the new load's first hook finds.
   */
  private async reloadBy(step: Step, process: Process): Promise<void> {
    if (process.off === false) process.prompted = true
    switch (step.kind) {
      case 'reload':
        await this.reload(process, step.lateUse)
        return
      case 'reloadInClear':
        await this.reloadInClear(process)
        return
      case 'reloadLateHook':
        await this.reloadLateHook(process)
        return
      case 'reloadMissClear':
        await this.reloadMissClear(process)
        return
      default:
    }
  }

  /** A prompt typed: a use of the process, which its mod hears only when it is on. */
  private async type(process: Process): Promise<void> {
    if (process.off !== false) return
    process.prompted = true
    this.used(process, process.session)
    await this.current(process).instance.promptSubmitted({ kind: 'composer' })
  }

  private newSession(): string {
    this.sessions += 1
    return `s-${String(this.sessions)}`
  }

  private async resume(process: Process, into: Process | undefined): Promise<void> {
    if (into === undefined || into.session === process.session) return
    await this.move(process, into.session, 'resume')
  }

  private async move(process: Process, to: string, reason: 'clear' | 'resume'): Promise<void> {
    const from = process.session
    this.moveTo(process, to)
    if (process.off !== false) return
    const instance = this.current(process).instance
    await instance.sessionEnded(reason, from)
    instance.sessionBound({ id: to })
  }

  /**
   * The process is on `to` now: a use of it there, and what Claude Code kept for it is gone. With its mod off, the use
   * goes unheard: turned on there, the mod takes the process's start for when it opened the session, unless the bridge
   * still keeps the member there, with the time it had (the session the mod was turned off on).
   */
  private moveTo(process: Process, to: string): void {
    this.redecide(process.session)
    process.session = to
    process.kept = undefined
    process.prompted = false
    if (process.off === false) this.used(process, to)
    else if (to !== process.offFrom) this.uses.set(`${String(process.pid)} ${to}`, process.openedAt)
  }

  private exit(process: Process): void {
    process.gone = true
    this.starts.delete(process.pid)
    this.redecide(process.session)
    this.continue(process)
  }

  private continue(process: Process): void {
    process.paused = false
    for (const resolve of process.waiting.splice(0)) resolve()
  }

  /**
   * The mod off: its load says so (an event now; a `leave` once ownership is redone) and is unloaded. `leaveLost`: that
   * request never reaches the bridge, and the load is gone before it could try again (measured: an unloaded load's
   * requests are cut and its timers never fire).
   */
  private async turnOff(process: Process, leaveLost: boolean): Promise<void> {
    if (process.off !== false) return
    process.off = { told: false }
    process.offFrom = process.session
    const load = this.current(process)
    if (leaveLost) {
      process.drop.add('events')
      process.drop.add('leave')
    }
    await load.instance.sessionEnded('unload', process.session)
    load.dead = true
    // Told only when the bridge took the leave: a bridge restarting at that moment never hears of it either.
    if (!this.bridge.of('leave').some((entry) => this.leaveOf(entry.body, load.instanceId))) return
    process.off = { told: true }
    this.redecide(process.session)
  }

  private leaveOf(body: unknown, instanceId: string): boolean {
    const leave = body as { instanceId: string; taken: boolean }
    return leave.instanceId === instanceId && leave.taken
  }

  /**
   * The mod back on: a new load, which is not a use of the process. Turning it on is a command (/reload-plugins, which
   * the /plugin menu runs too, measured), so its first hook finds a prompt id: the load is never taken for the process
   * entering the session, wherever it came.
   */
  private turnOn(process: Process): void {
    if (process.off === false) return
    process.off = false
    process.prompted = true
    process.onAt = this.clock.now
    this.redecide(process.session)
    this.load(process).instance.start()
  }

  private restart(keep: boolean): void {
    if (keep) this.bridge.restart()
    else {
      this.bridge.forget()
      for (const id of this.commands.keys()) this.forgotten.add(id)
      this.redecided.set('*', this.clock.now)
      this.lostAt = this.registrations
      this.losses.push(this.clock.now)
    }
    this.downUntil = this.clock.now + RESTART_MS
    this.downs.push({ from: this.clock.now, until: this.downUntil })
  }

  /** Every process is gone, and other programs get their pids, so a bridge that looks at pids alone finds them running. */
  private reboot(): void {
    for (const process of this.processes) {
      process.gone = true
      this.redecide(process.session)
      this.continue(process)
      this.starts.set(process.pid, `another program ${String(process.pid)}`)
    }
    this.restart(true)
  }

  private enqueue(session: string): void {
    this.texts += 1
    const id = `c-${String(this.texts)}`
    this.commands.set(id, session)
    this.bridge.enqueue(session, { kind: 'submit', id, text: id })
  }

  /** The bridge takes back the newest message whose latest attempt nobody confirmed yet, if there is one. */
  private withdraw(): void {
    for (const key of [...this.commands.keys()].reverse()) {
      const latest = this.bridge.latestOf(key) ?? key
      if (!this.bridge.withdraw(latest)) continue
      this.withdrawn.set(key, latest)
      return
    }
  }

  /** A terminal opens `session`, with the mod on or off. Opening it is a use of the process there. */
  private async openProcess(session: string, mod: boolean): Promise<void> {
    const pid = 100 * (this.processes.length + 1)
    const process: Process = {
      pid,
      startedAt: this.clock.now + this.skew,
      openedAt: this.clock.now,
      offFrom: undefined,
      prompted: false,
      hiccups: [],
      loads: [],
      session,
      kept: undefined,
      stateFails: false,
      gone: false,
      paused: false,
      off: mod ? false : { told: true },
      lose: new Set(),
      drop: new Set(),
      waiting: [],
    }
    this.processes.push(process)
    this.starts.set(pid, `start ${String(pid)}`)
    this.used(process, session)
    if (mod) this.load(process).instance.start()
    await this.clock.advance(0)
  }

  /**
   * A new load of the mod in the process; the old one stops as it begins. `lateUse`: the person typed 20 ms before, and
   * what the old load sent about it may be cut.
   */
  private async reload(process: Process, lateUse: boolean): Promise<void> {
    if (process.off !== false) return
    if (lateUse) {
      this.clock.now += 20
      this.used(process, process.session)
      await this.current(process).instance.promptSubmitted({ kind: 'composer' })
    }
    this.load(process).instance.start()
  }

  /** The new load registers; then the old load's hook still in flight handles a /clear, and the new load hears it too. */
  private async reloadInClear(process: Process): Promise<void> {
    if (process.off !== false) return
    const old = this.current(process)
    const fresh = this.load(process)
    fresh.instance.start()
    await this.clock.advance(0)
    const from = process.session
    const to = this.newSession()
    this.moveTo(process, to)
    await this.hook(old, async () => {
      await old.instance.sessionEnded('clear', from)
      old.instance.sessionBound({ id: to })
    })
    await fresh.instance.sessionEnded('clear', from)
    fresh.instance.sessionBound({ id: to })
  }

  /** The new load registers; then the old load's prompt.submit hook, still running, ends: a use of the process. */
  private async reloadLateHook(process: Process): Promise<void> {
    if (process.off !== false) return
    const old = this.current(process)
    const fresh = this.load(process)
    fresh.instance.start()
    await this.clock.advance(0)
    this.used(process, process.session)
    this.lateUses.push({ pid: process.pid, at: this.clock.now })
    await this.hook(old, () => old.instance.promptSubmitted({ kind: 'composer' }))
  }

  /** The new load starts on the session it read; a /clear then reaches only the old load, which is retired. */
  private async reloadMissClear(process: Process): Promise<void> {
    if (process.off !== false) return
    const old = this.current(process)
    const fresh = this.load(process)
    const from = process.session
    this.moveTo(process, this.newSession())
    await this.hook(old, async () => {
      await old.instance.sessionEnded('clear', from)
      old.instance.sessionBound({ id: process.session })
    })
    fresh.instance.start()
  }

  /** A hook running in `load`: what it awaits gets done, though the load is dead. */
  private async hook(load: Load, run: () => Promise<void>): Promise<void> {
    load.inHook += 1
    try {
      await run()
    } finally {
      load.inHook -= 1
    }
  }

  private load(process: Process): Load {
    this.loads += 1
    const instanceId = `i-${String(process.pid)}-${String(this.loads)}`
    const host = new FakeHost(this.clock)
    host.now = () => this.clock.now + this.skew
    host.submit = (text) => this.submitSlowly(process, host, text)
    host.sessionId = () => this.readSession(process, instanceId)
    host.kept = () => this.readKept(process, instanceId)
    host.keep = (value) => this.writeKept(process, instanceId, value)
    const identity = {
      ...IDENTITY,
      pid: process.pid,
      instanceId,
      loadedAt: host.now(),
      startedAt: process.startedAt,
      enteredNow: !process.prompted,
    }
    const client = new BridgeClient(this.transport(process, instanceId), 'tok')
    // Measured: an old load's work outside hooks stops in the very ms the new one begins.
    for (const old of process.loads) old.dead = true
    const load: Load = {
      instance: new Instance(host, client, identity, process.session),
      host,
      instanceId,
      dead: false,
      inHook: 0,
      loadedAt: identity.loadedAt,
    }
    process.loads.push(load)
    return load
  }

  /** The session the process is on, as one of its loads reads it. */
  private async readSession(process: Process, instanceId: string): Promise<string | undefined> {
    await Promise.resolve()
    await this.running(process)
    return process.gone || this.isDead(process, instanceId) ? undefined : process.session
  }

  /** What Claude Code keeps for the process, read by one of its loads: refused once that load is gone. */
  private async readKept(process: Process, instanceId: string): Promise<Kept | undefined> {
    const load = process.loads.find((each) => each.instanceId === instanceId)
    try {
      await this.stateCall(process, instanceId)
    } catch (error) {
      if (load !== undefined) load.missedPrevious ??= true
      throw error
    }
    if (load !== undefined) load.missedPrevious ??= process.kept === undefined
    return process.kept
  }

  private async writeKept(process: Process, instanceId: string, value: Kept): Promise<void> {
    await this.stateCall(process, instanceId)
    process.kept = value
  }

  /** A call to `$.state` takes a turn of the host, waits while the process is paused, and may fail. */
  private async stateCall(process: Process, instanceId: string): Promise<void> {
    await Promise.resolve()
    await this.running(process)
    if (process.gone || this.isDead(process, instanceId)) throw new Error('the plugin was unloaded')
    if (!process.stateFails) return
    process.stateFails = false
    process.hiccups.push(this.clock.now)
    throw new Error('the state is not available')
  }

  /** A submit enters the session after SUBMIT_MS of the process running. */
  private async submitSlowly(process: Process, host: FakeHost, text: string): Promise<{ entered: true }> {
    await this.running(process)
    host.submitted.push(text)
    process.prompted = true
    this.ranOn.push({ text, session: process.session })
    await this.wire(SUBMIT_MS)
    await this.running(process)
    return { entered: true }
  }

  private current(process: Process): Load {
    const load = process.loads.at(-1)
    if (load === undefined) throw new Error('a process without a load')
    return load
  }

  private transport(process: Process, instanceId: string): Transport {
    return async (request) => this.carry(process, instanceId, request)
  }

  /**
   * One request of one load: it waits while the process is paused, is refused once its process or its load is gone or
   * while the bridge restarts, and its answer is lost when asked to.
   */
  private async carry(process: Process, instanceId: string, request: HttpRequest): Promise<HttpAnswer> {
    await this.running(process)
    const live = (): boolean => !process.gone && !this.isDead(process, instanceId)
    const kind = kindOf(request.path)
    if (!live() || this.clock.now < this.downUntil || process.drop.delete(kind)) throw new Error('connect ECONNREFUSED')
    if (kind === 'start' || kind === 'done') await this.wire(kind === 'start' ? START_MS : DONE_MS)
    const answer = await this.bridge.transport(request)
    this.answered(process, kind)
    await this.running(process)
    if (process.lose.delete(kind)) {
      process.hiccups.push(this.clock.now)
      throw new Error('socket hang up')
    }
    if (!live()) throw new Error('socket hang up')
    return answer
  }

  /** The bridge answered a request of the process: invariant 1 looks at the holders again. */
  private answered(process: Process, kind: RequestKind): void {
    if (kind === 'register') this.registered.set(process.pid, ++this.registrations)
    this.noteHolders()
  }

  private running(process: Process): Promise<void> {
    if (!process.paused) return Promise.resolve()
    return new Promise((resolve) => {
      process.waiting.push(resolve)
    })
  }

  private isDead(process: Process, instanceId: string): boolean {
    const load = process.loads.find((each) => each.instanceId === instanceId)
    return load?.dead === true && load.inHook === 0
  }

  private wire(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.clock.after(ms, resolve)
    })
  }

  private used(process: Process, session: string): void {
    this.uses.set(`${String(process.pid)} ${session}`, this.clock.now)
  }

  private redecide(session: string): void {
    this.redecided.set(session, this.clock.now)
  }

  // --- who should hold -----------------------------------------------------------------------------------------------

  /** Whether the bridge may count `process` for `session`: alive, there, and its mod on or turned off unheard. */
  private eligible(process: Process, session: string): boolean {
    return !process.gone && process.session === session && (process.off === false || !process.off.told)
  }

  private lastUse(process: Process, session: string): number {
    return this.uses.get(`${String(process.pid)} ${session}`) ?? Number.NEGATIVE_INFINITY
  }

  /** The eligible processes on `session` used last (more than one on a tie), among those `among` admits. */
  private expected(session: string, among: (process: Process) => boolean = () => true): Process[] {
    const eligible = this.processes.filter((process) => this.eligible(process, session) && among(process))
    const last = Math.max(...eligible.map((process) => this.lastUse(process, session)))
    return eligible.filter((process) => this.lastUse(process, session) === last)
  }

  // --- invariant 1 ---------------------------------------------------------------------------------------------------

  /** After every request the bridge answered: has any session's holder changed, and was that allowed? */
  private noteHolders(): void {
    for (const session of this.sessionIds()) {
      const instanceId = this.bridge.instanceOf(session)
      const pid = instanceId === undefined ? undefined : this.pidOf(instanceId)
      if (pid === undefined) continue
      const before = this.holders.get(session)
      if (before?.pid === pid) continue
      if (before !== undefined && !this.mayChange(session, before, pid)) {
        this.fail(1, `${session}: ${this.name(pid)} took it from ${this.name(before.pid)} with no reason to`)
      }
      this.holders.set(session, { pid, since: this.clock.now })
    }
  }

  /**
   * A use of the taker since the holder took it, or something that re-decides it with the taker used last. After the
   * bridge lost its store, each process that registers again re-decides it among those that did (it knows no others).
   */
  private mayChange(session: string, before: Holding, pid: number): boolean {
    const taker = this.processes.find((process) => process.pid === pid)
    if (taker === undefined) return false
    if (this.lastUse(taker, session) >= before.since || this.redecidedFor(taker, session, before)) return true
    if (this.heldUp(taker, session, before) || this.reordered(taker, before.pid, session)) return true
    if (this.holderLate(session, before) || this.chosenWhileLate(taker, session, before)) return true
    return this.onAcrossSetBack(taker, before.pid, session) || this.redecidedExcused(session, taker, before)
  }

  /**
   * Something re-decided the session since the holder took it (or the bridge, having lost its store, re-decides it as
   * each process registers again, the taker among them), and the bridge chose a holder that invariant 5 lets pass by a
   * known limit (`excusedHolder`): the re-decision went by what the bridge knew.
   */
  private redecidedExcused(session: string, taker: Process, before: Holding): boolean {
    const redecided = Math.max(this.redecided.get(session) ?? -1, this.redecided.get('*') ?? -1)
    const lost = this.losses.at(-1)
    const reregistering = lost !== undefined && before.since >= lost && this.registeredSinceLoss(taker)
    if (redecided < before.since && !reregistering) return false
    return this.excusedHolder(session, this.bridge.instanceOf(session), this.expected(session))
  }

  /**
   * Whether `taker` holds by its mod turned on after the last use of process `otherPid`, compared by its process start
   * (limits item 7), read before a clock set back that came before that use: the start is the later time (limits item
   * 10). Noted in `excused`.
   */
  private onAcrossSetBack(taker: Process, otherPid: number, session: string): boolean {
    const other = this.processes.find((each) => each.pid === otherPid)
    if (other === undefined || taker.onAt === undefined) return false
    const used = this.lastUse(other, session)
    if (this.lastUse(taker, session) !== taker.openedAt || taker.onAt < used) return false
    if (!this.setBacks.some((at) => at >= taker.openedAt && at <= used)) return false
    const note = `${session}: ${this.name(taker.pid)}, its mod turned on, compares by its process start, from before a clock set back, with ${this.name(other.pid)} used later (limits item 10)`
    if (!this.excused.includes(note)) this.excused.push(note)
    return true
  }

  /**
   * Something re-decided the session since the holder took it while the last use of the process used last was still
   * to be reported (limits item 3): the bridge chose the taker by the uses it knew, and the late report takes it back.
   * Noted in `excused`.
   */
  private chosenWhileLate(taker: Process, session: string, before: Holding): boolean {
    const redecided = Math.max(this.redecided.get(session) ?? -1, this.redecided.get('*') ?? -1)
    if (redecided < before.since) return false
    const late = this.expected(session).filter((process) => this.clock.now < (this.delayedUntil(process, session) ?? 0))
    if (late.length === 0 || !this.expected(session, (process) => !late.includes(process)).includes(taker)) return false
    const names = late.map((process) => this.name(process.pid)).join(', ')
    const note = `${session}: ${this.name(taker.pid)} was chosen by the uses the bridge knew, ${names}'s last use still to be reported (limits item 3)`
    if (!this.excused.includes(note)) this.excused.push(note)
    return true
  }

  /**
   * The holder's last use is still to be reported (limits item 3: made while the bridge was down, or heard only by an old
   * load's prompt hook): until it comes, the bridge decides by the uses it knows, and another process may take the
   * session meanwhile. Noted in `excused`.
   */
  private holderLate(session: string, before: Holding): boolean {
    const holder = this.processes.find((each) => each.pid === before.pid)
    const until = holder === undefined ? undefined : this.delayedUntil(holder, session)
    if (until === undefined || this.clock.now >= until) return false
    const note = `${session}: ${this.name(before.pid)}'s last use was reported late, and until it came the bridge went by the uses it knew (limits item 3)`
    if (!this.excused.includes(note)) this.excused.push(note)
    return true
  }

  /**
   * The process's last use was reported late (delayedUntil), and the clock jumped by more than USE_ON_THE_SPOT_MS
   * before the report came: the bridge cannot take it for a use on the spot, and compares the time reported (limits
   * item 3). Noted in `excused`.
   */
  private jumpedBeforeReport(process: Process, session: string): boolean {
    const used = this.lastUse(process, session)
    const until = this.delayedUntil(process, session)
    if (until === undefined) return false
    const jumped = this.jumps.some(
      (jump) => jump.at >= used && jump.at <= until && Math.abs(jump.ms) > USE_ON_THE_SPOT_MS,
    )
    if (!jumped) return false
    const note = `${session}: ${this.name(process.pid)}'s use was reported late, and the clock jumped before it came: compared by the time reported (limits item 3)`
    if (!this.excused.includes(note)) this.excused.push(note)
    return true
  }

  /** Something re-decided the session since the holder took it, with the taker used last (of those the bridge knows). */
  private redecidedFor(taker: Process, session: string, before: Holding): boolean {
    const redecided = Math.max(this.redecided.get(session) ?? -1, this.redecided.get('*') ?? -1)
    if (redecided >= before.since && this.expected(session).includes(taker)) return true
    const present = (process: Process): boolean => this.registeredSinceLoss(process)
    return present(taker) && this.expected(session, present).includes(taker)
  }

  /**
   * The taker's last use was reported late (limits item 3: made while the bridge was down, or heard only by an old load's
   * prompt hook), and the other process took the session after it, before that report could come: the one that came
   * last takes the session. Noted in `excused`.
   */
  private heldUp(taker: Process, session: string, before: Holding): boolean {
    const used = this.lastUse(taker, session)
    const until = this.delayedUntil(taker, session)
    if (until === undefined || before.since < used || before.since >= until) return false
    const note = `${session}: ${this.name(taker.pid)}, whose use was reported late, took it by arriving last (limits item 3)`
    if (!this.excused.includes(note)) this.excused.push(note)
    return true
  }

  /**
   * Whether `newer` (by pid) was used after `older` but the bridge, having lost its store since `older` was used, compares
   * their reported times, which a clock set back between the two uses puts the other way round (limits item 2). Noted in
   * `excused`.
   */
  private reordered(older: Process, newerPid: number, session: string): boolean {
    const newer = this.processes.find((each) => each.pid === newerPid)
    if (newer === undefined) return false
    const [first, second] = [this.lastUse(older, session), this.lastUse(newer, session)]
    if (second <= first || !this.losses.some((at) => at >= first)) return false
    if (!this.setBacks.some((at) => at >= first && at <= second)) return false
    const note = `${session}: ${this.name(older.pid)} holds over ${this.name(newer.pid)}, used later, by times a clock set back reordered after the bridge lost its store (limits item 2)`
    if (!this.excused.includes(note)) this.excused.push(note)
    return true
  }

  /**
   * Until when the report of the process's last use on the session may come: after the bridge is back, when it was made
   * while the bridge was down; LATE_HOOK_MS after it, when only an old load's prompt hook heard it; either way later by
   * each sleep meanwhile that the timers did not count (the retry, or the new load's look, waits that much longer), and
   * by a round when a read of what Claude Code keeps failed or an answer was lost meanwhile. Undefined when it was not
   * late.
   */
  private delayedUntil(process: Process, session: string): number | undefined {
    const used = this.lastUse(process, session)
    const down = this.downs.find((each) => used >= each.from && used < each.until)
    let until: number
    if (down !== undefined) until = down.until + HELD_UP_MS
    else if (this.lateUses.some((each) => each.pid === process.pid && each.at === used))
      until = used + LATE_HOOK_MS + LATE_REPORT_MS
    else return undefined
    for (const held of this.timersHeld) if (held.at >= used && held.at < until) until += held.ms
    // A failed read of what Claude Code keeps, or a lost answer, meanwhile: the use waits for the next round.
    if (process.hiccups.some((at) => at >= used && at < until)) until += ROUND_MS
    return until
  }

  private registeredSinceLoss(process: Process): boolean {
    return (this.registered.get(process.pid) ?? Number.NEGATIVE_INFINITY) > this.lostAt
  }

  private name(pid: number): string {
    return `p${String(pid / 100 - 1)}`
  }

  private sessionIds(): Set<string> {
    return new Set(this.bridge.registrations.map((registration) => registration.sessionId))
  }

  private pidOf(instanceId: string): number | undefined {
    return this.bridge.registrations.find((registration) => registration.instanceId === instanceId)?.pid
  }

  // --- invariants 2 to 5 ---------------------------------------------------------------------------------------------

  private requestsByInstance(): Map<string, number> {
    const counts = new Map<string, number>()
    for (const entry of this.bridge.log) {
      const instanceId = (entry.body as { instanceId?: unknown } | undefined)?.instanceId
      if (typeof instanceId === 'string' && entry.what === 'poll') {
        counts.set(instanceId, (counts.get(instanceId) ?? 0) + 1)
      }
    }
    return counts
  }

  private checkQuiet(registrations: number, before: Map<string, number>, after: Map<string, number>): void {
    if (this.bridge.registrations.length !== registrations) {
      this.fail(3, `${String(this.bridge.registrations.length - registrations)} registrations in a quiet half hour`)
    }
    const most = QUIET_MS / POLL_HOLD_MS + 5
    for (const [instanceId, count] of after) {
      const made = count - (before.get(instanceId) ?? 0)
      if (made > most) this.fail(3, `${instanceId} sent ${String(made)} polls in a quiet half hour`)
    }
  }

  private checkAlive(before: Map<string, number>, after: Map<string, number>): void {
    for (const process of this.processes) {
      if (process.gone || process.paused || process.off !== false) continue
      const newest = this.current(process).instanceId
      if ((after.get(newest) ?? 0) === (before.get(newest) ?? 0) && !this.blocked(process)) {
        this.fail(4, `${this.name(process.pid)} is alive and its newest load (${newest}) sends nothing`)
      }
    }
  }

  /** How often each message entered a session, whichever attempt carried it (a message's text is its first id). */
  private runs(): Map<string, number> {
    const runs = new Map<string, number>()
    for (const process of this.processes) {
      for (const load of process.loads)
        for (const text of load.host.submitted) runs.set(text, (runs.get(text) ?? 0) + 1)
    }
    return runs
  }

  private checkCommands(): void {
    const runs = this.runs()
    for (const { text, session } of this.ranOn) {
      const sent = this.commands.get(text)
      if (sent !== session) this.fail(2, `${text} ran on ${session}, sent to ${String(sent)}`)
    }
    this.checkWithdrawn(runs)
    for (const [id, session] of this.commands) {
      if ((runs.get(id) ?? 0) > 1) this.fail(2, `${id} ran ${String(runs.get(id))} times`)
      if (!this.settled(id)) {
        const latest = this.bridge.latestOf(id) ?? id
        this.fail(
          2,
          `${latest} is ${String(this.bridge.stateOf(latest))} at the bridge, and will never run (queued on ${session})`,
        )
      }
    }
  }

  /**
   * Invariant 7: on each session, a message enters after every message sent before it that entered, unless the attempt
   * of the earlier one that entered was queued only after the later one was confirmed (see invariant 7 above).
   */
  private checkOrder(): void {
    const entered = new Map<string, string[]>()
    for (const { text, session } of this.ranOn) entered.set(session, [...(entered.get(session) ?? []), text])
    for (const [session, texts] of entered) {
      texts.forEach((text, index) => {
        const overtaken = texts.slice(0, index).find((before) => this.sentAfter(before, text))
        if (overtaken === undefined || this.forgotten.has(text) || this.forgotten.has(overtaken)) return
        if (!this.queuedAgainAfter(text, overtaken)) {
          this.fail(7, `${text} entered ${session} after ${overtaken}, sent after it`)
          return
        }
        const note = `${session}: ${text} entered after ${overtaken}, sent after it, queued again after ${overtaken} was confirmed (limits item 9)`
        if (!this.excused.includes(note)) this.excused.push(note)
      })
    }
  }

  /** Whether message `later` was sent after message `earlier` (a message's text is its first id, `c-<n>`). */
  private sentAfter(later: string, earlier: string): boolean {
    return Number(later.slice(2)) > Number(earlier.slice(2))
  }

  /** Whether message `key` was queued again after an attempt at message `other` was confirmed. */
  private queuedAgainAfter(key: string, other: string): boolean {
    const keyOf = (id: unknown): string => String(id).split('~')[0] ?? ''
    const confirmed = this.bridge.log.findIndex(
      (entry) =>
        entry.what === 'start' &&
        (entry.body as { decision: string }).decision === 'execute' &&
        keyOf((entry.body as { commandId: string }).commandId) === other,
    )
    return this.bridge.log.some(
      (entry, index) =>
        index > confirmed && entry.what === 'requeue' && keyOf((entry.body as { from: string }).from) === key,
    )
  }

  /** A message the bridge took back never ran, and was not queued again (unless the bridge lost its store since). */
  private checkWithdrawn(runs: ReadonlyMap<string, number>): void {
    for (const [key, attempt] of this.withdrawn) {
      if (this.forgotten.has(key)) continue
      if ((runs.get(key) ?? 0) > 0) this.fail(2, `${key} was withdrawn as ${attempt}, and ran`)
      const latest = this.bridge.latestOf(key)
      if (latest !== attempt) this.fail(2, `${key} was withdrawn as ${attempt}, and queued again as ${String(latest)}`)
    }
  }

  /**
   * Reported; or queued with nobody working to take it; or unknown; or confirmed by a load that is gone or paused, but
   * not by one whose mod was turned off with the bridge hearing of it: that one never reports, so the bridge must hold
   * it unknown.
   */
  private settled(key: string): boolean {
    if (this.bridge.resultOf(key) !== undefined || this.forgotten.has(key)) return true
    const id = this.bridge.latestOf(key) ?? key
    const state = this.bridge.stateOf(id)
    if (state === 'sent') return this.mayWait(id)
    if (FINAL_UNRUN.has(state)) return true
    const confirmer = this.confirmer(id)
    if (state === 'confirmed' && this.turnedOffTold(confirmer)) return false
    return !this.working(confirmer)
  }

  /** A queued message may wait: rightly (`waitsRightly`), or for a member that cannot say it is gone (`waitsOnMute`). */
  private mayWait(id: string): boolean {
    return this.waitsRightly(this.bridge.sessionOf(id) ?? '') || this.waitsOnMute(id)
  }

  /**
   * Whether the queued command `id` waits for the member the bridge chose on its session, which cannot say it is gone:
   * paused, its mod off unheard (limits item 1), or its newest load shut out (limits item 6). The bridge still counts it
   * there though only terminals with their mod off may be on the session; a real bridge answers such a message within
   * its limit (protocol rule 1). Noted in `excused`.
   */
  private waitsOnMute(id: string): boolean {
    const session = this.bridge.sessionOf(id) ?? ''
    const chosen = this.bridge.chosenOf(session)
    if (chosen === undefined || this.blockedLoad(chosen)) return chosen !== undefined
    if (!this.mute(chosen)) return false
    const note = `${session}: ${id} waits for ${this.name(Number(this.pidOf(chosen)))}, which the bridge counts there and cannot hear from (limits item 1)`
    if (!this.excused.includes(note)) this.excused.push(note)
    return true
  }

  /** A message queued for `session` may wait: nobody working holds it, and it is not stranded. */
  private waitsRightly(session: string): boolean {
    return !this.working(this.bridge.instanceOf(session)) && !this.stranded(session)
  }

  /**
   * Whether only terminals whose mod was turned off, the bridge hearing of it, are on the session: a message for it is
   * not queued for a background resume but answered as not run (protocol rule 1).
   */
  private stranded(session: string): boolean {
    const on = this.processes.filter((each) => !each.gone && each.session === session)
    return on.length > 0 && on.every((each) => each.off !== false && each.off.told)
  }

  /** Whether `instanceId` is a load of a process whose mod was turned off, and the bridge heard of it. */
  private turnedOffTold(instanceId: string | undefined): boolean {
    const process = this.processes.find((each) => each.loads.some((load) => load.instanceId === instanceId))
    return process !== undefined && !process.gone && process.off !== false && process.off.told
  }

  /** Invariant 6: what the reference bridge saw the mod do against the protocol, and the events that went missing. */
  private checkProtocol(): void {
    for (const violation of this.bridge.violations) this.fail(6, violation)
    for (const [instanceId, missing] of this.bridge.gaps)
      this.fail(6, `${instanceId}: ${String(missing)} events missing`)
  }

  /** Whether `instanceId` is the newest load of a live, running process whose mod is on. */
  private working(instanceId: string | undefined): boolean {
    const process = this.processes.find((each) => each.loads.some((load) => load.instanceId === instanceId))
    if (process === undefined || process.gone || process.paused || process.off !== false) return false
    return this.current(process).instanceId === instanceId
  }

  private confirmer(id: string): string | undefined {
    const start = this.bridge.of('start').find((entry) => {
      const body = entry.body as { commandId: string; decision: string }
      return body.commandId === id && body.decision === 'execute'
    })
    return (start?.body as { instanceId?: string } | undefined)?.instanceId
  }

  private checkHolders(): void {
    for (const session of this.sessionIds()) {
      const expected = this.expected(session)
      const holder = this.bridge.instanceOf(session)
      if (this.muteChoice(session, holder)) continue
      if (expected.length === 0) {
        if (holder !== undefined && !this.blockedLoad(holder))
          this.fail(5, `${session} has nobody to run its messages, and is held by ${holder}`)
        continue
      }
      if (expected.some((process) => this.holds(process, holder)) || this.excusedHolder(session, holder, expected))
        continue
      const names = expected.map((process) => `${this.name(process.pid)} (${this.current(process).instanceId})`)
      this.fail(5, `${session} is held by ${String(holder)}, not by ${names.join(' or ')}, used last`)
    }
  }

  /**
   * Whether the session's holder, or the member chosen to hold it while none holds it (after a restart, the one the
   * store kept), is a process that cannot register (paused, or its mod off without the bridge hearing): it cannot say
   * it left, nor take the session.
   */
  private muteChoice(session: string, holder: string | undefined): boolean {
    const chosen = holder ?? this.bridge.chosenOf(session)
    return chosen !== undefined && this.mute(chosen)
  }

  /** Whether a holder other than the one used last is one of the known limits (docs/limits.md). */
  private excusedHolder(session: string, holder: string | undefined, expected: readonly Process[]): boolean {
    // The holder, or the member chosen while none holds (after a restart, the one the store kept), is a process whose
    // newest load is shut out: it cannot say where it went.
    const chosen = holder ?? this.bridge.chosenOf(session)
    if (chosen !== undefined && this.blockedLoad(chosen)) return true
    const other = this.processes.find((each) => holder !== undefined && each.pid === this.pidOf(holder))
    const reordered = (process: Process): boolean => other !== undefined && this.reordered(other, process.pid, session)
    const turnedOn = (process: Process): boolean =>
      other !== undefined && this.onAcrossSetBack(other, process.pid, session)
    return expected.some(
      (process) =>
        this.blocked(process) ||
        this.raced(session, holder, process) ||
        reordered(process) ||
        this.jumpedBeforeReport(process, session) ||
        turnedOn(process),
    )
  }

  /**
   * Whether the holder's process was last used before `process`, but its report was late (heldUp) and came after:
   * the one whose report came last holds (limits item 3). Noted in `excused`.
   */
  private raced(session: string, holder: string | undefined, process: Process): boolean {
    const other = this.processes.find((each) => holder !== undefined && each.pid === this.pidOf(holder))
    if (other === undefined || other === process) return false
    const until = this.delayedUntil(other, session)
    const used = this.lastUse(process, session)
    if (until === undefined || used < this.lastUse(other, session) || used >= until) return false
    const note = `${session}: ${this.name(other.pid)}, whose use was reported late, holds it over ${this.name(process.pid)} (limits item 3)`
    if (!this.excused.includes(note)) this.excused.push(note)
    return true
  }

  /** Whether the load `instanceId` belongs to a process whose newest load is blocked (limits item 6). */
  private blockedLoad(instanceId: string): boolean {
    const process = this.processes.find((each) => each.pid === this.pidOf(instanceId))
    return process !== undefined && this.blocked(process)
  }

  /** Whether the load `instanceId` belongs to a process that cannot register now. */
  private mute(instanceId: string): boolean {
    const pid = this.pidOf(instanceId)
    const process = this.processes.find((each) => each.pid === pid)
    return process !== undefined && !process.gone && (process.paused || process.off !== false)
  }

  /**
   * Whether the process's newest load is shut out by an older one for the reason limits item 6 gives, judged from the
   * world itself: some load of the process could not read the previous load order (its first read failed, or found what
   * Claude Code keeps emptied by a move) while its clock was behind an older load's order, and the newest load came
   * with a smaller order than an older one (it read the shut-out load's, or nothing). Noted in `excused` once.
   */
  private blocked(process: Process): boolean {
    const orders = process.loads.map((load) => this.loadOrder(process, load))
    const newest = orders.at(-1) ?? Number.NEGATIVE_INFINITY
    if (newest === Number.NEGATIVE_INFINITY || newest >= Math.max(...orders.slice(0, -1))) return false
    const cause = process.loads.find(
      (load, index) => load.missedPrevious === true && load.loadedAt < Math.max(...orders.slice(0, index)),
    )
    if (cause === undefined) return false
    const note = `${this.name(process.pid)}: ${cause.instanceId} could not read the previous load order, and its clock was behind it (limits item 6)`
    if (!this.excused.includes(note)) this.excused.push(note)
    return true
  }

  /** The load order a load registered with; minus infinity before it registered. */
  private loadOrder(process: Process, load: Load): number {
    const read = this.bridge.registrations.find(
      (each) => each.pid === process.pid && each.instanceId === load.instanceId,
    )
    return read?.loadSeq ?? Number.NEGATIVE_INFINITY
  }

  /**
   * Whether `holder` is right for `process`, used last: its newest load; or anything while it cannot register (paused,
   * or its mod off without the bridge hearing), since the bridge may never have heard of its last use: invariant 1
   * still keeps the holder from changing for no reason.
   */
  private holds(process: Process, holder: string | undefined): boolean {
    return this.current(process).instanceId === holder || process.paused || process.off !== false
  }

  private fail(invariant: Failure['invariant'], text: string): void {
    if (!this.failures.some((failure) => failure.text === text)) this.failures.push({ invariant, text })
  }
}

/** Plays `steps` in a fresh world; the failures found. */
export async function play(steps: readonly Step[]): Promise<Failure[]> {
  return (await played(steps)).failures
}

/** The world after `steps`, its invariants checked. */
export async function played(steps: readonly Step[]): Promise<World> {
  const world = new World()
  await world.begin()
  for (const step of steps) await world.step(step)
  await world.finish()
  return world
}

/** The steps of seed `seed`: up to three processes, `length` steps. */
export function stepsOf(seed: number, length: number): Step[] {
  const next = random(seed)
  const steps: Step[] = []
  let processes = 2
  for (let i = 0; i < length; i += 1) {
    const step = randomStep(next, processes)
    if (step.kind === 'open' && processes >= 3) continue
    if (step.kind === 'open') processes += 1
    steps.push(step)
  }
  return steps
}

/** The shortest sequence found, by dropping steps one at a time, that still fails `invariant`. */
export async function shrink(steps: readonly Step[], invariant: Failure['invariant']): Promise<Step[]> {
  let shortest = [...steps]
  for (let i = shortest.length - 1; i >= 0; i -= 1) {
    const without = [...shortest.slice(0, i), ...shortest.slice(i + 1)]
    if (!usable(without)) continue
    const failures = await play(without)
    if (failures.some((failure) => failure.invariant === invariant)) shortest = without
  }
  return shortest
}

/** A sequence whose steps name only processes that exist by then. */
export function usable(steps: readonly Step[]): boolean {
  let processes = 2
  for (const step of steps) {
    if (step.kind === 'open') processes += 1
    const named = [
      'process' in step ? step.process : 0,
      step.kind === 'resume' ? step.into : 0,
      step.kind === 'open' ? step.into : 0,
    ]
    if (named.some((index) => index >= processes)) return false
  }
  return true
}

export interface Found {
  readonly seed: number
  readonly failure: Failure
  readonly steps: readonly Step[]
}

/** Runs seeds `from` to `from + count - 1`, sequences of `length` steps; per seed, the first failure of each invariant. */
/** The seeds that broke an invariant; the seeds a known limit excused are added to `excused`. */
export async function explore(from: number, count: number, length: number, excused: number[] = []): Promise<Found[]> {
  const found: Found[] = []
  for (let seed = from; seed < from + count; seed += 1) {
    const steps = stepsOf(seed, length)
    const { failures, excused: notes } = await played(steps)
    if (notes.length > 0) excused.push(seed)
    for (const invariant of INVARIANTS) {
      const failure = failures.find((each) => each.invariant === invariant)
      if (failure !== undefined) found.push({ seed, failure, steps })
    }
  }
  return found
}
