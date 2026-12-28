// The `spawn` service and what follows it (spec §4.3 `spawn`, §4.4 "开会话路径", §6.2, §7.7): the core asks the adapter
// of an agent through `agent.adapter` to resume a session in the background, or to start a new one, and the adapter
// answers only that it started (a new one with its launch ticket), or why it failed at once. Whether it worked shows by
// the session registering: a resumed one attaches (src/core/sessions.ts, `setLiveness`), a new one registers carrying
// its ticket or the name it was started with, each within the wait's limit (src/core/waits.ts).
//
// A form's first message opens its session in two steps, since making a topic is a network call that no synchronous
// transaction may hold: the session's registration, in its own transaction, records the session on the message as
// arrived ("会话已到、待建话题") and turns its takeover on; then, outside any transaction, the topic is made
// (`bindings.ensure`), and in one transaction the message is marked bound and decided again as any message on its
// session would be. Until it is bound, its place is the spawn's progress, never the decision's "no topic" row.

import { createHash } from 'node:crypto'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { agentAdapter } from '../host/contract.ts'
import { ensureBinding } from './bindings.ts'
import { text } from './columns.ts'
import { commandId, inboundRow, moveTo, readInbound, type Value, waitingRows } from './inbound-rows.ts'
import type { AdapterAnswer, AdapterRequest, Failed, Inbound, Launched, Spawn, SpawnRequest, Started } from './model.ts'
import type { Parts } from './parts.ts'
import { settleWaits } from './routing.ts'
import { setTakeover } from './takeover.ts'
import { armWait, WAITS } from './waits.ts'

/** The `spawn` service as plugins call it. */
export interface SpawnService {
  /**
   * Asks the adapter of `request.agent` to start a session in the background, with no message; resolves to its launch
   * ticket, or why it failed at once (no adapter answers, or it throws, or it says so). Whether it worked shows by the
   * session registering with the ticket. A form's first message goes through `inbound.claimSpawn` instead, which
   * starts its session and follows it to its topic.
   */
  newSession(request: SpawnRequest): Promise<Launched>
  /** Asks the adapter of the session's agent to resume it in the background; resolves to started, or why it failed. */
  resume(sessionId: string): Promise<Started>
}

export class Spawner implements SpawnService {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  newSession(request: SpawnRequest): Promise<Launched> {
    return newSession(this.parts, request)
  }

  resume(sessionId: string): Promise<Started> {
    return resume(this.parts, sessionId)
  }
}

/**
 * Asks the adapter of `agent` through `agent.adapter`; no adapter answering, or one that throws, is a failure saying
 * so.
 */
export async function ask(parts: Parts, agent: string, request: AdapterRequest): Promise<AdapterAnswer> {
  try {
    return await called(parts, agent, request)
  } catch (error) {
    return thrown(error)
  }
}

/** What the adapter of `agent` answers through `agent.adapter`; no adapter answering is a failure saying so. */
async function called(parts: Parts, agent: string, request: AdapterRequest): Promise<AdapterAnswer> {
  return (await parts.hooks.call(agentAdapter, agent, request)) ?? { failed: `no agent adapter answers for ${agent}` }
}

/** A call of `agent.adapter` that rejected: a failure saying what with. */
function thrown(error: unknown): AdapterAnswer {
  return { failed: error instanceof Error ? error.message : String(error) }
}

/**
 * Asks the adapter of `sessionId`'s agent to resume it in the background. Fails at once, saying why, when the session
 * is not registered (no agent to ask), no adapter answers for its agent, the adapter says it failed or answers with a
 * launch ticket, or it throws. A call the kernel aborted counts as started (`abortedResume`).
 */
export async function resume(parts: Parts, sessionId: string): Promise<Started> {
  const agent = parts.db.prepare('SELECT agent FROM sessions WHERE session_id = ?').get(sessionId)?.['agent']
  if (typeof agent !== 'string') return failed(`session ${sessionId} is not registered`)
  const answer = await askResume(parts, agent, sessionId)
  if (answer === true) return { outcome: 'started' }
  return failed(
    'failed' in answer ? answer.failed : `the adapter of ${agent} answered a resume with ${JSON.stringify(answer)}`,
  )
}

/** Why no session is opened in a directory that is not let into Feishu (`security.dirs`). */
const NOT_LET_IN = '这个目录没有设为可以进飞书（电脑上 config.yaml 的 security.dirs）'

/**
 * Asks the adapter of `request.agent` to start a session in the background, with no message. Fails at once, saying
 * why, when the directory is not let into Feishu, no adapter answers, it throws, it says it failed, or it answers
 * anything else but a launch ticket.
 */
export async function newSession(parts: Parts, request: SpawnRequest): Promise<Launched> {
  const { agent, cwd, name } = request
  if (!parts.admits(cwd)) return failed(NOT_LET_IN)
  const answer = await ask(parts, agent, { op: 'spawn', cwd, name })
  if (answer !== true && 'ticket' in answer) return { outcome: 'launched', ticket: answer.ticket }
  return failed(answer !== true && 'failed' in answer ? answer.failed : `the adapter of ${agent} gave no launch ticket`)
}

/**
 * Asks the adapter of `agent` to resume `sessionId`, as `ask` does, but for a call the kernel aborted (ABORTED: a
 * reload or the bridge stopping retired the adapter past the drain while it watched the resume, spec §7.7), which is
 * started: the resume may well have begun, so its messages wait for the session within the resume's limit, as after
 * `true` (spec §4.3 "续接", M6 ticket 43). Logged as `spawn.resume-aborted`. Any other rejection is a failure.
 */
async function askResume(parts: Parts, agent: string, sessionId: string): Promise<AdapterAnswer> {
  const request: AdapterRequest = { op: 'resume', sessionId }
  try {
    return await called(parts, agent, request)
  } catch (error) {
    if (!abortedResume(error)) return thrown(error)
    parts.log.write('warn', 'spawn.resume-aborted', { session: sessionId, error })
    return true
  }
}

/** Whether a call was rejected because the kernel aborted it, not because its handler threw (HANDLER) or else. */
function abortedResume(error: unknown): boolean {
  return error instanceof KernelError && error.code === 'ABORTED'
}

function failed(reason: string): Failed {
  return { outcome: 'failed', reason }
}

/**
 * Starts resuming `sessionId` unless a resume of it is in flight: one started less than the resume's limit ago, which
 * neither failed at once nor ended with the session attaching (`Parts.resumes`). Messages that come meanwhile wait for
 * that one; once its limit passes, the next message starts another (spec §7.7: a resume that fails may say nothing).
 * Call it after the commit that queued the message, so that a rolled back one starts nothing.
 */
export function resumeOnce(parts: Parts, sessionId: string): void {
  const now = parts.clock.now()
  const started = parts.resumes.get(sessionId)
  if (started !== undefined && now - started < WAITS.resume.limitMs) return
  parts.resumes.set(sessionId, now)
  void startResume(parts, sessionId)
}

/**
 * Resumes `sessionId` for the messages queued on it (spec §4.4: the session `detached`): a resume that fails at once
 * fails every message of the session still waiting for a resume, with the adapter's reason, since none of them has
 * anything left to wait for. A store closed meanwhile, or a write that fails, is logged, never thrown: it runs after a
 * commit.
 */
async function startResume(parts: Parts, sessionId: string): Promise<void> {
  const started = await resume(parts, sessionId)
  if (started.outcome === 'started') return
  parts.resumes.delete(sessionId)
  if (!parts.db.isOpen) return
  const reason = JSON.stringify({ code: 'resume-failed', text: started.reason })
  try {
    parts.commits.run(() => {
      for (const row of waitingRows(parts, sessionId, ['resume'])) moveTo(parts, row.key, 'failed', { reason })
    })
  } catch (error) {
    parts.log.write('error', 'spawn.resume-failed', { session: sessionId, error })
  }
}

/** A form's session not yet asked of the adapter: what to start, nothing more (spec §4.2 `inbound.spawn`). */
export function pendingSpawn({ agent, cwd, shared }: Pick<Spawn, 'agent' | 'cwd' | 'shared'>): Spawn {
  const fresh = { agent, cwd, progress: 'pending', name: null, startedAt: null, ticket: null } as const
  return shared === true ? { ...fresh, shared } : fresh
}

/**
 * The columns that open a new session again for `row` when "重新发送" gives it a new attempt (spec §4.4 "迟到的注册"):
 * a form's message whose session never registered starts another, its earlier launch ticket no longer recognised; one
 * whose session registered goes into that session, and keeps its spawn.
 */
export function renewSpawn(row: Inbound): Record<string, Value> {
  return row.spawn === null || row.sessionId !== null ? {} : { spawn: JSON.stringify(pendingSpawn(row.spawn)) }
}

/** How much of the first sentence the session's name begins with, in characters. */
const NAMED_BY = 20

/**
 * The name a form's message opens its session with (spec §4.4 "落库"): the start of what the person said, by which they
 * tell its topic from the others, and 8 hex digits of the attempt's command id, so that each attempt names its own
 * session and the adapter can find it by name (spec §7.8). It is an argument of a command, so it never begins with `-`.
 */
export function sessionName({ key, attempt, text }: Pick<Inbound, 'key' | 'attempt' | 'text'>): string {
  const said = text.replaceAll(/[\s\p{Cc}]+/gu, ' ').replace(/^[ -]+/, '')
  const start = Array.from(said).slice(0, NAMED_BY).join('').trim()
  const code = createHash('sha256').update(commandId(key, attempt)).digest('hex').slice(0, 8)
  return `${start === '' ? 'feishu' : start} ${code}`
}

/**
 * Opens the session of `row`, a form's message past interception, sending `sendText` once it is ready: the spawn's
 * name and start are recorded, and the message is `queued` waiting for the new session, 2 minutes from now; once that
 * commits, the timer of its limit is armed and the adapter asked. Written before the adapter is asked, so that a
 * message left `received` by a crash surely started nothing; with the other columns in `more` (a slash command's
 * `inbound.move`). Call it inside a transaction.
 */
export function startSpawn(
  parts: Parts,
  row: Inbound,
  spawn: Spawn,
  sendText: string,
  more: Record<string, Value> = {},
): Inbound {
  const now = parts.clock.now()
  const name = sessionName(row)
  const launching: Spawn = { ...spawn, progress: 'launching', name, startedAt: now, ticket: null }
  const set = {
    ...more,
    send_text: sendText,
    spawn: JSON.stringify(launching),
    waiting_since: now,
    waiting_for: 'spawn',
  }
  const queued = moveTo(parts, row.key, 'queued', set)
  parts.commits.after(() => {
    armWait(parts, { key: row.key, waitingFor: 'spawn', waitingSince: now })
    void launch(parts, row.key, row.attempt, { agent: spawn.agent, cwd: spawn.cwd, name })
  })
  return queued
}

/**
 * Asks the adapter to start the session of attempt `attempt` of `key`, and records its answer. A store closed
 * meanwhile, or a write that fails, is logged, never thrown: it runs after a commit.
 */
async function launch(parts: Parts, key: string, attempt: number, request: SpawnRequest): Promise<void> {
  const launched = await newSession(parts, request)
  if (!parts.db.isOpen) return
  try {
    parts.commits.run(() => {
      launchAnswered(parts, key, attempt, launched)
    })
  } catch (error) {
    parts.log.write('error', 'spawn.launch-unrecorded', { error, detail: { key } })
  }
}

/**
 * The adapter answered the launch of attempt `attempt` of `key`; nothing changes unless the message still stands as
 * that attempt and its spawn is still launching: an attempt asks for one launch, and a session that registered by its
 * name before this answer has arrived already, which an answer, either way, never sets back. Failed at once: the
 * message fails, saying why, if it still waits for its session. Started: the ticket is recorded whatever the message's
 * state, so that a session registering late is still recognised (spec §4.4 "迟到的注册"). Call it inside a transaction.
 */
function launchAnswered(parts: Parts, key: string, attempt: number, launched: Launched): void {
  const row = inboundRow(parts, key)
  if (row?.attempt !== attempt || row.spawn === null) return
  if (row.spawn.progress !== 'launching') return
  if (launched.outcome === 'failed') {
    const reason = JSON.stringify({ code: 'spawn-failed', text: launched.reason })
    if (row.waitingFor === 'spawn') moveTo(parts, key, 'failed', { reason })
    return
  }
  const spawn: Spawn = { ...row.spawn, progress: 'launched', ticket: launched.ticket }
  parts.db.prepare('UPDATE inbound SET spawn = ? WHERE key = ?').run(JSON.stringify(spawn), key)
}

/**
 * `sessionId` registered carrying its launch ticket or the name it was started with, or both (spec §4.4 "开会话路径",
 * step 1; §7.8): the form's message whose spawn has that ticket or that name and has recorded no session yet, whatever
 * its state, records the session as arrived, and the session is taken over; its topic is made once that commits. Each
 * launch is recognised once: a message that recorded a session already is left alone, so that a registration again
 * does not turn the takeover back on. The name is in the store before the adapter is asked, so a session that
 * registers before the adapter's answer, or again after a restart lost that answer, is still recognised by it. Call it
 * inside a transaction.
 */
export function spawnRegistered(parts: Parts, sessionId: string, ticket: string | null, name: string | null): void {
  const rows = parts.db
    .prepare(
      `SELECT * FROM inbound WHERE session_id IS NULL AND json_valid(spawn)
         AND (spawn ->> '$.ticket' = :ticket OR spawn ->> '$.name' = :name) ORDER BY key`,
    )
    .all({ ticket, name })
    .map(readInbound)
  for (const row of rows) if (row.spawn !== null) arrive(parts, row.key, row.spawn, sessionId)
}

/**
 * The session of the form's message `key` registered: the message records it as arrived, its takeover is turned on,
 * and once that commits its topic is made. Call it inside a transaction.
 */
function arrive(parts: Parts, key: string, spawn: Spawn, sessionId: string): void {
  const arrived: Spawn = { ...spawn, progress: 'arrived' }
  parts.db
    .prepare('UPDATE inbound SET session_id = ?, spawn = ? WHERE key = ?')
    .run(sessionId, JSON.stringify(arrived), key)
  if (!setTakeover(parts, sessionId, true, 'spawn').enabled) {
    // The directories were changed while it started.
    const reason = JSON.stringify({ code: 'spawn-failed', text: NOT_LET_IN })
    if (inboundRow(parts, key)?.waitingFor === 'spawn') moveTo(parts, key, 'failed', { reason })
    return
  }
  parts.commits.after(() => {
    void bindNew(parts, key, sessionId)
  })
}

/**
 * Makes the topic of `sessionId`, the session the form's message `key` opened (step 2), and records what came of it.
 * A store closed meanwhile, or a write that fails, is logged, never thrown: it runs after a commit, or at the start.
 */
export async function bindNew(parts: Parts, key: string, sessionId: string): Promise<void> {
  let failure: string | undefined
  try {
    await ensureBinding(parts, sessionId)
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  if (!parts.db.isOpen) return
  try {
    parts.commits.run(() => {
      topicMade(parts, key, sessionId, failure)
    })
  } catch (error) {
    parts.log.write('error', 'spawn.topic-unrecorded', { session: sessionId, error, detail: { key } })
  }
}

/**
 * The topic of the session the form's message `key` opened was made, or failed with `failure`; nothing changes unless
 * the message still records that session (it may have taken a new attempt meanwhile). Made: the message is bound, and
 * what of the session waits for it is decided again, as any message on the session would be. Failed: logged, and the
 * message fails, saying why, when it still waits; it stays arrived, so that the start makes the topic again. Call it
 * inside a transaction.
 */
function topicMade(parts: Parts, key: string, sessionId: string, failure: string | undefined): void {
  const row = inboundRow(parts, key)
  if (row?.sessionId !== sessionId || row.spawn === null) return
  if (failure !== undefined) {
    parts.log.write('warn', 'spawn.topic-failed', { session: sessionId, detail: { key, error: failure } })
    const reason = JSON.stringify({ code: 'topic-failed', text: failure })
    if (row.waitingFor === 'spawn') moveTo(parts, key, 'failed', { reason })
    return
  }
  const bound: Spawn = { ...row.spawn, progress: 'bound' }
  parts.db.prepare('UPDATE inbound SET spawn = ? WHERE key = ?').run(JSON.stringify(bound), key)
  settleWaits(parts, sessionId, ['spawn'])
}

/**
 * At the start (spec §4.4 "开会话路径": "重启后按 spawn 进度接着做"): the topic of every session a form's message
 * recorded as arrived is made again; the messages still waiting for their session to register go on counting their
 * limit with the other waits (`restoreWaits`), and no launch is asked again.
 */
export function resumeTopics(parts: Parts): void {
  const rows = parts.db
    .prepare(
      `SELECT key, session_id FROM inbound
         WHERE session_id IS NOT NULL AND json_valid(spawn) AND spawn ->> '$.progress' = 'arrived' ORDER BY key`,
    )
    .all()
  for (const row of rows) {
    const r = { table: 'inbound', row }
    void bindNew(parts, text(r, 'key'), text(r, 'session_id'))
  }
}
