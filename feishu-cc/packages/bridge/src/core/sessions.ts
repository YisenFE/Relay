// The `sessions` service (spec §4.3): the sessions an agent adapter registers, whether a process holds each open, what
// each is doing, and forgetting one. Ticket 33 writes the fields and raises their events; ticket 35 decides again what
// waited for a change of liveness; ticket 36 deals with the messages nobody confirmed when a fact changes
// (src/core/changes.ts) and adds `forget`; ticket 37 recognises by its launch ticket a session the core opened for a
// form's first message (src/core/spawn.ts), and M6 ticket 22 by its name too; ticket 40 passes on neutral updates
// (`update`); M6 ticket 17 adds whether the session's holder answers (`setHolding`), M6 ticket 21 a process moving to
// another session (`moved`, src/core/landing.ts).

import { holdingReported, livenessReported, withdrawAll } from './changes.ts'
import { integer, json, oneOf, orNull, type Read, type Row, stringList, text } from './columns.ts'
import {
  ACTIVITIES,
  type ActivityUpdate,
  type Answer,
  type History,
  type Holding,
  HOLDINGS,
  LIVENESSES,
  type Liveness,
  type Registration,
  type Session,
  SESSION_KINDS,
  type SessionMove,
  type SessionMoved,
  type SessionUpdate,
  type TurnEnd,
} from './model.ts'
import { sessionMoved } from './landing.ts'
import { type Parts, Refused } from './parts.ts'
import { ask, spawnRegistered } from './spawn.ts'
import { endUnadmitted } from './takeover.ts'

/** The `sessions` service as plugins call it. */
export interface SessionsService {
  /**
   * Registers a session, or updates what its registration says, a forgotten one no longer forgotten; raises
   * `session.registered`. A registration carrying the launch ticket or the name of a form's message that has recorded
   * no session yet is that message's session (spec §4.4 "开会话路径"): in this transaction the message records it as
   * arrived and the session is taken over, and once it commits the session's topic is made. The ticket is not stored on
   * the session.
   */
  upsert(registration: Registration): Session
  /**
   * The session is called `name` from now on; raises `session.renamed` when it was called otherwise, or nothing. A
   * registration names only one that has no name. Nothing for a session the core does not know.
   */
  rename(sessionId: string, name: string): void
  /**
   * Writes whether a process holds the session open, the adapter's report of it; raises `session.liveness` when it
   * changed. When it changed, or it is the first report since the core was made or the adapter last stopped, the
   * session's messages nobody confirmed follow (spec §4.4 "事实变化时"): attached, what waited for a resume or the
   * report is decided again (the resume in flight ends), and what was handed out stops counting its 30 seconds;
   * blocked, all of them are turned away; detached, the `sent` ones go back to `queued` and the session is resumed.
   * They follow at once when the host has said the adapter of the session's agent runs; a report made before that, in
   * the adapter's setup(), is recorded and they follow when the host says so (`Core.adapterChanged`, ticket 54).
   */
  setLiveness(sessionId: string, liveness: Liveness): Session
  /**
   * Writes whether the session's holder answers (spec §4.4 "M6 加的行", "持有者答不答"), the adapter's report of it, and
   * since when; only when it changed, and raises nothing. The session's messages nobody confirmed follow: on `handover`
   * what was handed out, and what waited for the holder, wait for the handover, 30 seconds from now; on `silent` they
   * wait for the holder to answer, 30 seconds from now, the moment it was judged; on `answering` what was handed out
   * stops counting, and what waited for the handover or the holder is decided again. They follow at once when the host
   * has said the adapter of the session's agent runs; a report made before that, in the adapter's setup(), is recorded
   * and they follow when the host says so, a handover counting from then (`Core.adapterChanged`, as for
   * `setLiveness`). Becoming detached or blocked clears it.
   */
  setHolding(sessionId: string, holding: Holding): Session
  /**
   * A process that was on `move.from` registers `move.to` (spec §4.3 "M6 的改动"); the adapter calls it in that
   * registration's transaction, once `to` is registered, with every instance the process used on `from`. A move from
   * Feishu on `from` that one of them confirmed, running or reported run within its 30 seconds, lands (spec §9.7 step
   * 2): what waits behind it moves to `to` and is decided there, the topic is bound to `to`, the takeover carried and
   * `from`'s turned off; `to` bound already, what waits behind it fails (`moved-to-bound`). Raises `session.moved`,
   * saying whether the topic followed, and returns that. Refused for a `to` not registered or equal to `from`.
   */
  moved(move: SessionMove): SessionMoved
  /**
   * Writes what the session is doing; raises `session.state` when it changed. An update that ends a turn (`ended`)
   * raises `turn.completed`, and when the turn was interrupted, every message of the session nobody confirmed is
   * turned away ("回合已被中断", protocol rule 8), unless the core interrupted that turn itself (`delivery.cancel`),
   * which turned them away already. An update naming another turn forgets which one the core interrupted.
   */
  setState(sessionId: string, update: ActivityUpdate): Session
  /**
   * Passes on a neutral update of the session (spec §6.1 "会话更新"): raises `session.update`, on the session's scope,
   * and stores nothing. Inside a plugin's transaction it goes out when that commits, and not when it rolls back.
   */
  update(sessionId: string, update: SessionUpdate): void
  /**
   * Forgets the session (spec §9.6): it leaves `list`, its messages nobody confirmed fail, and so does any message
   * decided on it afterwards, until it registers again; raises `session.forgotten`. Forgetting it again changes nothing.
   * Its liveness, takeover and binding stay.
   */
  forget(sessionId: string): Session
  /**
   * Reads back the session's transcript through its agent's adapter (M7): the updates of the turn `promptId`, or, null,
   * of the whole session, and the uuid of its last entry. Undefined when it cannot be read, the reason logged. The hook
   * `agent.adapter` is the host's, which no plugin may call: a plugin that shows output asks here.
   */
  history(sessionId: string, promptId: string | null): Promise<History | undefined>
  /**
   * What the session's agent answers the slash command `text` with, without its terminal; undefined when it is not a
   * command it answers itself, or cannot, the reason logged.
   */
  answer(sessionId: string, text: string): Promise<Answer | undefined>
  /**
   * What the smallest model of the session's agent says to `text`, taken as `system` tells it to, on the session's own
   * account and beside the session, which goes on as it is; undefined when it said nothing, the reason logged.
   */
  ask(sessionId: string, system: string, text: string): Promise<string | undefined>
  get(sessionId: string): Session | undefined
  /** The sessions Feishu may be told of, by id: those not forgotten whose directory is let in (`admits`). */
  list(): readonly Session[]
  /** Every session not forgotten, by id, also those Feishu must not be told of: for keeping books, not for showing. */
  all(): readonly Session[]
  /** Whether Feishu may be told of the sessions opened in the directory `cwd` (`security.dirs`, spec §17). */
  admits(cwd: string): boolean
}

export class Sessions implements SessionsService {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  upsert(registration: Registration): Session {
    return this.parts.commits.run(() => {
      const r = registration
      this.parts.db
        .prepare(
          `INSERT INTO sessions (session_id, agent, config_dir, cwd, transcript_path, kind, capabilities, name, last_seen)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (session_id) DO UPDATE SET agent = excluded.agent, config_dir = excluded.config_dir,
             cwd = excluded.cwd, transcript_path = excluded.transcript_path, kind = excluded.kind,
             capabilities = excluded.capabilities, name = COALESCE(sessions.name, excluded.name), last_seen = excluded.last_seen,
             forgotten_at = NULL`,
        )
        .run(
          r.sessionId,
          r.agent,
          r.configDir,
          r.cwd,
          r.transcriptPath,
          r.kind,
          JSON.stringify(r.capabilities),
          r.name,
          this.parts.clock.now(),
        )
      const session = this.known(r.sessionId)
      this.parts.commits.raise({ hook: 'session.registered', session })
      spawnRegistered(this.parts, r.sessionId, r.ticket ?? null, r.name)
      // A session opened again elsewhere may have left the directories let into Feishu.
      endUnadmitted(this.parts)
      return session
    })
  }

  rename(sessionId: string, name: string): void {
    this.parts.commits.run(() => {
      const { changes } = this.parts.db
        .prepare('UPDATE sessions SET name = :name WHERE session_id = :id AND name IS NOT :name')
        .run({ name, id: sessionId })
      if (changes !== 0) this.parts.commits.raise({ hook: 'session.renamed', sessionId, name })
    })
  }

  /** Becoming detached records since when (spec §4.2 `detached_since`); staying detached keeps it; anything else clears it. */
  setLiveness(sessionId: string, liveness: Liveness): Session {
    return this.parts.commits.run(() => {
      const before = this.known(sessionId)
      const first = !this.reported(sessionId)
      this.parts.db
        .prepare(
          `UPDATE sessions SET liveness = :liveness, reported = 1,
             detached_since = CASE WHEN :liveness <> 'detached' THEN NULL
                                   WHEN liveness = 'detached' THEN detached_since ELSE :now END
           WHERE session_id = :id`,
        )
        .run({ liveness, now: this.parts.clock.now(), id: sessionId })
      const changed = before.liveness !== liveness
      if (changed) this.parts.commits.raise({ hook: 'session.liveness', sessionId, liveness })
      if ((changed || first) && this.parts.running.has(before.agent)) livenessReported(this.parts, sessionId, liveness)
      return this.known(sessionId)
    })
  }

  setHolding(sessionId: string, holding: Holding): Session {
    return this.parts.commits.run(() => {
      const before = this.known(sessionId)
      if (before.holding === holding) return before
      const since = this.parts.clock.now()
      this.parts.db
        .prepare('UPDATE sessions SET holding = ?, holding_since = ? WHERE session_id = ?')
        .run(holding, since, sessionId)
      if (this.parts.running.has(before.agent)) holdingReported(this.parts, sessionId, { value: holding, since })
      return this.known(sessionId)
    })
  }

  moved(move: SessionMove): SessionMoved {
    return this.parts.commits.run(() => {
      this.known(move.to)
      if (move.from === move.to) throw new Refused(`session ${move.from} cannot move from ${move.from} to itself`)
      return sessionMoved(this.parts, move)
    })
  }

  setState(sessionId: string, update: ActivityUpdate): Session {
    return this.parts.commits.run(() => {
      const before = this.known(sessionId)
      const { state, waitingFor, promptId, ended } = update
      this.parts.db
        .prepare('UPDATE sessions SET state = ?, waiting_for = ?, prompt_id = ? WHERE session_id = ?')
        .run(state, waitingFor, promptId, sessionId)
      if (this.parts.cancelled.get(sessionId) !== promptId) this.parts.cancelled.delete(sessionId)
      if (activityChanged(before, update))
        this.parts.commits.raise({ hook: 'session.state', sessionId, state, waitingFor, promptId })
      if (ended !== undefined) this.turnEnded(sessionId, promptId, ended)
      return this.known(sessionId)
    })
  }

  update(sessionId: string, update: SessionUpdate): void {
    this.parts.commits.run(() => {
      this.known(sessionId)
      this.parts.commits.raise({ hook: 'session.update', sessionId, update })
    })
  }

  forget(sessionId: string): Session {
    return this.parts.commits.run(() => {
      if (this.known(sessionId).forgottenAt !== null) return this.known(sessionId)
      this.parts.db
        .prepare('UPDATE sessions SET forgotten_at = ? WHERE session_id = ?')
        .run(this.parts.clock.now(), sessionId)
      withdrawAll(this.parts, sessionId, 'failed', { code: 'forgotten' })
      this.parts.commits.raise({ hook: 'session.forgotten', sessionId })
      return this.known(sessionId)
    })
  }

  async history(sessionId: string, promptId: string | null): Promise<History | undefined> {
    const { agent } = this.known(sessionId)
    const answer = await ask(this.parts, agent, { op: 'history', sessionId, promptId })
    if (answer !== true && 'history' in answer) return answer.history
    this.parts.log.write('warn', 'sessions.no-history', { session: sessionId, detail: { promptId, answer } })
    return undefined
  }

  async answer(sessionId: string, text: string): Promise<Answer | undefined> {
    const { agent } = this.known(sessionId)
    const came = await ask(this.parts, agent, { op: 'answer', sessionId, text })
    if (came === true) return undefined
    if ('answer' in came) return came.answer
    this.parts.log.write('warn', 'sessions.no-answer', { session: sessionId, detail: { came } })
    return undefined
  }

  async ask(sessionId: string, system: string, text: string): Promise<string | undefined> {
    const { agent } = this.known(sessionId)
    const came = await ask(this.parts, agent, { op: 'ask', sessionId, system, text })
    if (came !== true && 'said' in came) return came.said
    this.parts.log.write('warn', 'sessions.not-asked', { session: sessionId, detail: { came } })
    return undefined
  }

  get(sessionId: string): Session | undefined {
    const row = this.parts.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId)
    return row === undefined ? undefined : readSession(row)
  }

  list(): readonly Session[] {
    return this.all().filter(({ cwd }) => this.admits(cwd))
  }

  admits(cwd: string): boolean {
    return this.parts.admits(cwd)
  }

  all(): readonly Session[] {
    return this.parts.db
      .prepare('SELECT * FROM sessions WHERE forgotten_at IS NULL ORDER BY session_id')
      .all()
      .map(readSession)
  }

  /**
   * A turn of the session ended: `turn.completed`, and an interrupted one takes back what nobody confirmed, unless the
   * core interrupted that turn itself (`delivery.cancel`), which took them back as it accepted the cancel: what came
   * after the press stays (spec §4.4 "回合被中断").
   */
  private turnEnded(sessionId: string, promptId: string | null, ended: TurnEnd): void {
    this.parts.commits.raise({ hook: 'turn.completed', sessionId, promptId, ended })
    const byCore = this.parts.cancelled.get(sessionId) === promptId
    if (ended.interrupted && !byCore) withdrawAll(this.parts, sessionId, 'rejected', { code: 'interrupted' })
  }

  /** Whether the adapter reported the session's liveness since the bridge started or the adapter came back. */
  private reported(sessionId: string): boolean {
    return (
      this.parts.db.prepare('SELECT reported FROM sessions WHERE session_id = ?').get(sessionId)?.['reported'] === 1
    )
  }

  /** The session, which must be registered: a write for one that is not is refused. */
  private known(sessionId: string): Session {
    const session = this.get(sessionId)
    if (session === undefined) throw new Refused(`session ${sessionId} is not registered`)
    return session
  }
}

function activityChanged(before: Session, update: ActivityUpdate): boolean {
  return before.state !== update.state || before.waitingFor !== update.waitingFor || before.promptId !== update.promptId
}

export function readSession(row: Row): Session {
  const r: Read = { table: 'sessions', row }
  return {
    sessionId: text(r, 'session_id'),
    agent: text(r, 'agent'),
    configDir: text(r, 'config_dir'),
    cwd: text(r, 'cwd'),
    transcriptPath: text(r, 'transcript_path'),
    kind: oneOf(r, 'kind', SESSION_KINDS),
    name: orNull(r, 'name', text),
    capabilities: json(r, 'capabilities', stringList),
    liveness: orNull(r, 'liveness', (_, column) => oneOf(r, column, LIVENESSES)),
    detachedSince: orNull(r, 'detached_since', integer),
    state: orNull(r, 'state', (_, column) => oneOf(r, column, ACTIVITIES)),
    waitingFor: orNull(r, 'waiting_for', text),
    promptId: orNull(r, 'prompt_id', text),
    lastSeen: integer(r, 'last_seen'),
    forgottenAt: orNull(r, 'forgotten_at', integer),
    holding: orNull(r, 'holding', (_, column) => oneOf(r, column, HOLDINGS)),
    holdingSince: orNull(r, 'holding_since', integer),
  }
}
