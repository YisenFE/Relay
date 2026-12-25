// The contract of the session endpoints (protocol rules 1 to 18 of @feishu-cc/mod/protocol; spec §7.2 "适配插件的结构和
// 测试", M6 decision ticket 01 item 5): one set of cases, written once and run against each bridge a test can start, each
// a Side. The mod's side is the protocol's requests, sent as an instance would; the person's side is what Feishu does
// (a message queued for a session, a message withdrawn, the takeover set); and what a case reads is said in neutral
// words: where a message stands (State), which instance holds a session (by its poll's answer), which events were
// taken. What depends on processes and Claude Code's records of them is a fake table each Side reads (Processes,
// records), and time is the Side's fake clock (`walk`).
//
// The sides: the reference bridge (packages/mod/e2e/bridge.ts, by the mod's export @feishu-cc/mod/reference-bridge),
// and, from M6 ticket 34, the real bridge with the `claude-code` plugin on fake ports. The cases only the real bridge
// runs (plan M6 item 6: a start's answer lost, a poll's answer lost, a command sent twice, a reconnect, reconciling
// after a restart, a lost store, a command left `sent` while the session is busy, a command left `unknown` by a
// reload, no resume of a blocked session, the messages after a /clear from Feishu going to the new session; and
// what the reference bridge leaves out, spec §7.2 "参考桥接程序") are marked by `Side.real` (ticket 41). What judges the
// mod (`violations`) and the faulty bridge (`faults`) stay the mod's (packages/mod/test/bridge.test.ts).
//
// A known limit: the reference bridge imports the members' logic by the bridge's package name
// (@feishu-cc/bridge/claude-code/members), so in mutator's worker it runs the unmutated copy (CONTRIBUTING.md,
// "Importing another workspace"), and the reference side kills no mutant of members.ts. Those are killed by the tests
// that import it by a relative path: test/claude-code-members.test.ts, the plugin's tests from ticket 25 on, and the
// real side of tickets 34 and 41. For the same reason the reference side's fake ports read as unreadable with the
// UNREADABLE the reference bridge exports: this file's own import by the bridge's package name gets, in the worker, the
// worker's copy of process-start.ts, a symbol the unmutated copy does not know.

import assert from 'node:assert/strict'
import { describe, test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { ProcessStart } from '@feishu-cc/bridge/claude-code/process-start'
import {
  AUTHORIZATION,
  BACKOFF_CAP_MS,
  bearer,
  type Command,
  type CommandResult,
  donePath,
  eventsPath,
  HELLO_PATH,
  leavePath,
  LIVENESS_CHECK_MS,
  POLL_HOLD_MS,
  pollPath,
  PROTOCOL_VERSION,
  type Registration,
  type SessionEvent,
  SESSIONS_PATH,
  startPath,
  type Unfinished,
  USE_ON_THE_SPOT_MS,
} from '@feishu-cc/mod/protocol'
import { ReferenceBridge, UNREADABLE } from '@feishu-cc/mod/reference-bridge'
import { HOLDER_LIMIT_MS } from '../src/core/decide.ts'
import { NOTICE_STATES } from '../src/core/model.ts'
import type { Claimed, Inbound, InboundState } from '../src/host/contract.ts'
import { SILENT_MS } from '../src/plugins/claude-code/poll.ts'
import { WATCH_LIMIT_MS } from '../src/plugins/claude-code/resume.ts'
import { MOD_NAME } from '../src/plugins/claude-code/transcript.ts'
import { UNREGISTERED_MS } from '../src/plugins/claude-code/unregistered.ts'
import { MOD_TOKEN, ROOT, SENDER, type World, world } from './claude-code-world.ts'
import { FAKE_FEISHU_ROOT, fakeService } from './fake-feishu-service.ts'
import { machine } from './fixtures/machine.ts'
import type { Stated } from './fixtures/reached.ts'
import { transcripts } from './fixtures/transcript-files.ts'
import type { Via } from './fixtures/wired.ts'
import { FakeClock, post, until } from './helpers.ts'
import { TopicLinks } from './topic-link.ts'

/**
 * Where a message's attempt stands, in the contract's neutral words: listed to the session's holder (queued, and not
 * confirmed by anyone), confirmed, unknown (its confirmer is gone), done (it has a result), requeued (replaced by a new
 * attempt), rejected (never sent, the person told) or withdrawn by the bridge.
 */
type State = 'listed' | 'confirmed' | 'unknown' | 'done' | 'requeued' | 'rejected' | 'withdrawn'

/** The processes as a Side's bridge reads them: a pid runs unless it is gone; one unreadable is read as neither. */
interface Processes {
  readonly gone: Set<number>
  readonly unreadable: Set<number>
}

/** What the person in Feishu sends a session: a message, a slash command, or an interrupt of the turn running. */
type Queued = Extract<Command, { kind: 'submit' | 'slash' | 'abort' }>

/** A bridge started by a Side, and what a case does and reads through it. */
interface Run {
  /** A request as the mod sends it, with the mod's token or another: the answer's status and text. */
  request(
    path: string,
    body: string,
    token?: 'mod' | 'other',
  ): Promise<{ readonly status: number; readonly text: string }>
  /**
   * A person in Feishu sends `command` to a session, its `id` naming the message: whether it was queued (not
   * rejected).
   */
  queue(sessionId: string, command: Queued): Promise<boolean>
  /** Where the attempt `id` stands; undefined for one the bridge never had. */
  state(id: string): State | undefined
  /** The id of the `n`th attempt at the message queued as `key`. */
  attempt(key: string, n: number): string
  /** The id of the latest attempt at the message queued as `key`. */
  latest(key: string): string | undefined
  /** The session the attempt `id` is queued on, or was run on. */
  sessionOf(id: string): string | undefined
  /** The result of whichever attempt at the message `key` was reported. */
  resultOf(key: string): CommandResult | undefined
  /** The bridge takes back the message of `id` (rule 8): whether it did. */
  withdraw(id: string): Promise<boolean>
  /** Feishu turns the takeover of a session on or off. */
  setTakeover(sessionId: string, takeover: boolean): Promise<void>
  /** The takeover of a session, as the bridge holds it. */
  takeoverOf(sessionId: string): boolean
  /**
   * The `seq` of each activity event the bridge took and applied on the session, in order (rule 3). The cases send them
   * as `activity(seq)`, which says its `seq` in what the session waits for, so that a bridge that tells nobody which
   * events it took shows them in the session's state.
   */
  taken(sessionId: string): number[]
  /** The bridge restarts and keeps its store (rule 18). */
  restart(): Promise<void>
  /** The bridge restarts and has lost its store. */
  forget(): Promise<void>
  /** Time passes on the bridge's clock, and what falls due runs. */
  walk(ms: number): Promise<void>
  readonly processes: Processes
  /** Claude Code's records: the session the record of `configDir` and `pid` names, by `recordKey`. */
  readonly records: Map<string, string>
}

interface Starting {
  /** The takeover of a session nobody set it for (on by default). */
  readonly takeover?: boolean
  /** The config dirs the bridge installed the mod into, whose records it reads (rule 1). */
  readonly installedIn?: readonly string[]
}

/**
 * A real bridge started for a case, and what only the cases it alone runs (ticket 41) do and read: what the person in
 * Feishu would see, in the core's own words, beside the contract's.
 */
interface RealRun extends Run {
  /** The bridge's world: its clock, Claude Code's transcripts and runs of `claude` on the fake machine, its restarts. */
  readonly world: World
  /** The core's services of the bridge running now. */
  core(): Via
  /** The person in Feishu sends `text` in the session's topic as the message `key`: what the entry said. */
  claim(sessionId: string, key: string, text: string): Promise<Claimed>
  /** Each change of the message `key` the core raised, in order: its state, attempt and reason's code. */
  changes(key: string): readonly (readonly [InboundState, number, string | null])[]
}

/** One of the bridges the contract runs against; the real one also runs the cases only it runs (ticket 41). */
type Side =
  | { readonly name: string; readonly real: false; start(t: TestContext, starting?: Starting): Promise<Run> }
  | { readonly name: string; readonly real: true; start(t: TestContext, starting?: Starting): Promise<RealRun> }

const TOKEN = 'mod-token'

/** A config dir no case's bridge installed the mod into. */
const OTHER_CONFIG_DIR = '/u/other'

/** Where the fake clock starts, in ms since the epoch. */
const CLOCK_START = 1_700_000_001_000

function recordKey(configDir: string, pid: number): string {
  return `${configDir} ${String(pid)}`
}

/** Claude Code's record of process `pid` in `configDir` names `sessionId` (rule 1). */
function record(run: Run, configDir: string, pid: number, sessionId: string): void {
  run.records.set(recordKey(configDir, pid), sessionId)
}

/** How the fake process table reads a start (rule 17). */
function fakeStart(processes: Processes, pid: number): ProcessStart {
  if (processes.unreadable.has(pid)) return UNREADABLE
  return processes.gone.has(pid) ? undefined : 'started'
}

/** Whether the records of `configDirs` show a running process on the session (rule 1). */
function fakeRecordedOn(
  records: ReadonlyMap<string, string>,
  processes: Processes,
  configDirs: ReadonlySet<string>,
  sessionId: string,
): boolean {
  for (const configDir of configDirs) {
    for (const [key, on] of records) {
      const pid = Number(key.slice(configDir.length + 1))
      if (key.startsWith(`${configDir} `) && on === sessionId && typeof fakeStart(processes, pid) === 'string')
        return true
    }
  }
  return false
}

const REFERENCE_STATES: Readonly<Record<string, State>> = {
  sent: 'listed',
  confirmed: 'confirmed',
  unknown: 'unknown',
  done: 'done',
  replaced: 'requeued',
  rejected: 'rejected',
  withdrawn: 'withdrawn',
}

/** Where the attempt `id` stands at the reference bridge: a slash command rule 9 refuses is rejected, never queued. */
function referenceState(bridge: ReferenceBridge, id: string): State | undefined {
  const state = bridge.stateOf(id)
  if (state !== undefined) return REFERENCE_STATES[state]
  const refused = bridge.of('refuse').some((entry) => (entry.body as { id?: string }).id === id)
  return refused ? 'rejected' : undefined
}

async function walkClock(clock: FakeClock, ms: number): Promise<void> {
  await setImmediate()
  clock.advance(ms)
  await setImmediate()
}

/** The reference bridge, in the test's process, on a fake clock, with the fake process table and records. */
function startReference(starting: Starting = {}): Run {
  const clock = new FakeClock(CLOCK_START)
  const processes: Processes = { gone: new Set(), unreadable: new Set() }
  const records = new Map<string, string>()
  const bridge = new ReferenceBridge('', TOKEN, {
    after: (ms, fn) => clock.setTimeout(fn, ms),
    now: () => clock.now(),
    startOf: (pid) => fakeStart(processes, pid),
    sessionOf: (configDir, pid) => records.get(recordKey(configDir, pid)) ?? UNREADABLE,
    recordedOn: (configDirs, sessionId) => fakeRecordedOn(records, processes, configDirs, sessionId),
    takeover: starting.takeover ?? true,
    installedIn: starting.installedIn ?? [],
  })
  return {
    request: (path, body, token = 'mod') =>
      bridge.answer({
        path,
        body,
        headers: { [AUTHORIZATION]: bearer(token === 'mod' ? TOKEN : 'other-token') },
        timeoutMs: 0,
      }),
    queue: (sessionId, command) => Promise.resolve(bridge.enqueue(sessionId, command)),
    state: (id) => referenceState(bridge, id),
    attempt: (key, n) => (n === 1 ? key : `${key}~${String(n)}`),
    latest: (key) => bridge.latestOf(key),
    sessionOf: (id) => bridge.sessionOf(id),
    resultOf: (key) => bridge.resultOf(key),
    withdraw: (id) => Promise.resolve(bridge.withdraw(id)),
    setTakeover: (sessionId, takeover) => {
      bridge.setTakeover(sessionId, takeover)
      return Promise.resolve()
    },
    takeoverOf: (sessionId) => bridge.takeoverOf(sessionId),
    taken: (sessionId) =>
      bridge.events
        .filter((item) => item.sessionId === sessionId && item.event.kind === 'activity')
        .map((item) => item.event.seq),
    restart: () => {
      bridge.restart()
      return Promise.resolve()
    },
    forget: () => {
      bridge.forget()
      return Promise.resolve()
    },
    walk: (ms) => walkClock(clock, ms),
    processes,
    records,
  }
}

const REFERENCE: Side = {
  name: 'the reference bridge',
  real: false,
  start: (_t, starting) => Promise.resolve(startReference(starting)),
}

/** The sessions the cases use: the real bridge takes them over at its start when the case starts it so (`Starting`). */
const SESSIONS = ['s-1', 's-2', 's-7', 's-9']

/** The real bridge's first check of its members' processes, after it starts (spec §7.2 "多久查一次"). */
const FIRST_CHECK_MS = 6000

/** The core's states of a message's current attempt, in the contract's words (spec §4.4 "状态与转换"). */
const REAL_STATES: Readonly<Partial<Record<InboundState, State>>> = {
  queued: 'listed',
  sent: 'listed',
  submitting: 'confirmed',
  delivered: 'done',
  dropped: 'done',
  rejected: 'rejected',
  discarded: 'withdrawn',
}

/** The message key and attempt number an id of the real bridge names (`<key>~<n>`); undefined for another id. */
function attemptOf(id: string): { readonly key: string; readonly n: number } | undefined {
  const at = id.lastIndexOf('~')
  const n = Number(id.slice(at + 1))
  return at > 0 && Number.isInteger(n) && n > 0 ? { key: id.slice(0, at), n } : undefined
}

/**
 * Where the attempt `n` of the message `row` stands at the real bridge: an older attempt than the current one was
 * queued again; the current one as its state says, `unknown` and `failed` read as `done` once they carry a result
 * (reported), and `failed` without one as `rejected` (taken back, the person told).
 */
function realState(row: Inbound | undefined, n: number): State | undefined {
  if (row === undefined || n > row.attempt) return undefined
  if (n < row.attempt) return 'requeued'
  if (row.state === 'unknown') return row.result === null ? 'unknown' : 'done'
  if (row.state === 'failed') return row.result === null ? 'rejected' : 'done'
  return REAL_STATES[row.state]
}

/** The text a person types in Feishu for `command`, a submit or a slash command. */
function typed(command: Extract<Command, { kind: 'submit' | 'slash' }>): string {
  if (command.kind === 'submit') return command.text
  return command.args === '' ? `/${command.name}` : `/${command.name} ${command.args}`
}

/** What the real bridge's `claude-code` plugin took and applied: the activity events, as their `waitingFor` names them. */
function realTaken(states: readonly Stated[], sessionId: string): number[] {
  const taken: number[] = []
  for (const { sessionId: on, state } of states) {
    const seq = /^event (\d+)$/.exec(state.waitingFor ?? '')?.[1]
    if (on === sessionId && seq !== undefined) taken.push(Number(seq))
  }
  return taken
}

/**
 * The real bridge, started through its one entry on the `claude-code` fixture (the plugin's constructor on the fake
 * machine, test/fixtures/machine.ts), `reach` (the core's services, test/fixtures/reached.ts) and the fake `feishu`
 * service, with the real core; on a fake clock that starts FIRST_CHECK_MS before CLOCK_START and is walked past the
 * first check, so that the case starts on a bridge that has been up. A message comes from Feishu as the person sends it
 * in the session's topic, through the fake `feishu` service to inbound.claim; an interrupt as "中断" pressed on the card
 * of the turn the session runs (delivery.cancel). The takeover of a session nobody set is taken on at the start when
 * the case starts the bridge so, as `takeover.default_new` would for a new session (M7).
 */
async function startReal(t: TestContext, starting: Starting = {}): Promise<RealRun> {
  const w = world(t, { installed: starting.installedIn ?? [] }, [ROOT, FAKE_FEISHU_ROOT], CLOCK_START - FIRST_CHECK_MS)
  fakeService.reset()
  let via: Via | undefined
  const bound = new Set<string>()
  /** Aborts pressed, by the id the case gave them: whether each was sent. */
  const aborts = new Map<string, boolean>()
  const core = (): Via => {
    assert.ok(via, 'the bridge is started')
    return via
  }
  const begin = (): void => {
    via = w.via()
    bound.clear()
    if (starting.takeover ?? true) for (const sessionId of SESSIONS) core().takeover.set(sessionId, true, 'test')
  }
  const rowOf = (id: string): { row: Inbound | undefined; n: number } => {
    const named = attemptOf(id)
    return named === undefined ? { row: undefined, n: 0 } : { row: core().inbound.get(named.key), n: named.n }
  }
  const polls = { out: 0 }
  const claim = async (sessionId: string, key: string, text: string): Promise<Claimed> => {
    if (!bound.has(sessionId)) w.bind(sessionId)
    bound.add(sessionId)
    const claimed = await fakeService.message({
      sender: SENDER,
      messageId: key,
      chatId: 'oc_chat',
      threadId: `omt_${sessionId}`,
      text,
    })
    await w.idle()
    return claimed
  }
  await w.start()
  begin()
  await w.walk(FIRST_CHECK_MS)
  const run: RealRun = {
    request: async (path, body, token = 'mod') => {
      const polled = path.endsWith('/poll')
      if (polled) polls.out += 1
      try {
        const reply = await post(w.socket, path, token === 'mod' ? MOD_TOKEN : 'other-token', 'POST', body)
        return { status: reply.status, text: reply.body }
      } finally {
        if (polled) polls.out -= 1
      }
    },
    queue: async (sessionId, command) => {
      if (command.kind === 'abort') {
        const promptId = core().sessions.get(sessionId)?.promptId ?? command.turnId
        const sent = (await core().delivery.cancel(sessionId, promptId)).outcome === 'sent'
        aborts.set(command.id, sent)
        return sent
      }
      const claimed = await claim(sessionId, command.id, typed(command))
      const state = core().inbound.get(command.id)?.state
      assert.ok(claimed.outcome === 'first', JSON.stringify(claimed))
      return state === 'queued' || state === 'sent'
    },
    claim,
    core,
    world: w,
    changes: (key) =>
      w
        .changes()
        .filter((change) => change.key === key)
        .map((change) => [change.state, change.attempt, change.reason?.code ?? null] as const),
    state: (id) => {
      const sent = aborts.get(id)
      if (sent !== undefined) return sent ? 'listed' : 'rejected'
      const { row, n } = rowOf(id)
      return realState(row, n)
    },
    attempt: (key, n) => `${key}~${String(n)}`,
    latest: (key) => {
      const row = core().inbound.get(key)
      return row === undefined ? undefined : `${key}~${String(row.attempt)}`
    },
    sessionOf: (id) => rowOf(id).row?.sessionId ?? undefined,
    resultOf: (key) => core().inbound.get(key)?.result ?? undefined,
    withdraw: (id) => Promise.resolve(core().delivery.withdraw(id).outcome === 'withdrawn'),
    setTakeover: async (sessionId, takeover) => {
      core().takeover.set(sessionId, takeover, 'test')
      await w.idle()
    },
    takeoverOf: (sessionId) => core().takeover.get(sessionId)?.enabled ?? false,
    taken: (sessionId) => realTaken(w.states(), sessionId),
    restart: async () => {
      await w.restart()
      via = w.via()
      await w.walk(FIRST_CHECK_MS)
    },
    forget: async () => {
      await w.forget()
      begin()
      await w.walk(FIRST_CHECK_MS)
    },
    walk: async (ms) => {
      await until(() => w.clock.pending(POLL_HOLD_MS) >= polls.out)
      await w.walk(ms)
    },
    processes: machine,
    records: machine.records,
  }
  return run
}

const REAL: Side = { name: 'the real bridge', real: true, start: startReal }

const SIDES: readonly Side[] = [REFERENCE, REAL]

const linksOf = new WeakMap<Run, TopicLinks>()

/** The answer to `body` sent to `path`, the topic's link left out (topic-link.ts). */
async function call(run: Run, path: string, body: unknown): Promise<unknown> {
  const links = linksOf.get(run) ?? new TopicLinks()
  linksOf.set(run, links)
  const answer = await run.request(path, JSON.stringify(links.asked(path, body)))
  assert.equal(answer.status, 200, answer.text)
  return links.told(path, body, JSON.parse(answer.text))
}

interface Registering {
  readonly sessionId?: string
  readonly seq?: number
  readonly unfinished?: readonly Unfinished[]
  readonly useSeq?: number
  /** A use the bridge did not adopt yet, seen at `observedAt` (by default `usedAt`). */
  readonly fresh?: boolean
  readonly observedAt?: number
  readonly loadSeq?: number
  readonly activity?: Registration['activity']
  readonly turn?: Registration['turn']
  /** The config dir the instance's process runs from, `/u/.claude` by default. */
  readonly configDir?: string
}

function useFields(usedAt: number, { useSeq = 0, fresh = false, observedAt = usedAt, loadSeq = 1 }: Registering) {
  return { usedAt, useSeq, fresh, ...(fresh ? { observedAt } : {}), loadSeq }
}

/** A registration of a use already adopted, by default: it compares by `usedAt` alone. */
function register(
  run: Run,
  instanceId: string,
  pid: number,
  usedAt: number,
  {
    sessionId = 's-1',
    seq = 0,
    unfinished = [],
    activity = { status: 'idle' },
    turn,
    configDir = '/u/.claude',
    ...use
  }: Registering = {},
): Promise<unknown> {
  const body: Registration = {
    sessionId,
    instanceId,
    ...useFields(usedAt, use),
    transcriptPath: `/u/.claude/projects/p/${sessionId}.jsonl`,
    cwd: '/work',
    pid,
    launch: { kind: 'terminal' },
    configDir,
    configDirEnv: null,
    claudeVersion: '2.1.337',
    modVersion: '0.0.0',
    activity,
    ...(turn === undefined ? {} : { turn }),
    seq,
    unfinished,
  }
  return call(run, SESSIONS_PATH, body)
}

interface Polling {
  readonly sessionId?: string
  readonly role?: 'holder' | 'standby'
  readonly held?: readonly string[]
  readonly running?: readonly string[]
}

/** A poll that agrees with the bridge on the takeover, so that it is held unless something is new. */
function poll(
  run: Run,
  instanceId: string,
  { sessionId = 's-1', role = 'holder', held = [], running = [] }: Polling = {},
): Promise<unknown> {
  return call(run, pollPath(sessionId), { instanceId, role, takeover: run.takeoverOf(sessionId), held, running })
}

/**
 * Which of `instances` holds the session, as their polls' answers say: each polls as the holder with the takeover the
 * bridge does not hold, which is answered at once whatever it stands as (rule 4). Undefined when none does.
 */
async function holderAmong(run: Run, instances: readonly string[], sessionId = 's-1'): Promise<string | undefined> {
  for (const instanceId of instances) {
    const body = { instanceId, role: 'holder', takeover: !run.takeoverOf(sessionId), held: [], running: [] }
    const answer = (await call(run, pollPath(sessionId), body)) as { kind: string }
    if (answer.kind === 'holder') return instanceId
  }
  return undefined
}

function start(run: Run, instanceId: string, commandId: string, sessionId = 's-1'): Promise<unknown> {
  return call(run, startPath(sessionId, commandId), { instanceId })
}

function done(run: Run, instanceId: string, commandId: string, result: CommandResult, sessionId = 's-1') {
  return call(run, donePath(sessionId, commandId), { instanceId, result })
}

function events(run: Run, instanceId: string, sent: readonly SessionEvent[]): Promise<unknown> {
  return call(run, eventsPath('s-1'), { instanceId, events: sent })
}

function leave(run: Run, instanceId: string, sessionId = 's-1'): Promise<unknown> {
  return call(run, leavePath(sessionId), { instanceId })
}

const SUBMIT = (id: string) => ({ kind: 'submit', id, text: id }) as const

/** An activity event that says its own `seq`: each one applied changes the session's state (`Run.taken`). */
function activity(seq: number): SessionEvent {
  return { seq, kind: 'activity', activity: { status: 'waiting', waitingFor: `event ${String(seq)}` } }
}

/** A poll's answer with the ids of its aborts left out: an abort's id is the bridge's own, minted as it is queued. */
function abortsUnnamed(answer: unknown): unknown {
  const { commands, ...rest } = answer as { commands: readonly Command[] }
  return { ...rest, commands: commands.map((command) => (command.kind === 'abort' ? { ...command, id: '' } : command)) }
}

/** The command of the `n`th attempt at the message SUBMIT(`key`), as a poll lists it. */
function again(run: Run, key: string, n: number) {
  return { ...SUBMIT(key), id: run.attempt(key, n) }
}

/** The real side of the contract: the side that also runs the cases only it runs. */
type RealSide = Extract<Side, { readonly real: true }>

/** Where the message `key` stands at the real bridge: its state, attempt, what it waits for and its reason's code. */
function row(run: RealRun, key: string): [InboundState | undefined, number | undefined, string | null, string | null] {
  const found = run.core().inbound.get(key)
  return [found?.state, found?.attempt, found?.waitingFor ?? null, found?.reason?.code ?? null]
}

/** Whether the holder of `sessionId` answers, as the adapter told the core (spec §4.4 "持有者答不答"). */
function holding(run: RealRun, sessionId = 's-1'): string | null | undefined {
  return run.core().sessions.get(sessionId)?.holding
}

/** The holder `instanceId` polls on, holding `held`, through `ms` of the bridge's clock, as a mod that answers does. */
async function keepPolling(run: RealRun, instanceId: string, held: readonly string[], ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= POLL_HOLD_MS) {
    const answer = poll(run, instanceId, { held })
    await run.walk(Math.min(left, POLL_HOLD_MS))
    if (left >= POLL_HOLD_MS) await answer
    else void answer.catch(() => undefined)
  }
}

/** The transcript line Claude Code writes as the mod submits `text` at `sentAtMs` (spec §7.4). */
function submitted(text: string, sentAtMs: number): string {
  const origin = { kind: 'plugin', name: MOD_NAME, asUser: true }
  return JSON.stringify({
    type: 'user',
    uuid: `e-${text}`,
    parentUuid: null,
    promptId: `p-${text}`,
    turnOrigin: 'system',
    origin,
    queuePriority: 'later',
    isSidechain: false,
    message: { role: 'user', content: text },
    sentAtMs,
  })
}

/** The person was told nothing of the message: none of its changes is a state a notice is posted for. */
function untold(run: RealRun, key: string): void {
  const told = run.changes(key).filter(([state]) => (NOTICE_STATES as readonly string[]).includes(state))
  assert.deepEqual(told, [], `${key} is told nothing`)
}

/**
 * The cases only the real bridge runs (plan M6 item 6, its second point; spec §7.2 "参考桥接程序"; ticket 41): what the
 * person in Feishu sees of the protocol's faults, which the reference bridge does not model.
 */
function realOnly(side: RealSide): void {
  test('a start’s answer lost: asked again it is void, and the message runs once as its next attempt, the person told nothing', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 1)
    await run.queue('s-1', SUBMIT('c-1'))
    await poll(run, 'i-a')
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' }, 'its answer is lost')
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), {
      decision: 'void',
      again: run.attempt('c-1', 2),
    })
    assert.deepEqual(row(run, 'c-1'), ['sent', 2, null, null])
    assert.deepEqual(await poll(run, 'i-a'), { kind: 'holder', takeover: true, commands: [again(run, 'c-1', 2)] })
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 2)), { decision: 'execute' })
    await done(run, 'i-a', run.attempt('c-1', 2), { outcome: 'accepted' })
    assert.deepEqual(row(run, 'c-1'), ['delivered', 2, null, null])
    untold(run, 'c-1')
  })

  test('a poll’s answer lost: the mod registers again and polls, the same attempt is listed again, and runs once', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 1)
    await run.queue('s-1', SUBMIT('c-1'))
    assert.deepEqual(await poll(run, 'i-a'), { kind: 'holder', takeover: true, commands: [again(run, 'c-1', 1)] })
    await run.walk(BACKOFF_CAP_MS)
    assert.deepEqual(await register(run, 'i-a', 100, 1), { kind: 'holder', takeover: true, usedAt: 1 })
    assert.equal(holding(run), 'answering', 'a backoff is not a holder that does not answer')
    assert.deepEqual(await poll(run, 'i-a'), { kind: 'holder', takeover: true, commands: [again(run, 'c-1', 1)] })
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
    await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'accepted' })
    assert.deepEqual(row(run, 'c-1'), ['delivered', 1, null, null])
    untold(run, 'c-1')
  })

  test('a command twice: a message Feishu sends again is queued once; a result sent twice, and again in a registration, counts once', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 1)
    await run.queue('s-1', SUBMIT('c-1'))
    assert.deepEqual(await run.claim('s-1', 'c-1', 'c-1'), { outcome: 'seen', state: 'sent' })
    assert.deepEqual(await poll(run, 'i-a'), { kind: 'holder', takeover: true, commands: [again(run, 'c-1', 1)] })
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
    assert.deepEqual(await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'accepted' }), {})
    assert.deepEqual(await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'failed', error: 'late' }), {})
    const finished = {
      phase: 'finished',
      id: run.attempt('c-1', 1),
      result: { outcome: 'unsupported', reason: 'late' },
    } as const
    await register(run, 'i-a', 100, 1, { unfinished: [finished] })
    assert.deepEqual(run.resultOf('c-1'), { outcome: 'accepted' })
    assert.deepEqual(
      run.changes('c-1').map(([state]) => state),
      ['received', 'sent', 'submitting', 'delivered'],
      'one delivery, told once',
    )
  })

  test('a reconnect: a holder whose polls stopped 10 s is not answering, the message waits; registering again, it is listed and runs, the person told nothing', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 1)
    await run.walk(SILENT_MS)
    assert.equal(holding(run), 'silent')
    await run.queue('s-1', SUBMIT('c-1'))
    assert.deepEqual(row(run, 'c-1'), ['queued', 1, 'silent', null])
    await run.walk(BACKOFF_CAP_MS)
    assert.deepEqual(await register(run, 'i-a', 100, 1), { kind: 'holder', takeover: true, usedAt: 1 })
    assert.equal(holding(run), 'answering')
    assert.deepEqual(row(run, 'c-1'), ['sent', 1, null, null])
    assert.deepEqual(await poll(run, 'i-a'), { kind: 'holder', takeover: true, commands: [again(run, 'c-1', 1)] })
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
    await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'accepted' })
    assert.deepEqual(row(run, 'c-1'), ['delivered', 1, null, null])
    untold(run, 'c-1')
  })

  test('reconciling after a restart: a finished result is taken, a running command stays, one confirmed and not listed runs again, one never confirmed is listed as it was', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 1)
    for (const key of ['c-1', 'c-2', 'c-3', 'c-4']) await run.queue('s-1', SUBMIT(key))
    await poll(run, 'i-a')
    for (const key of ['c-1', 'c-2', 'c-3']) await start(run, 'i-a', run.attempt(key, 1))
    await run.restart()
    await run.queue('s-1', SUBMIT('c-5'))
    assert.deepEqual(row(run, 'c-5'), ['queued', 1, 'handover', null], 'the stored holder has not registered yet')
    const unfinished = [
      { phase: 'finished', id: run.attempt('c-1', 1), result: { outcome: 'accepted' } },
      { phase: 'running', id: run.attempt('c-2', 1) },
    ] as const
    assert.deepEqual(await register(run, 'i-a', 100, 1, { unfinished }), { kind: 'holder', takeover: true, usedAt: 1 })
    assert.deepEqual(
      ['c-1', 'c-2', 'c-3', 'c-4', 'c-5'].map((key) => row(run, key).slice(0, 2)),
      [
        ['delivered', 1],
        ['submitting', 1],
        ['sent', 2],
        ['sent', 1],
        ['sent', 1],
      ],
    )
    assert.deepEqual(await poll(run, 'i-a', { running: [run.attempt('c-2', 1)] }), {
      kind: 'holder',
      takeover: true,
      commands: [again(run, 'c-3', 2), again(run, 'c-4', 1), again(run, 'c-5', 1)],
    })
    for (const key of ['c-1', 'c-2', 'c-3', 'c-4', 'c-5']) untold(run, key)
  })

  test('a lost store: the members register again, the latest used of those that come holds, what is reported of what was lost is acknowledged, and a message runs', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 1)
    await register(run, 'i-b', 200, 2)
    await run.queue('s-1', SUBMIT('c-1'))
    await poll(run, 'i-b')
    await start(run, 'i-b', run.attempt('c-1', 1))
    await run.forget()
    assert.equal(run.core().inbound.get('c-1'), undefined, 'the queue went with the store')
    assert.deepEqual(await poll(run, 'i-b'), { kind: 'register' })
    assert.deepEqual(await register(run, 'i-a', 100, 1), { kind: 'holder', takeover: true, usedAt: 1 })
    const standing = poll(run, 'i-a')
    await run.walk(0)
    const unfinished = [{ phase: 'running', id: run.attempt('c-1', 1) }] as const
    assert.deepEqual(await register(run, 'i-b', 200, 2, { unfinished }), { kind: 'holder', takeover: true, usedAt: 2 })
    assert.deepEqual(await standing, { kind: 'standby', holderPid: 200, takeover: true })
    assert.deepEqual(await done(run, 'i-b', run.attempt('c-1', 1), { outcome: 'accepted' }), {})
    assert.equal(run.core().inbound.get('c-1'), undefined)
    await run.queue('s-1', SUBMIT('c-2'))
    assert.deepEqual(await poll(run, 'i-b'), { kind: 'holder', takeover: true, commands: [again(run, 'c-2', 1)] })
    assert.deepEqual(await start(run, 'i-b', run.attempt('c-2', 1)), { decision: 'execute' })
    assert.equal(run.core().sessions.get('s-1')?.liveness, 'attached')
  })

  test('a command left sent while the session is busy: it waits for the turn past any limit, the person told nothing, and runs once the turn ends', async (t) => {
    const run = await side.start(t)
    const turn = { turnId: 't-1', promptId: 'p-1' }
    await register(run, 'i-a', 100, 1, { activity: { status: 'busy' }, turn })
    await run.queue('s-1', SUBMIT('c-1'))
    assert.deepEqual(await poll(run, 'i-a'), { kind: 'holder', takeover: true, commands: [again(run, 'c-1', 1)] })
    await keepPolling(run, 'i-a', [run.attempt('c-1', 1)], 3 * POLL_HOLD_MS)
    assert.deepEqual(row(run, 'c-1'), ['sent', 1, null, null], 'behind a running turn there is no limit')
    await events(run, 'i-a', [
      { seq: 1, kind: 'turn.complete', turnId: 't-1', reason: 'completed' },
      { seq: 2, kind: 'activity', activity: { status: 'idle' } },
    ])
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
    await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'accepted' })
    assert.deepEqual(row(run, 'c-1'), ['delivered', 1, null, null])
    untold(run, 'c-1')
  })

  test('what a replaced load confirmed stays unknown, though the transcript shows the mod submitted it, until its result comes', async (t) => {
    const run = await side.start(t, { takeover: false })
    await register(run, 'i-a', 100, 1)
    await run.setTakeover('s-1', true)
    await run.queue('s-1', SUBMIT('c-1'))
    await poll(run, 'i-a')
    await start(run, 'i-a', run.attempt('c-1', 1))
    await register(run, 'i-a2', 100, 1, { loadSeq: 2 })
    assert.equal(run.state(run.attempt('c-1', 1)), 'unknown')
    transcripts.append('/u/.claude/projects/p/s-1.jsonl', submitted('c-1', run.world.clock.now()))
    await run.walk(0)
    assert.deepEqual(row(run, 'c-1'), ['unknown', 1, null, null])
    await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'accepted' })
    assert.deepEqual(row(run, 'c-1'), ['delivered', 1, null, null])
  })

  test('a blocked session is not resumed: its message is rejected and no `claude` runs; once the terminal is closed, a message resumes it', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 1)
    await leave(run, 'i-a')
    await run.walk(LIVENESS_CHECK_MS)
    assert.equal(run.core().sessions.get('s-1')?.liveness, 'blocked')
    assert.equal(await run.queue('s-1', SUBMIT('c-1')), false)
    assert.deepEqual(row(run, 'c-1'), ['rejected', 1, null, 'blocked'])
    assert.equal(machine.runs.length, 0, 'nothing resumed')
    run.processes.gone.add(100)
    await run.walk(LIVENESS_CHECK_MS)
    assert.equal(run.core().sessions.get('s-1')?.liveness, 'detached')
    assert.equal(await run.queue('s-1', SUBMIT('c-2')), true)
    assert.deepEqual(
      machine.runs.map((each) => each.argv.slice(-3)),
      [['--bg', '--resume', 's-1']],
    )
    assert.deepEqual(row(run, 'c-2'), ['queued', 1, 'resume', null])
    await run.walk(WATCH_LIMIT_MS)
  })

  test('a /clear from Feishu: the message sent after it goes to the session the terminal moved to, and the topic follows', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 1)
    await run.queue('s-1', { kind: 'slash', id: 'c-1', name: 'clear', args: '' })
    await run.queue('s-1', SUBMIT('c-2'))
    assert.deepEqual(row(run, 'c-2'), ['queued', 1, 'move', null], 'behind the /clear, listed to nobody')
    assert.deepEqual(await poll(run, 'i-a'), {
      kind: 'holder',
      takeover: true,
      commands: [{ kind: 'slash', id: run.attempt('c-1', 1), name: 'clear', args: '' }],
    })
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
    await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'ran' })
    await register(run, 'i-a', 100, 1, { sessionId: 's-2' })
    assert.equal(run.sessionOf(run.attempt('c-2', 1)), 's-2')
    assert.deepEqual(row(run, 'c-2'), ['sent', 1, null, null])
    assert.equal(run.core().bindings.byThread('omt_s-1')?.sessionId, 's-2', 'the topic follows')
    assert.deepEqual(run.world.moved(), [{ from: 's-1', to: 's-2', followed: true }])
    assert.deepEqual(await poll(run, 'i-a', { sessionId: 's-2' }), {
      kind: 'holder',
      takeover: true,
      commands: [again(run, 'c-2', 1)],
    })
  })

  test('the limit on waiting: a message waiting for a handover 30 s fails, is taken back, and is listed to nobody', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 10)
    await register(run, 'i-b', 200, 5)
    await leave(run, 'i-a')
    await run.queue('s-1', SUBMIT('c-1'))
    assert.deepEqual(row(run, 'c-1'), ['queued', 1, 'handover', null])
    await run.walk(HOLDER_LIMIT_MS - 1)
    assert.equal(row(run, 'c-1')[0], 'queued')
    await run.walk(1)
    assert.deepEqual(row(run, 'c-1'), ['failed', 1, null, 'timed-out'])
    assert.equal(run.state(run.attempt('c-1', 1)), 'rejected')
    assert.deepEqual(await start(run, 'i-b', run.attempt('c-1', 1)), { decision: 'void' })
    await register(run, 'i-b', 200, 5)
    assert.deepEqual(await poll(run, 'i-b', { role: 'standby' }), { kind: 'holder', takeover: true, commands: [] })
  })

  test('a holder not answering: what waited fails 30 s after it was judged so, all at once; a message after that fails at once, until it answers again', async (t) => {
    const run = await side.start(t)
    await register(run, 'i-a', 100, 1)
    await run.queue('s-1', SUBMIT('c-1'))
    await run.walk(SILENT_MS)
    assert.equal(holding(run), 'silent')
    await run.queue('s-1', SUBMIT('c-2'))
    assert.deepEqual(row(run, 'c-2'), ['queued', 1, 'silent', null])
    await run.walk(HOLDER_LIMIT_MS - 1)
    assert.deepEqual([row(run, 'c-1')[0], row(run, 'c-2')[0]], ['sent', 'queued'])
    await run.walk(1)
    assert.deepEqual(
      [row(run, 'c-1'), row(run, 'c-2')],
      [
        ['failed', 1, null, 'timed-out'],
        ['failed', 1, null, 'timed-out'],
      ],
    )
    assert.equal(await run.queue('s-1', SUBMIT('c-3')), false)
    assert.deepEqual(row(run, 'c-3'), ['failed', 1, null, 'not-answering'])
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'void' }, 'taken back')
    await register(run, 'i-a', 100, 1)
    assert.equal(holding(run), 'answering')
    assert.equal(await run.queue('s-1', SUBMIT('c-4')), true)
    assert.deepEqual(row(run, 'c-4'), ['sent', 1, null, null])
  })

  test('an interrupt takes back what was queued: the messages not confirmed are rejected as interrupted and their starts void; one sent after it runs; Esc in the terminal does the same', async (t) => {
    const run = await side.start(t)
    const turn = { turnId: 't-1', promptId: 'p-1' }
    await register(run, 'i-a', 100, 1, { activity: { status: 'busy' }, turn })
    await run.queue('s-1', SUBMIT('c-1'))
    await run.queue('s-1', SUBMIT('c-2'))
    await poll(run, 'i-a')
    assert.equal(await run.queue('s-1', { kind: 'abort', id: 'a-1', turnId: 't-1' }), true)
    assert.deepEqual(
      [row(run, 'c-1'), row(run, 'c-2')],
      [
        ['rejected', 1, null, 'interrupted'],
        ['rejected', 1, null, 'interrupted'],
      ],
    )
    assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'void' })
    await run.queue('s-1', SUBMIT('c-3'))
    const listed = abortsUnnamed(await poll(run, 'i-a', { held: [run.attempt('c-2', 1)] }))
    assert.deepEqual(listed, {
      kind: 'holder',
      takeover: true,
      commands: [{ kind: 'abort', id: '', turnId: 't-1' }, again(run, 'c-3', 1)],
    })
    await events(run, 'i-a', [{ seq: 1, kind: 'turn.complete', turnId: 't-1', reason: 'aborted' }])
    assert.deepEqual(row(run, 'c-3'), ['sent', 1, null, null], 'the turn the bridge aborted takes back nothing more')
    await events(run, 'i-a', [{ seq: 2, kind: 'turn.start', turnId: 't-2', promptId: 'p-2' }])
    await run.queue('s-1', SUBMIT('c-4'))
    await events(run, 'i-a', [{ seq: 3, kind: 'turn.complete', turnId: 't-2', reason: 'aborted' }])
    assert.deepEqual(row(run, 'c-4'), ['rejected', 1, null, 'interrupted'], 'Esc pressed in the terminal')
  })
}

for (const side of SIDES) {
  describe(side.name, () => {
    test('rule 1: the member used last holds; one used no later stands by, told the holder’s pid and the takeover', async (t) => {
      const run = await side.start(t, { takeover: false })
      assert.deepEqual(await register(run, 'i-a', 100, 10), { kind: 'holder', takeover: false, usedAt: 10 })
      const standby = (usedAt: number, holderPid: number) => ({ kind: 'standby', usedAt, holderPid, takeover: false })
      assert.deepEqual(await register(run, 'i-b', 200, 5), standby(5, 100))
      assert.deepEqual(await register(run, 'i-b', 200, 10), standby(10, 100), 'a tie stays with the holder')
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), 'i-a')
      assert.deepEqual(await register(run, 'i-b', 200, 11), { kind: 'holder', takeover: false, usedAt: 11 })
      assert.deepEqual(await register(run, 'i-a', 100, 10), standby(10, 200))
      assert.deepEqual(await register(run, 'i-b', 200, 11), { kind: 'holder', takeover: false, usedAt: 11 }, 'again')
      assert.deepEqual(await register(run, 'i-a', 100, 3), standby(10, 200), 'usedAt never runs back at the bridge')
    })

    test('rule 1: when the holder leaves, the session is handed over until the member chosen registers', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 10)
      await register(run, 'i-b', 200, 5)
      await run.queue('s-1', SUBMIT('c-1'))
      const standing = poll(run, 'i-b', { role: 'standby' })
      await run.walk(0)
      assert.deepEqual(await leave(run, 'i-a'), {})
      assert.deepEqual(await standing, { kind: 'register' }, 'the chosen member is asked at once')
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), undefined, 'handed over')
      assert.deepEqual(
        await start(run, 'i-a', run.attempt('c-1', 1)),
        { decision: 'void', again: run.attempt('c-1', 2) },
        'nobody runs a command meanwhile',
      )
      assert.deepEqual(await register(run, 'i-b', 200, 5), { kind: 'holder', takeover: true, usedAt: 5 })
      assert.deepEqual(
        await poll(run, 'i-b'),
        { kind: 'holder', takeover: true, commands: [again(run, 'c-1', 2)] },
        'the id voided is never listed again: a new attempt (rules 5, 8)',
      )
      assert.deepEqual(
        await register(run, 'i-a', 100, 10),
        { kind: 'holder', takeover: true, usedAt: 10 },
        'a later registration of the process clears the mark: the mod turned on again regains it by its use',
      )
    })

    test('rule 11: a leave counts only from the newest instance of the process', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 10, { loadSeq: 1 })
      await register(run, 'i-b', 200, 5)
      await register(run, 'i-a2', 100, 10, { loadSeq: 2 })
      await leave(run, 'i-a')
      assert.equal(await holderAmong(run, ['i-a2', 'i-b']), 'i-a2', 'an older load’s late leave changes nothing')
      await leave(run, 'i-b', 's-9')
      assert.equal(await holderAmong(run, ['i-a2', 'i-b']), 'i-a2', 'nor one for a session it is not on')
      await leave(run, 'i-a2')
      assert.equal(await holderAmong(run, ['i-a2', 'i-b']), undefined)
      await register(run, 'i-b', 200, 5)
      assert.equal(await holderAmong(run, ['i-a2', 'i-b']), 'i-b')
    })

    test('rule 1: another member taking the session answers the holder’s held poll at once; what it confirmed stays its', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await run.queue('s-1', SUBMIT('c-2'))
      assert.deepEqual(await poll(run, 'i-a'), {
        kind: 'holder',
        takeover: true,
        commands: [again(run, 'c-1', 1), again(run, 'c-2', 1)],
      })
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
      const held = poll(run, 'i-a', { held: [run.attempt('c-2', 1)] })
      await run.walk(0)
      await register(run, 'i-b', 200, 2)
      assert.deepEqual(await held, { kind: 'standby', holderPid: 200, takeover: true })
      assert.equal(run.state(run.attempt('c-1', 1)), 'confirmed', 'rule 6: i-a still runs it, and reports it')
      assert.deepEqual(await poll(run, 'i-b'), { kind: 'holder', takeover: true, commands: [again(run, 'c-2', 1)] })
      assert.deepEqual(await start(run, 'i-b', run.attempt('c-2', 1)), { decision: 'execute' })
      await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'accepted' })
      assert.deepEqual(run.resultOf('c-1'), { outcome: 'accepted' })
    })

    test('rule 2: a use as it happens takes the session by one more, once; a use held up, or not fresh, only raises', async (t) => {
      const run = await side.start(t)
      const at = CLOCK_START
      await register(run, 'i-a', 100, at, { fresh: true, useSeq: 1 })
      // b's clock is 5 s behind: the time it reports is earlier, the use is on the spot all the same.
      assert.deepEqual(await register(run, 'i-b', 200, at - 5000, { fresh: true, useSeq: 1, observedAt: at - 5000 }), {
        kind: 'holder',
        takeover: true,
        usedAt: at + 1,
      })
      assert.deepEqual(
        await register(run, 'i-a', 100, at, { fresh: true, useSeq: 1 }),
        { kind: 'standby', usedAt: at, holderPid: 200, takeover: true },
        'the same registration sent again (its answer lost) takes nothing',
      )
      const late = at - USE_ON_THE_SPOT_MS - 1
      assert.deepEqual(
        await register(run, 'i-a', 100, at, { fresh: true, useSeq: 2, observedAt: late }),
        { kind: 'standby', usedAt: at, holderPid: 200, takeover: true },
        'a use reported long after it happened compares by its time',
      )
      assert.deepEqual(await register(run, 'i-a', 100, at + 5, { useSeq: 2 }), {
        kind: 'holder',
        takeover: true,
        usedAt: at + 5,
      })
    })

    test('rule 3: repeats are dropped, a non-holder’s ignored; a `used` event is adopted from the holder alone', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1, { loadSeq: 1 })
      await events(run, 'i-a', [activity(1), activity(2)])
      await events(run, 'i-a', [activity(1), activity(2), activity(3)])
      await events(run, 'i-a', [activity(5)])
      assert.deepEqual(run.taken('s-1'), [1, 2, 3, 5])
      await register(run, 'i-b', 200, 1, { sessionId: 's-9' })
      assert.deepEqual(await events(run, 'i-b', [activity(1)]), {})
      assert.deepEqual(run.taken('s-1'), [1, 2, 3, 5], 'i-b does not hold s-1')
      assert.deepEqual(await events(run, 'i-b', [{ seq: 2, kind: 'used', usedAt: 90, useSeq: 3 }]), {}, 'not adopted')
      assert.deepEqual(await events(run, 'i-a', [{ seq: 6, kind: 'used', usedAt: 50, useSeq: 2 }]), {
        used: { useSeq: 2, usedAt: 50 },
      })
      assert.deepEqual(await register(run, 'i-c', 300, 40), {
        kind: 'standby',
        usedAt: 40,
        holderPid: 100,
        takeover: true,
      })
      await register(run, 'i-a2', 100, 50, { loadSeq: 2, useSeq: 2 })
      assert.deepEqual(
        await events(run, 'i-a', [{ seq: 7, kind: 'used', usedAt: 60, useSeq: 3 }, activity(8)]),
        { used: { useSeq: 3, usedAt: 60 } },
        'from an older load of the holder’s process, it counts for the holder',
      )
      assert.deepEqual(run.taken('s-1'), [1, 2, 3, 5], 'but the older load’s events are not applied')
    })

    test('rule 5: `execute` only to the holder for a command nobody confirmed; asked again, `void`, queued again in its place', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await run.queue('s-1', SUBMIT('c-2'))
      await poll(run, 'i-a')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
      assert.deepEqual(
        await start(run, 'i-a', run.attempt('c-1', 1)),
        { decision: 'void', again: run.attempt('c-1', 2) },
        'its answer was lost: it ran nothing',
      )
      assert.equal(run.state(run.attempt('c-1', 1)), 'requeued')
      assert.deepEqual(
        await poll(run, 'i-a'),
        { kind: 'holder', takeover: true, commands: [again(run, 'c-1', 2), again(run, 'c-2', 1)] },
        'the new attempt where the message stood, ahead of the one queued after it',
      )
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 2)), { decision: 'execute' })
      assert.deepEqual(
        await start(run, 'i-a', run.attempt('c-1', 1)),
        { decision: 'void' },
        'its new attempt is confirmed: none waits',
      )
      await register(run, 'i-b', 200, 1, { sessionId: 's-9' })
      assert.deepEqual(await start(run, 'i-b', run.attempt('c-2', 1)), {
        decision: 'void',
        again: run.attempt('c-2', 2),
      })
      assert.deepEqual(await start(run, 'i-a', 'c-unknown'), { decision: 'void' }, 'a command it does not know')
    })

    test('rule 7: a confirmed command not listed is queued again; a listed one stays the instance’s', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await run.queue('s-1', SUBMIT('c-2'))
      await poll(run, 'i-a')
      await start(run, 'i-a', run.attempt('c-1', 1))
      await start(run, 'i-a', run.attempt('c-2', 1))
      await register(run, 'i-a', 100, 1, { unfinished: [{ phase: 'running', id: run.attempt('c-1', 1) }] })
      assert.deepEqual([run.state(run.attempt('c-1', 1)), run.state(run.attempt('c-2', 1))], ['confirmed', 'requeued'])
      assert.equal(run.latest('c-2'), run.attempt('c-2', 2), 'queued again as a new attempt with a new id (rule 8)')
      assert.deepEqual(await poll(run, 'i-a', { running: [run.attempt('c-1', 1)] }), {
        kind: 'holder',
        takeover: true,
        commands: [again(run, 'c-2', 2)],
      })
      assert.deepEqual(
        await start(run, 'i-a', run.attempt('c-2', 1)),
        { decision: 'void', again: run.attempt('c-2', 2) },
        'the old id is done with',
      )
      await register(run, 'i-a', 100, 1, {
        unfinished: [{ phase: 'finished', id: run.attempt('c-1', 1), result: { outcome: 'accepted' } }],
      })
      assert.deepEqual(run.resultOf('c-1'), { outcome: 'accepted' }, 'a finished one counts as reported (rule 6)')
    })

    test('rule 10: a registration of another session leaves the old one; nothing moves with it', async (t) => {
      const run = await side.start(t, { takeover: false })
      await run.setTakeover('s-1', true)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await register(run, 'i-a', 100, 1, { sessionId: 's-2' })
      assert.deepEqual([run.takeoverOf('s-1'), run.takeoverOf('s-2')], [true, false], 'each session keeps its own')
      assert.equal(await holderAmong(run, ['i-a']), undefined, 'the session it left has no holder')
      assert.equal(run.sessionOf(run.attempt('c-1', 1)), 's-1', 'the queued message stays where it was sent')
      assert.equal(run.state(run.attempt('c-1', 1)), 'listed')
      assert.deepEqual(await poll(run, 'i-a', { sessionId: 's-2', role: 'standby' }), {
        kind: 'holder',
        takeover: false,
        commands: [],
      })
    })

    test('rule 9: /resume in any form, and a dialog command without arguments, are refused; /clear, /branch are queued', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      const slash = (id: string, name: string, args: string) => ({ kind: 'slash', id, name, args }) as const
      const queued = [
        await run.queue('s-1', slash('c-1', 'resume', '')),
        await run.queue('s-1', slash('c-2', 'resume', 's-9')),
        await run.queue('s-1', slash('c-3', 'model', ' ')),
        await run.queue('s-1', slash('c-7', 'effort', '')),
        await run.queue('s-1', slash('c-4', 'model', 'opus')),
        await run.queue('s-1', slash('c-5', 'clear', '')),
        await run.queue('s-1', slash('c-6', 'branch', '')),
      ]
      assert.deepEqual(queued, [false, false, false, false, true, true, true])
      assert.deepEqual(
        ['c-1', 'c-2', 'c-3', 'c-7', 'c-4'].map((key) => run.state(run.attempt(key, 1))),
        ['rejected', 'rejected', 'rejected', 'rejected', 'listed'],
      )
    })

    test('rule 6: after a dialog, and while the session waits on the person, new messages are not sent; listed ones stay', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', { kind: 'slash', id: 'c-dialog', name: 'config', args: '' })
      await run.queue('s-1', SUBMIT('c-listed'))
      await poll(run, 'i-a')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-dialog', 1)), { decision: 'execute' })
      await events(run, 'i-a', [
        { seq: 1, kind: 'activity', activity: { status: 'waiting', waitingFor: 'dialog open' } },
      ])
      await done(run, 'i-a', run.attempt('c-dialog', 1), { outcome: 'dialog' })
      assert.equal(await run.queue('s-1', SUBMIT('c-during')), false, 'answered as not run')
      assert.equal(run.state(run.attempt('c-during', 1)), 'rejected')
      assert.equal(run.state(run.attempt('c-listed', 1)), 'listed', 'listed before: the mod holds it')
      await events(run, 'i-a', [{ seq: 2, kind: 'activity', activity: { status: 'idle' } }])
      assert.equal(await run.queue('s-1', SUBMIT('c-after')), true, 'the dialog closed')
      await events(run, 'i-a', [
        { seq: 3, kind: 'activity', activity: { status: 'waiting', waitingFor: 'permission' } },
      ])
      assert.equal(await run.queue('s-1', SUBMIT('c-asking')), false, 'waits on a permission')
      await events(run, 'i-a', [{ seq: 4, kind: 'activity', activity: { status: 'busy' } }])
      assert.equal(await run.queue('s-1', SUBMIT('c-busy')), true, 'behind a running turn it waits')
      await run.restart()
      await events(run, 'i-a', [{ seq: 5, kind: 'activity', activity: { status: 'waiting' } }])
      await run.forget()
      assert.equal(await run.queue('s-1', SUBMIT('c-forgot')), true, 'a bridge that lost its store knows of no wait')
    })

    test('rule 6: the wait on the person is the holder’s: it ends when its process ends; a registration says it too', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', { kind: 'slash', id: 'c-dialog', name: 'config', args: '' })
      await poll(run, 'i-a')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-dialog', 1)), { decision: 'execute' })
      await events(run, 'i-a', [
        { seq: 1, kind: 'activity', activity: { status: 'waiting', waitingFor: 'dialog open' } },
      ])
      await done(run, 'i-a', run.attempt('c-dialog', 1), { outcome: 'dialog' })
      assert.equal(await run.queue('s-1', SUBMIT('c-during')), false)
      run.processes.gone.add(100)
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(await run.queue('s-1', SUBMIT('c-gone')), true, 'nobody holds it: not waiting on anyone')
      await register(run, 'i-b', 200, 5, { activity: { status: 'waiting', waitingFor: 'permission' } })
      assert.equal(await run.queue('s-1', SUBMIT('c-asking')), false, 'the new holder registered waiting')
      await register(run, 'i-b', 200, 5)
      assert.equal(await run.queue('s-1', SUBMIT('c-answered')), true, 'and then registered idle')
    })

    test('rule 6: the wait is the activity events’: a `dialog` result after the event that closed the dialog starts none', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', { kind: 'slash', id: 'c-1', name: 'mcp', args: '' })
      await poll(run, 'i-a')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
      await events(run, 'i-a', [
        { seq: 1, kind: 'activity', activity: { status: 'waiting', waitingFor: 'dialog open' } },
      ])
      assert.equal(await run.queue('s-1', SUBMIT('c-2')), false, 'the dialog is open')
      await events(run, 'i-a', [{ seq: 2, kind: 'activity', activity: { status: 'idle' } }])
      await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'dialog' })
      assert.equal(
        await run.queue('s-1', SUBMIT('c-3')),
        true,
        'closed before its result came (a lost answer, sent again)',
      )
    })

    test('rule 6: while the session waits on the person an abort is still sent; with only a terminal whose mod is off, not', async (t) => {
      const run = await side.start(t)
      const turn = { turnId: 't-1', promptId: 'p-1' }
      await register(run, 'i-a', 100, 1, { activity: { status: 'waiting', waitingFor: 'permission' }, turn })
      const abort = (id: string) => ({ kind: 'abort', id, turnId: 't-1' }) as const
      assert.equal(await run.queue('s-1', SUBMIT('c-1')), false, 'a message waits for nobody')
      assert.equal(await run.queue('s-1', { kind: 'slash', id: 'c-2', name: 'compact', args: '' }), false)
      assert.equal(await run.queue('s-1', abort('a-1')), true, 'the person may cancel the turn stuck on the permission')
      assert.deepEqual(abortsUnnamed(await poll(run, 'i-a')), {
        kind: 'holder',
        takeover: true,
        commands: [{ ...abort('a-1'), id: '' }],
      })
      await leave(run, 'i-a')
      assert.equal(await run.queue('s-1', abort('a-2')), false, 'nobody can run it')
      assert.equal(run.state('a-2'), 'rejected')
    })

    test('rule 8: withdrawing a message takes back its latest attempt, whichever of its ids names it', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await poll(run, 'i-a')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
      assert.deepEqual(
        await start(run, 'i-a', run.attempt('c-1', 1)),
        { decision: 'void', again: run.attempt('c-1', 2) },
        'its answer was lost',
      )
      assert.equal(await run.withdraw(run.attempt('c-1', 1)), true, 'the attempt queued now was confirmed by nobody')
      assert.equal(run.state(run.attempt('c-1', 2)), 'withdrawn')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 2)), { decision: 'void' })
      await run.queue('s-1', SUBMIT('c-2'))
      await poll(run, 'i-a')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-2', 1)), { decision: 'execute' })
      assert.equal(await run.withdraw(run.attempt('c-2', 1)), false, 'confirmed: the person is told it was sent')
      assert.equal(await run.withdraw('c-unknown'), false)
    })

    test('rule 8: a command withdrawn before anyone confirmed it is listed no more, answered void, and not queued again', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await run.queue('s-1', SUBMIT('c-2'))
      await poll(run, 'i-a')
      assert.equal(await run.withdraw(run.attempt('c-1', 1)), true)
      assert.equal(await run.withdraw(run.attempt('c-1', 1)), false, 'once')
      assert.deepEqual(await poll(run, 'i-a', { held: [run.attempt('c-2', 1)], role: 'standby' }), {
        kind: 'holder',
        takeover: true,
        commands: [again(run, 'c-2', 1)],
      })
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'void' })
      assert.equal(run.latest('c-1'), run.attempt('c-1', 1))
      assert.equal(run.state(run.attempt('c-1', 1)), 'withdrawn')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-2', 1)), { decision: 'execute' })
      assert.equal(await run.withdraw(run.attempt('c-2', 1)), false, 'confirmed: it may be running')
    })

    test('rule 6: `sessionLeft` queues the message again as a new attempt on the session it was queued on', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await poll(run, 'i-a')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
      await register(run, 'i-a', 100, 1, {
        sessionId: 's-2',
        unfinished: [{ phase: 'running', id: run.attempt('c-1', 1) }],
      })
      await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'sessionLeft' })
      assert.equal(run.state(run.attempt('c-1', 1)), 'requeued')
      assert.equal(run.resultOf('c-1'), undefined)
      assert.equal(run.sessionOf(run.attempt('c-1', 2)), 's-1')
      assert.deepEqual(await poll(run, 'i-a', { sessionId: 's-2', role: 'standby' }), {
        kind: 'holder',
        takeover: true,
        commands: [],
      })
      await register(run, 'i-b', 200, 5)
      assert.deepEqual(await poll(run, 'i-b'), { kind: 'holder', takeover: true, commands: [again(run, 'c-1', 2)] })
      assert.deepEqual(await start(run, 'i-b', run.attempt('c-1', 2)), { decision: 'execute' })
      await done(run, 'i-b', run.attempt('c-1', 2), { outcome: 'accepted' })
      assert.deepEqual(run.resultOf('c-1'), { outcome: 'accepted' })
    })

    test('rule 5: a start asked again after a /clear is `void`, and the message is queued anew where it was', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await poll(run, 'i-a')
      await start(run, 'i-a', run.attempt('c-1', 1))
      await register(run, 'i-a', 100, 1, {
        sessionId: 's-2',
        unfinished: [{ phase: 'confirming', id: run.attempt('c-1', 1) }],
      })
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), {
        decision: 'void',
        again: run.attempt('c-1', 2),
      })
      assert.equal(run.latest('c-1'), run.attempt('c-1', 2))
      assert.equal(run.sessionOf(run.attempt('c-1', 2)), 's-1')
    })

    test('rule 7: a confirmed command its instance does not list after a /clear is queued again where it was', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await poll(run, 'i-a')
      await start(run, 'i-a', run.attempt('c-1', 1))
      await register(run, 'i-a', 100, 1, { sessionId: 's-2', unfinished: [] })
      assert.equal(run.state(run.attempt('c-1', 1)), 'requeued')
      assert.deepEqual(
        await start(run, 'i-a', run.attempt('c-1', 1), 's-2'),
        { decision: 'void', again: run.attempt('c-1', 2) },
        'the old id is done with',
      )
      assert.equal(run.sessionOf(run.attempt('c-1', 2)), 's-1')
    })

    test('rule 17: once the holder’s process is gone, the member chosen is asked within LIVENESS_CHECK_MS; its commands are unknown', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await register(run, 'i-b', 200, 2)
      await run.queue('s-1', SUBMIT('c-1'))
      await poll(run, 'i-b')
      await start(run, 'i-b', run.attempt('c-1', 1))
      const waiting = poll(run, 'i-a', { role: 'standby' })
      await run.walk(POLL_HOLD_MS)
      assert.deepEqual(await waiting, { kind: 'standby', holderPid: 200, takeover: true }, 'while it runs, never')
      const handed = poll(run, 'i-a', { role: 'standby' })
      await run.walk(LIVENESS_CHECK_MS)
      run.processes.gone.add(200)
      await run.walk(LIVENESS_CHECK_MS)
      assert.deepEqual(await handed, { kind: 'register' })
      assert.equal(run.state(run.attempt('c-1', 1)), 'unknown')
      assert.deepEqual(await register(run, 'i-a', 100, 1), { kind: 'holder', takeover: true, usedAt: 1 })
      await run.forget()
      assert.deepEqual(await poll(run, 'i-a'), { kind: 'register' }, 'a bridge that lost its store knows nobody')
    })

    test('rule 11: a leave from the newest instance makes what it confirmed and never reported unknown', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await poll(run, 'i-a')
      assert.deepEqual(await start(run, 'i-a', run.attempt('c-1', 1)), { decision: 'execute' })
      await register(run, 'i-b', 200, 0)
      await leave(run, 'i-b')
      assert.equal(run.state(run.attempt('c-1', 1)), 'confirmed', 'another member’s leave changes nothing')
      await leave(run, 'i-a')
      assert.equal(run.state(run.attempt('c-1', 1)), 'unknown')
      await done(run, 'i-a', run.attempt('c-1', 1), { outcome: 'accepted' })
      assert.deepEqual(run.resultOf('c-1'), { outcome: 'accepted' }, 'a done that comes after all is the truth')
    })

    test('rule 2: the holder’s use takes one more than a member that left, used later; sent again, it only raises', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 50)
      await register(run, 'i-b', 200, 10)
      await leave(run, 'i-a')
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), undefined)
      await register(run, 'i-b', 200, 10)
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), 'i-b')
      assert.deepEqual(await events(run, 'i-b', [{ seq: 1, kind: 'used', usedAt: 20, useSeq: 1 }]), {
        used: { useSeq: 1, usedAt: 51 },
      })
      assert.deepEqual(await events(run, 'i-b', [{ seq: 2, kind: 'used', usedAt: 30, useSeq: 1 }]), {
        used: { useSeq: 1, usedAt: 51 },
      })
      assert.deepEqual(await register(run, 'i-a', 100, 50), {
        kind: 'standby',
        usedAt: 50,
        holderPid: 200,
        takeover: true,
      })
    })

    test('rule 17: a process the bridge cannot read is answered `unverified`; a member it cannot read again stays', async (t) => {
      const run = await side.start(t)
      run.processes.unreadable.add(300)
      assert.deepEqual(await register(run, 'i-c', 300, 9), { kind: 'unverified' })
      assert.equal(await holderAmong(run, ['i-c']), undefined, 'no member')
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await poll(run, 'i-a')
      await start(run, 'i-a', run.attempt('c-1', 1))
      run.processes.unreadable.add(100)
      assert.equal(await holderAmong(run, ['i-a']), 'i-a', 'a failed read keeps what was judged')
      assert.equal(run.state(run.attempt('c-1', 1)), 'confirmed')
      run.processes.unreadable.delete(100)
      run.processes.gone.add(100)
      assert.equal(await holderAmong(run, ['i-a']), undefined, 'a read that finds it gone ends it')
      assert.equal(run.state(run.attempt('c-1', 1)), 'unknown')
    })

    test('rule 17: a member whose process just ended is unknown to a poll at once, not standing by', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await register(run, 'i-b', 200, 2)
      run.processes.gone.add(100)
      assert.deepEqual(await poll(run, 'i-a', { role: 'holder' }), { kind: 'register' })
    })

    test('rule 18: a restart that kept its store keeps its members, the holder as chosen, the takeover and the queue', async (t) => {
      const run = await side.start(t, { takeover: false })
      await run.setTakeover('s-1', true)
      await register(run, 'i-a', 100, 1)
      await register(run, 'i-b', 200, 2)
      await run.queue('s-1', SUBMIT('c-1'))
      await run.queue('s-1', SUBMIT('c-2'))
      await poll(run, 'i-b')
      await start(run, 'i-b', run.attempt('c-1', 1))
      await run.restart()
      assert.deepEqual(await poll(run, 'i-b', { role: 'holder' }), { kind: 'register' }, 'the holder is chosen')
      assert.deepEqual(await poll(run, 'i-a', { role: 'holder' }), { kind: 'standby' }, 'no holder to name yet')
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), undefined, 'not registered')
      assert.deepEqual(
        await start(run, 'i-b', run.attempt('c-2', 1)),
        { decision: 'void', again: run.attempt('c-2', 2) },
        'nothing runs before it registers; voided, so a new attempt, though who it was listed to is forgotten',
      )
      assert.equal(run.sessionOf(run.attempt('c-2', 2)), 's-1')
      assert.deepEqual(
        await register(run, 'i-b', 200, 2, { unfinished: [{ phase: 'running', id: run.attempt('c-1', 1) }] }),
        {
          kind: 'holder',
          takeover: true,
          usedAt: 2,
        },
      )
      assert.equal(run.state(run.attempt('c-1', 1)), 'confirmed', 'the queue kept who confirmed it')
    })

    test('rule 18: after a restart, the stored holder keeps a tie, as the holder would', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 5)
      await register(run, 'i-b', 200, 5, { useSeq: 1, fresh: true, observedAt: CLOCK_START })
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), 'i-b')
      await run.restart()
      assert.deepEqual(await register(run, 'i-a', 100, 6), { kind: 'standby', usedAt: 6 }, 'i-b, at 6, stays chosen')
      assert.deepEqual(await register(run, 'i-b', 200, 6, { useSeq: 1 }), { kind: 'holder', takeover: true, usedAt: 6 })
    })

    test('rule 1: a session only a terminal with its mod off is on is not resumed: its messages are rejected', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await run.queue('s-1', SUBMIT('c-1'))
      await leave(run, 'i-a')
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(
        run.state(run.attempt('c-1', 1)),
        'rejected',
        'what was queued and not handed out: its record cannot be read',
      )
      assert.equal(await run.queue('s-1', SUBMIT('c-2')), false)
      assert.equal(run.state(run.attempt('c-2', 1)), 'rejected', 'and what comes now')
      record(run, '/u/.claude', 100, 's-1')
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(await run.queue('s-1', SUBMIT('c-named')), false, 'its record names the session')
      record(run, '/u/.claude', 100, 's-2')
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(
        await run.queue('s-1', SUBMIT('c-3')),
        true,
        'its record names another: queued, for a background resume',
      )
      record(run, '/u/.claude', 100, 's-1')
      await register(run, 'i-a2', 100, 1, { loadSeq: 2 })
      assert.deepEqual(await poll(run, 'i-a2', { role: 'standby' }), {
        kind: 'holder',
        takeover: true,
        commands: [again(run, 'c-3', 1)],
      })
    })

    test('rule 1: the last eligible member ending, with one whose mod is off still on the session, rejects the queue', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await register(run, 'i-b', 200, 2)
      await leave(run, 'i-a')
      await run.queue('s-1', SUBMIT('c-1'))
      assert.equal(run.state(run.attempt('c-1', 1)), 'listed', 'i-b can run it')
      run.processes.gone.add(200)
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(
        run.state(run.attempt('c-1', 1)),
        'rejected',
        'found while messages are queued, within LIVENESS_CHECK_MS',
      )
    })

    test('rules 1 and 18: the records read are in the config dirs the mod was installed into and those registrations named', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      record(run, '/u/.claude', 500, 's-1')
      run.processes.gone.add(100)
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(await run.queue('s-1', SUBMIT('c-1')), false, 'a terminal with its mod off, and no eligible member')
      await run.restart()
      assert.equal(await run.queue('s-1', SUBMIT('c-2')), false, 'the store keeps the config dirs registrations named')
      await run.forget()
      // The session is known again by a registration from a config dir of its own, whose process then ends.
      await register(run, 'i-b', 200, 1, { configDir: OTHER_CONFIG_DIR })
      run.processes.gone.add(200)
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(
        await run.queue('s-1', SUBMIT('c-3')),
        true,
        'lost with the store, and the mod installed nowhere this bridge knows',
      )
      const installed = await side.start(t, { installedIn: ['/u/.claude'] })
      await register(installed, 'i-b', 200, 1, { configDir: OTHER_CONFIG_DIR })
      record(installed, '/u/.claude', 500, 's-1')
      installed.processes.gone.add(200)
      await installed.walk(LIVENESS_CHECK_MS)
      assert.equal(await installed.queue('s-1', SUBMIT('c-1')), false, 'where it installed the mod is the bridge’s own')
    })

    test('rule 1: a process Claude Code’s records show on the session, no member, keeps it from being resumed', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await register(run, 'i-b', 200, 1, { sessionId: 's-2' })
      run.processes.gone.add(200)
      await run.walk(LIVENESS_CHECK_MS)
      record(run, '/u/.claude', 500, 's-2')
      await run.walk(UNREGISTERED_MS + LIVENESS_CHECK_MS)
      assert.equal(await run.queue('s-2', SUBMIT('c-1')), false)
      assert.equal(run.state(run.attempt('c-1', 1)), 'rejected')
      run.processes.gone.add(500)
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(await run.queue('s-2', SUBMIT('c-2')), true, 'nobody on s-2: queued, for a background resume')
    })

    test('rule 17: a registration from a pid with no process running makes no member, and is answered `unverified`', async (t) => {
      const run = await side.start(t)
      run.processes.gone.add(300)
      assert.deepEqual(await register(run, 'i-c', 300, 9), { kind: 'unverified' }, 'it cannot have ended already')
      assert.equal(await holderAmong(run, ['i-c']), undefined)
    })

    test('rule 17: a session whose members all ended has no eligible member, and no holder', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await register(run, 'i-b', 200, 2)
      run.processes.gone.add(100)
      run.processes.gone.add(200)
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), undefined)
      record(run, '/u/.claude', 500, 's-1')
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(await run.queue('s-1', SUBMIT('c-1')), false, 'with a terminal on it, nobody can run its messages')
    })

    test('rule 10: a holder that moves to another session hands this one to the member used last of those left', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 1)
      await register(run, 'i-b', 200, 2)
      const waiting = poll(run, 'i-a', { role: 'standby' })
      await run.walk(0)
      await register(run, 'i-b', 200, 2, { sessionId: 's-2' })
      assert.deepEqual(await waiting, { kind: 'register' })
      assert.deepEqual(await register(run, 'i-a', 100, 1), { kind: 'holder', takeover: true, usedAt: 1 })
    })

    test('rule 16: the newest load of a process takes its member over; an older one is answered `replaced`, `void`', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-old', 100, 1, { loadSeq: 5 })
      await register(run, 'i-b', 200, 0)
      await run.queue('s-1', SUBMIT('c-1'))
      await run.queue('s-1', SUBMIT('c-2'))
      await poll(run, 'i-old')
      await start(run, 'i-old', run.attempt('c-1', 1))
      assert.deepEqual(await register(run, 'i-new', 100, 1, { loadSeq: 6 }), {
        kind: 'holder',
        takeover: true,
        usedAt: 1,
      })
      assert.equal(run.state(run.attempt('c-1', 1)), 'unknown', 'what the old load confirmed is unknown')
      assert.deepEqual(await poll(run, 'i-old'), { kind: 'replaced' })
      assert.deepEqual(await start(run, 'i-old', run.attempt('c-2', 1)), {
        decision: 'void',
        again: run.attempt('c-2', 2),
      })
      await done(run, 'i-old', run.attempt('c-1', 1), { outcome: 'accepted' })
      assert.deepEqual(run.resultOf('c-1'), { outcome: 'accepted' }, 'its done is recorded')
      assert.deepEqual(
        await register(run, 'i-late', 100, 1, { loadSeq: 4 }),
        { kind: 'replaced' },
        'an instance with a smaller load order, though it registers later',
      )
      assert.deepEqual(await register(run, 'i-late', 100, 1, { loadSeq: 4 }), { kind: 'replaced' }, 'and stays so')
      assert.deepEqual(await register(run, 'i-tie', 100, 1, { loadSeq: 6 }), {
        kind: 'holder',
        takeover: true,
        usedAt: 1,
      })
      assert.deepEqual(await poll(run, 'i-new'), { kind: 'replaced' }, 'on a tie, the later registration is the newest')
    })

    test('rule 16: an older load that registers a use before it heard it was replaced counts the use for its process', async (t) => {
      const run = await side.start(t)
      const at = CLOCK_START
      await register(run, 'i-a', 100, at, { loadSeq: 1, useSeq: 1 })
      await register(run, 'i-a2', 100, at, { loadSeq: 2, useSeq: 1 })
      await register(run, 'i-b', 200, at + 10, { useSeq: 1 })
      assert.equal(await holderAmong(run, ['i-a2', 'i-b']), 'i-b')
      assert.deepEqual(await register(run, 'i-a', 100, at + 20, { loadSeq: 1, useSeq: 2, fresh: true }), {
        kind: 'replaced',
      })
      assert.deepEqual(await poll(run, 'i-a2', { role: 'standby' }), { kind: 'register' }, 'process 100 was used last')
      assert.equal(await holderAmong(run, ['i-a2', 'i-b']), undefined, 'handed over to it')
      assert.deepEqual(await register(run, 'i-a2', 100, at, { loadSeq: 2, useSeq: 1 }), {
        kind: 'holder',
        takeover: true,
        usedAt: at + 20,
      })
      assert.deepEqual(await register(run, 'i-x', 300, at, { sessionId: 's-7', loadSeq: 0 }), {
        kind: 'holder',
        takeover: true,
        usedAt: at,
      })
    })

    test('rule 1: on a tie the holder stays, or else the member that joined first is chosen', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 5)
      await register(run, 'i-b', 200, 9)
      await register(run, 'i-a', 100, 9)
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), 'i-b', 'the holder stays, though it joined later')
      await register(run, 'i-c', 300, 20)
      await leave(run, 'i-c')
      assert.deepEqual(await poll(run, 'i-a', { role: 'standby' }), { kind: 'register' }, 'no holder among the tied')
    })

    test('rule 2: a use observed USE_ON_THE_SPOT_MS before it arrives is still on the spot', async (t) => {
      const run = await side.start(t)
      const at = CLOCK_START
      await register(run, 'i-a', 100, at + 10)
      const then = at - USE_ON_THE_SPOT_MS
      assert.deepEqual(await register(run, 'i-b', 200, then, { fresh: true, useSeq: 1, observedAt: then }), {
        kind: 'holder',
        takeover: true,
        usedAt: at + 11,
      })
    })

    test('rule 3: a `used` event from a member that does not hold changes nothing', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 5)
      await register(run, 'i-b', 200, 9)
      assert.deepEqual(await events(run, 'i-a', [{ seq: 1, kind: 'used', usedAt: 50, useSeq: 1 }]), {}, 'not adopted')
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), 'i-b')
    })

    test('rule 4: the holder’s poll is answered at once when its takeover is not the bridge’s', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 5)
      const takeover = run.takeoverOf('s-1')
      let answered: unknown
      void call(run, pollPath('s-1'), {
        instanceId: 'i-a',
        role: 'holder',
        takeover: !takeover,
        held: [],
        running: [],
      }).then((answer) => {
        answered = answer
      })
      await run.walk(0)
      assert.deepEqual(answered, { kind: 'holder', takeover, commands: [] })
    })

    test('rule 4: a takeover set from Feishu answers the holder’s held poll at once', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 5)
      const held = poll(run, 'i-a')
      await run.walk(0)
      await run.setTakeover('s-1', false)
      assert.deepEqual(await held, { kind: 'holder', takeover: false, commands: [] })
    })

    test('rules 5, 7 and 16: what a replaced load confirmed is unknown, asked again it is queued anew; only its finished count', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-b', 200, 1)
      await run.queue('s-1', SUBMIT('c-0'))
      await poll(run, 'i-b')
      await start(run, 'i-b', run.attempt('c-0', 1))
      await register(run, 'i-old', 100, 5, { loadSeq: 5 })
      for (const id of ['c-1', 'c-2', 'c-3']) await run.queue('s-1', SUBMIT(id))
      await poll(run, 'i-old')
      for (const key of ['c-1', 'c-2', 'c-3']) await start(run, 'i-old', run.attempt(key, 1))
      await register(run, 'i-new', 100, 5, { loadSeq: 6 })
      assert.equal(run.state(run.attempt('c-0', 1)), 'confirmed', 'what another process confirmed stays its')
      assert.deepEqual(
        ['c-1', 'c-2', 'c-3'].map((key) => run.state(run.attempt(key, 1))),
        ['unknown', 'unknown', 'unknown'],
      )
      const unfinished: Unfinished[] = [
        { id: run.attempt('c-1', 1), phase: 'finished', result: { outcome: 'accepted' } },
        { id: run.attempt('c-2', 1), phase: 'running' },
      ]
      assert.deepEqual(await register(run, 'i-old', 100, 5, { loadSeq: 5, unfinished }), { kind: 'replaced' })
      assert.deepEqual(run.resultOf('c-1'), { outcome: 'accepted' })
      assert.equal(run.state(run.attempt('c-2', 1)), 'unknown', 'running, as far as anyone knows')
      assert.deepEqual(await start(run, 'i-new', run.attempt('c-3', 1)), { decision: 'void' })
      assert.equal(run.latest('c-3'), run.attempt('c-3', 1), 'asked by an instance that never confirmed it, it stays')
      assert.deepEqual(await start(run, 'i-old', run.attempt('c-3', 1)), {
        decision: 'void',
        again: run.attempt('c-3', 2),
      })
      assert.equal(run.latest('c-3'), run.attempt('c-3', 2), 'asked again, it ran nothing: a new attempt')
      await done(run, 'i-old', run.attempt('c-3', 1), { outcome: 'accepted' })
      assert.equal(run.resultOf('c-3'), undefined, 'an attempt replaced by another takes no result')
      const used = { sessionId: 's-9', loadSeq: 5, fresh: true, useSeq: 9 }
      assert.deepEqual(await register(run, 'i-old', 100, 7, used), { kind: 'replaced' })
      assert.equal(
        await holderAmong(run, ['i-old', 'i-new'], 's-9'),
        undefined,
        'no member is made for it where its process has none',
      )
    })

    test('rules 5 and 7: a command listed as running stays confirmed; one standing by may ask again about one it asked before', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 5)
      await run.queue('s-1', SUBMIT('c-1'))
      await poll(run, 'i-a')
      await start(run, 'i-a', run.attempt('c-1', 1))
      await register(run, 'i-a', 100, 5, { unfinished: [{ id: run.attempt('c-1', 1), phase: 'running' }] })
      assert.equal(run.state(run.attempt('c-1', 1)), 'confirmed')
      assert.equal(run.resultOf('c-1'), undefined)
      await run.queue('s-1', SUBMIT('c-2'))
      await poll(run, 'i-a', { held: [run.attempt('c-1', 1)] })
      await start(run, 'i-a', run.attempt('c-2', 1))
      await done(run, 'i-a', run.attempt('c-2', 1), { outcome: 'accepted' })
      await register(run, 'i-a', 100, 5, { unfinished: [{ id: run.attempt('c-1', 1), phase: 'running' }] })
      assert.equal(run.latest('c-2'), run.attempt('c-2', 1), 'one reported is not queued again for not being listed')
      await register(run, 'i-b', 200, 9)
      assert.deepEqual(await poll(run, 'i-a'), { kind: 'standby', holderPid: 200, takeover: true })
      const waiting = poll(run, 'i-a', { role: 'standby' })
      await run.walk(POLL_HOLD_MS)
      await waiting
      assert.deepEqual(
        await start(run, 'i-a', run.attempt('c-1', 1)),
        { decision: 'void', again: run.attempt('c-1', 2) },
        'its answer was lost: it asks again whatever its role',
      )
    })

    test('what nobody knows: a leave changes nothing, a poll is asked to register, a done is acknowledged', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 5)
      await leave(run, 'i-x')
      await leave(run, 'i-a', 's-9')
      assert.equal(await holderAmong(run, ['i-a']), 'i-a')
      assert.deepEqual(await poll(run, 'i-x', { sessionId: 's-9', role: 'standby' }), { kind: 'register' })
      assert.deepEqual(await poll(run, 'i-a', { sessionId: 's-9', role: 'standby' }), { kind: 'register' })
      const used = { instanceId: 'i-a', events: [{ seq: 1, kind: 'used', usedAt: 50, useSeq: 1 }] }
      assert.deepEqual(await call(run, eventsPath('s-9'), used), {})
      assert.equal(await holderAmong(run, ['i-a', 'i-x'], 's-9'), undefined)
      assert.deepEqual(await done(run, 'i-a', 'c-nobody', { outcome: 'accepted' }), {})
      assert.equal(run.resultOf('c-nobody'), undefined)
    })

    test('rule 12: hello is answered with the protocol version and the bridge’s own; a wrong token gets 401 everywhere', async (t) => {
      const run = await side.start(t)
      const hello = (await call(run, HELLO_PATH, { protocol: PROTOCOL_VERSION + 1, modVersion: '9' })) as {
        protocol: number
        bridgeVersion: unknown
      }
      assert.deepEqual([hello.protocol, typeof hello.bridgeVersion], [PROTOCOL_VERSION, 'string'])
      for (const path of [HELLO_PATH, SESSIONS_PATH, pollPath('s-1'), leavePath('s-1')]) {
        assert.equal((await run.request(path, '{}', 'other')).status, 401, path)
      }
    })

    test('the takeover is off for a session nobody set it for, unless the bridge starts so; set for one, it stays', async (t) => {
      const off = await side.start(t, { takeover: false })
      assert.deepEqual(await register(off, 'i-a', 100, 1), { kind: 'holder', takeover: false, usedAt: 1 })
      const run = await side.start(t)
      await run.setTakeover('s-1', false)
      assert.deepEqual(await register(run, 'i-a', 100, 1), { kind: 'holder', takeover: false, usedAt: 1 })
      assert.deepEqual(await register(run, 'i-b', 200, 1, { sessionId: 's-2' }), {
        kind: 'holder',
        takeover: true,
        usedAt: 1,
      })
    })

    test('a request the bridge cannot read is answered with an error, not cut', async (t) => {
      const run = await side.start(t)
      const { status } = await run.request(SESSIONS_PATH, '{')
      assert.ok(status >= 400 && status < 600, String(status))
    })

    test('a message not sent stands as its own latest attempt; an unknown id has no session', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 900, 1, { sessionId: 's-9' })
      await leave(run, 'i-a', 's-9')
      await run.walk(LIVENESS_CHECK_MS)
      assert.equal(await run.queue('s-9', SUBMIT('c-1')), false)
      assert.equal(run.latest('c-1'), run.attempt('c-1', 1))
      assert.equal(run.state(run.attempt('c-1', 1)), 'rejected')
      assert.equal(run.sessionOf('c-none'), undefined)
      assert.equal(run.state('c-none'), undefined)
    })

    test('rule 16: an older load that registers for a session where its process is no member changes nothing there', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-q', 200, 1, { sessionId: 's-2' })
      await register(run, 'i-new', 100, 5, { loadSeq: 2 })
      const late = { sessionId: 's-2', loadSeq: 1, fresh: true, useSeq: 4 }
      assert.deepEqual(await register(run, 'i-old', 100, 9, late), { kind: 'replaced' })
      assert.equal(await holderAmong(run, ['i-q'], 's-2'), 'i-q')
    })

    test('rule 2: a `used` sent again after a newcomer tied the holder does not raise the holder’s time again', async (t) => {
      const run = await side.start(t)
      await register(run, 'i-a', 100, 10, { useSeq: 1 })
      const used = [{ seq: 1, kind: 'used', usedAt: 20, useSeq: 2 }] as const
      assert.deepEqual(await events(run, 'i-a', used), { used: { useSeq: 2, usedAt: 20 } })
      await register(run, 'i-b', 200, 20)
      assert.equal(await holderAmong(run, ['i-a', 'i-b']), 'i-a', 'a tie: the holder stays')
      assert.deepEqual(await events(run, 'i-a', used), { used: { useSeq: 2, usedAt: 20 } })
    })

    if (side.real) realOnly(side)
  })
}
