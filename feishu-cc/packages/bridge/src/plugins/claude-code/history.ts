// The `history` op (M7): what a session's transcript holds, read back whole from the file its registration named, so
// that the plugins that show output can answer "详情" and "完整记录", redraw a card after a restart, and start the sync
// progress at the transcript's end as a takeover is turned on. It is read through the port following uses, whose first
// read is made before it returns.
//
// Nothing is kept between two asks: each reads the file again, which costs what following the session once costs.

import type { AdapterAnswer, History, HistoryRequest } from '../../host/contract.ts'
import { sessions, type SessionUpdate } from '../../host/contract.ts'
import { AGENT, type Generation } from './generation.ts'
import {
  isInterruption,
  isSynthetic,
  opensTurn,
  parseLine,
  ranLocally,
  Transcript,
  type TranscriptEntry,
} from './transcript.ts'

/** Reads the session's transcript back: the turn asked for, or the whole session. */
export function history(generation: Generation, request: HistoryRequest): AdapterAnswer {
  const session = generation.parts.ctx.use(sessions).get(request.sessionId)
  if (session?.agent !== AGENT) return { failed: '这个会话没有登记' }
  const lines: string[] = []
  const following = generation.parts.ports.follow(session.transcriptPath, {
    lines: (found) => {
      for (const line of found) lines.push(line)
    },
  })
  following.stop()
  return { history: historyOf(lines, request.promptId) }
}

/**
 * The updates of the turn `promptId` in `lines`, or, null, of every turn the session's current branch holds: the turns
 * a rewind (`/rewind`, Esc twice) left behind stay in the file, but the last turn, or the slash command run after it,
 * does not descend from them.
 */
export function historyOf(lines: readonly string[], promptId: string | null): History {
  const transcript = new Transcript()
  const parents = new Map<string, string>()
  const updates: SessionUpdate[] = []
  let lastUuid: string | null = null
  let latest: string | undefined
  let ended: History['ended']
  for (const line of lines) {
    const entry = parseLine(line)
    if (entry === undefined) continue
    const added = transcript.add(entry)
    updates.push(...added)
    const uuid = entry['uuid']
    if (typeof uuid !== 'string' || entry['isSidechain'] === true) continue
    lastUuid = uuid
    ended = endedAfter(entry, added, ended)
    const parent = parentOf(entry)
    if (parent !== undefined) parents.set(uuid, parent)
    if (isInput(entry)) latest = uuid
  }
  const rest = { lastUuid, ...(ended === undefined ? {} : { ended }) }
  if (promptId !== null) return { updates: updates.filter((update) => update.promptId === promptId), ...rest }
  const kept = branch(transcript, parents, latest)
  return { updates: updates.filter((update) => kept.has(update.promptId)), ...rest }
}

/**
 * How the latest turn stands ended once `entry` is read, whose updates are `added`: a turn opened, and a tool called or
 * answered, have it go on; Claude's text ends it with an answer, and what Claude Code wrote in Claude's place as the API
 * failed, with an error. A slash command, what it printed and a compaction change nothing.
 */
function endedAfter(
  entry: TranscriptEntry,
  added: readonly SessionUpdate[],
  before: History['ended'],
): History['ended'] {
  if (isInterruption(entry)) return 'interrupted'
  const kind = added.at(-1)?.kind
  if (kind === undefined || ['command', 'command_output', 'notice'].includes(kind)) return before
  if (kind !== 'message_chunk' || entry['type'] !== 'assistant') return undefined
  if (isSynthetic(entry)) return entry['isApiErrorMessage'] === true ? 'error' : undefined
  return 'answer'
}

/** Whether the entry opens a turn, or is of a slash command Claude Code ran by itself. */
function isInput(entry: TranscriptEntry): boolean {
  return opensTurn(entry) || (entry['type'] === 'user' && ranLocally(entry))
}

/** The entry this one follows; across a compaction, the one its boundary names. */
function parentOf(entry: TranscriptEntry): string | undefined {
  const parent = entry['parentUuid'] ?? entry['logicalParentUuid']
  return typeof parent === 'string' ? parent : undefined
}

/** The entries met going from `uuid` back to the start. */
function upFrom(parents: ReadonlyMap<string, string>, uuid: string | undefined): ReadonlySet<string> {
  const seen = new Set<string>()
  for (let at = uuid; at !== undefined && !seen.has(at); at = parents.get(at)) seen.add(at)
  return seen
}

/** The turns met going from the entry `end`, that of the latest turn or command, back to the start. */
function branch(
  transcript: Transcript,
  parents: ReadonlyMap<string, string>,
  end: string | undefined,
): ReadonlySet<string> {
  const turns = new Set<string>()
  for (const uuid of upFrom(parents, end)) {
    const place = transcript.find(uuid)
    if (place !== undefined) turns.add(place.promptId)
  }
  return turns
}
