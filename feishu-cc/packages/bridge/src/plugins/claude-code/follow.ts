// Following the transcripts of the sessions taken over (spec §7.4 items 1, 7–9; §6.1 "M6 交出的那一层"; §10.5): a table
// of followings by session, on the generation, which setup() fills from `takeover.list`, `takeover.changed` at the root
// opens and closes, and dispose() empties. Only a session taken over is followed: nothing else consumes its updates;
// and only a session of Claude Code's, whose registration this plugin took (another adapter's sessions are its own).
// The path is the one the session's latest registration gave (`sessions.transcript_path`): one that gives another path
// has the session followed there instead, from the sync progress as any start (`session.registered` at the root). A
// session taken over after a move
// (a `/clear`, `/resume` or `/branch` in the terminal, spec §9.7) is followed at its own new file, as any other.
//
// Where it starts: the sync progress is the only start, no offset of the plugin's own (item 9). What the file holds as
// following starts is read whole into an index (`Transcript`); when the sync progress is an entry of it, the entries
// after it are handed over at once, otherwise none, and following goes on from the end of what was read (a file not
// there yet holds nothing). Each entry read after that is handed over as it comes. A file that shrank is indexed anew
// and started on the same way. Every update is a `sessions.update` of its own, committed, never batched (item 8). A
// line that is no JSON object is logged and skipped (item 1).

import {
  type PluginLog,
  sessions,
  type SessionsService,
  type SessionUpdate,
  sync,
  type Takeover,
  takeover,
} from '../../host/contract.ts'
import { AGENT, type ClaudeCodeCtx } from './generation.ts'
import type { FollowTranscript, Following, TranscriptListener } from './plugin.ts'
import type { Title } from './title.ts'
import { Transcript } from './transcript.ts'

/** What following reaches: the core, the log and the port that follows a file. */
export interface FollowParts {
  readonly ctx: ClaudeCodeCtx
  readonly log: PluginLog
  readonly follow: FollowTranscript
}

/** The transcripts one generation follows, by session. */
export class Followers {
  private readonly parts: FollowParts
  private readonly table = new Map<string, { readonly path: string; readonly following: Following }>()

  constructor(parts: FollowParts) {
    this.parts = parts
  }

  /** setup(): follows every session the core holds taken over. */
  start(): void {
    for (const row of this.parts.ctx.use(takeover).list()) this.changed(row.sessionId, row)
  }

  /** `takeover.changed`: follows the session once it is taken over, and stops once it is not. */
  changed(sessionId: string, row: Takeover): void {
    if (row.enabled) this.open(sessionId)
    else this.close(sessionId)
  }

  /** `session.registered`: a session taken over is followed at the path it registered with now. */
  registered(sessionId: string): void {
    if (this.parts.ctx.use(takeover).get(sessionId)?.enabled === true) this.open(sessionId)
  }

  /** dispose(): stops every following; the generation is not used again. */
  stop(): void {
    for (const { following } of this.table.values()) following.stop()
  }

  /** Follows the session at its transcript's path, unless it is followed there already; at another path, no longer. */
  private open(sessionId: string): void {
    const session = this.parts.ctx.use(sessions).get(sessionId)
    if (session?.agent !== AGENT) return
    const path = session.transcriptPath
    if (this.table.get(sessionId)?.path === path) return
    this.close(sessionId)
    const following = this.parts.follow(path, new SessionTranscript(sessionId, this.parts))
    this.table.set(sessionId, { path, following })
  }

  private close(sessionId: string): void {
    this.table.get(sessionId)?.following.stop()
    this.table.delete(sessionId)
  }
}

/**
 * One session's transcript as following tells it: the first lines told, and the first after a reset, are what the file
 * held then, indexed and handed over from the sync progress; every later line is handed over as it comes.
 */
export class SessionTranscript implements TranscriptListener {
  private readonly sessionId: string
  private readonly parts: FollowParts
  private transcript: Transcript
  private started: boolean
  /** The title told last. */
  private title: Title | undefined

  constructor(sessionId: string, parts: FollowParts) {
    this.sessionId = sessionId
    this.parts = parts
    this.transcript = new Transcript()
    this.started = false
    this.title = undefined
  }

  lines(lines: readonly string[]): void {
    if (this.started) {
      for (const line of lines) this.handOver(this.read(line))
      this.renamed()
      return
    }
    for (const line of lines) this.read(line)
    this.renamed()
    this.started = true
    const progress = this.parts.ctx.use(sync).get(this.sessionId)?.lastUuid
    const after = progress === undefined ? undefined : this.transcript.after(progress)
    this.transcript.letGoIndex()
    if (after !== undefined) this.handOver(after)
  }

  reset(): void {
    this.transcript = new Transcript()
    this.started = false
  }

  /** The updates of one line, indexed; none, and a line in the log, for one that is no JSON object. */
  private read(line: string): readonly SessionUpdate[] {
    const updates = this.transcript.addLine(line)
    if (updates !== undefined) return updates
    this.parts.log.write('warn', 'transcript.line-skipped', { detail: { sessionId: this.sessionId } })
    return []
  }

  /** Tells the core of a title that is new. */
  private renamed(): void {
    const { title } = this.transcript
    if (title === this.title) return
    this.title = title
    named(this.parts.ctx.use(sessions), this.sessionId, title)
  }

  private handOver(updates: readonly SessionUpdate[]): void {
    for (const update of updates) this.parts.ctx.use(sessions).update(this.sessionId, update)
  }
}

/** The title the last lines of a transcript give. */
export function titleIn(lines: readonly string[]): Title | undefined {
  const read = new Transcript()
  for (const line of lines) if (line.includes('-title"')) read.addLine(line)
  return read.title
}

/** Has the core call the session by `title`: one made up only while it has no name. */
export function named(sessions: SessionsService, sessionId: string, title: Title | undefined): void {
  if (title === undefined || (!title.isGiven && sessions.get(sessionId)?.name !== null)) return
  sessions.rename(sessionId, title.name)
}
