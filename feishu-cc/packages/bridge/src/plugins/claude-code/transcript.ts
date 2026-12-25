// The transcript's parse and translation (M6 ticket 24; spec §7.4 items 2–4, 7 and 8, §6.1 "M6 交出的那一层"): pure
// functions over the lines of a Claude Code transcript, and an index read from the start of the file. Following the
// file, the start from the sync progress and the hand-over to `sessions.update` are ticket 31's; branches, tool kinds
// and summaries are M7's (§7.4 item 6).

import type { Json, SessionUpdate } from '../../host/contract.ts'
import { lasted } from '../../ui/time.ts'
import { advisedLook, advisingLook, cameOf, lookOf, refusedLook } from './look.ts'
import { type Title, titleAfter } from './title.ts'

/** The name the mod goes by in Claude Code (packages/mod/.claude-plugin/plugin.json): `origin.name` of what it submits. */
export const MOD_NAME = 'feishu-cc'

/** A transcript entry: one line's JSON object. */
export type TranscriptEntry = Readonly<Record<string, Json>>

/** Where an entry sits in the file, and the turn it belongs to. */
export interface Place {
  /** Its position among the file's entries, from 0. */
  readonly position: number
  /** The `promptId` of its turn: its own on a user entry, else the latest turn's before it; empty before any. */
  readonly promptId: string
}

/** Whether a value read from a transcript is a JSON object. */
export function isEntry(value: Json | undefined): value is TranscriptEntry {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: Json | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** A value read as text: itself when a string, else empty. */
function textOrEmpty(value: Json | undefined): string {
  return typeof value === 'string' ? value : ''
}

/** One line of a transcript: its JSON object, or undefined when it is not one (the caller logs and skips it). */
export function parseLine(line: string): TranscriptEntry | undefined {
  try {
    const value = JSON.parse(line) as Json
    return isEntry(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Whether the entry is one M6 never hands over and never counts: no `uuid`, or a subagent's. */
function outside(entry: TranscriptEntry): boolean {
  return text(entry['uuid']) === undefined || entry['isSidechain'] === true
}

/**
 * Whether a user entry opens a turn: it carries `turnOrigin` or `origin`, and is neither a note Claude Code wrote nor
 * the record of a command it ran by itself (`ranLocally`). What Claude Code put in itself is marked as its notes are
 * (`isMeta`), and opens a turn when its `turnOrigin` says that nobody typed it: a scheduled task or `/loop`
 * (`scheduled`), another session's message (`peer`), 2.1.358, measured.
 */
export function opensTurn(entry: TranscriptEntry): boolean {
  if (entry['type'] !== 'user' || outside(entry)) return false
  if (entry['isCompactSummary'] === true || ranLocally(entry)) return false
  const turnOrigin = text(entry['turnOrigin'])
  if (entry['isMeta'] === true) return turnOrigin !== undefined && turnOrigin !== 'human'
  return turnOrigin !== undefined || isEntry(entry['origin'])
}

/**
 * Whether a user entry records a slash command Claude Code ran by itself, or what it printed: `/effort`, `/model`. One
 * the mod ran carries `origin` as its prompts do (2.1.358, measured), but `turnOrigin` only when it opened a turn, as a
 * skill's command does.
 */
export function ranLocally(entry: TranscriptEntry): boolean {
  return text(entry['turnOrigin']) === undefined && /^<(command-name|local-command-)/.test(userText(entry))
}

/** What stands in the tag `name` of a command's record; empty without it. */
function tagged(record: string, name: string): string {
  const [, rest = ''] = record.split(`<${name}>`, 2)
  return (rest.split(`</${name}>`, 1)[0] ?? '').trim()
}

/** What a person typed: a slash command, which the transcript keeps in tags, as `/name arguments`. */
function typedText(entry: TranscriptEntry): string {
  const written = userText(entry)
  if (!/^<command-(name|message)>/.test(written)) return written
  return `${tagged(written, 'command-name')} ${tagged(written, 'command-args')}`.trim()
}

/**
 * Where the input that opened a turn came from (spec §7.4 item 4): `feishu` for what the mod submitted, `terminal` for
 * what was typed, `task-notification` for a turn Claude Code opened as a background command ended (`turnOrigin` spells it
 * with an underscore), else `turnOrigin` as it is (`sdk`, `system`), or `origin.kind` in a transcript without it.
 */
export function sourceOf(entry: TranscriptEntry): string {
  const { kind, name } = originOf(entry)
  if (kind === 'plugin' && name === MOD_NAME) return 'feishu'
  if (kind === 'task-notification') return kind
  const turnOrigin = text(entry['turnOrigin'])
  if (turnOrigin === 'human' || kind === 'human') return 'terminal'
  return turnOrigin ?? kind ?? ''
}

/** `origin` of an entry: what kind of input it is, and which plugin's. */
function originOf(entry: TranscriptEntry): { readonly kind: string | undefined; readonly name: string | undefined } {
  const origin = isEntry(entry['origin']) ? entry['origin'] : {}
  return { kind: text(origin['kind']), name: text(origin['name']) }
}

function blocks(entry: TranscriptEntry): readonly Json[] {
  const message = entry['message']
  const content = isEntry(message) ? message['content'] : undefined
  if (Array.isArray(content)) return content as readonly Json[]
  return typeof content === 'string' ? [{ type: 'text', text: content }] : []
}

/** The ends of a background task that are no success. */
const WENT_WRONG: ReadonlySet<string> = new Set(['failed', 'killed', 'stopped'])

/** The notes `written` holds without what the tasks answered, which may quote another's note, its result and all. */
function withoutResults(written: string): string {
  const less = written.replace(/<result>(?:(?!<result>)[\s\S])*?<\/result>/g, '')
  return less === written ? less : withoutResults(less)
}

/** What the terminal says of the background tasks that ended, a line each, and whether one of them did not succeed. */
function endedTasks(written: string): { readonly text: string; readonly failed: boolean } | undefined {
  const tasks = withoutResults(written).split('<task-notification>').slice(1)
  const lines = tasks.flatMap((task) => {
    const summary = tagged(task, 'summary')
    const took = tagged(task, 'duration_ms')
    return summary === '' ? [] : [took === '' ? summary : `${summary} · ${lasted(Number(took))}`]
  })
  // Most notes of a monitor, and those of a task that goes on, have no status (one in eleven of 3,280 in transcripts).
  const failed = tasks.some((task) => WENT_WRONG.has(tagged(task, 'status')))
  return lines.length === 0 ? undefined : { text: lines.join('\n'), failed }
}

/** The text of a user entry: its content when a string, else its text blocks one per line. */
export function userText(entry: TranscriptEntry): string {
  return textOf(blocks(entry))
}

/** What a tool's result says as text: its content when a string, else its text blocks one per line, or empty. */
function outputOf(block: TranscriptEntry): string {
  const content = block['content']
  return Array.isArray(content) ? textOf(content as readonly Json[]) : textOrEmpty(content)
}

/** The text blocks among `content`, one per line. */
function textOf(content: readonly Json[]): string {
  return content
    .flatMap((block) => (isEntry(block) && block['type'] === 'text' ? [textOrEmpty(block['text'])] : []))
    .join('\n')
}

/** An update made of `entry`, its content also saying when the entry was written (`at`). */
function update(entry: TranscriptEntry, promptId: string, kind: string, content: TranscriptEntry): SessionUpdate {
  return { kind, uuid: textOrEmpty(entry['uuid']), promptId, committed: true, content: { ...content, at: atOf(entry) } }
}

/** When the entry was written, in ms; null when it does not say. */
function atOf(entry: TranscriptEntry): number | null {
  const at = Date.parse(textOrEmpty(entry['timestamp']))
  return Number.isNaN(at) ? null : at
}

function parentOf(entry: TranscriptEntry): Json {
  return entry['parentUuid'] ?? null
}

function textUpdate(entry: TranscriptEntry, promptId: string, block: TranscriptEntry): SessionUpdate {
  const message = entry['message']
  const said = isEntry(message) ? message : {}
  const content = {
    role: 'assistant',
    text: textOrEmpty(block['text']),
    messageId: said['id'] ?? null,
    stopReason: said['stop_reason'] ?? null,
    parentUuid: parentOf(entry),
  }
  return update(entry, promptId, 'message_chunk', content)
}

/**
 * The short note Claude writes between two calls on what it found and does next, which the API gives as a thinking block
 * (`display: "updates"`) and the terminal shows as a line of its own, marked `· summary` (2.1.358, measured: every
 * block with text of an entry that says `updates`, 899 of 899). Any other thinking stays in the session.
 */
function noteUpdates(entry: TranscriptEntry, promptId: string, block: TranscriptEntry): SessionUpdate[] {
  const said = textOrEmpty(block['thinking']).trim()
  if (entry['thinkingDisplay'] !== 'updates' || said === '') return []
  return [update(entry, promptId, 'progress_note', { text: said, parentUuid: parentOf(entry) })]
}

function toolUpdate(entry: TranscriptEntry, promptId: string, block: TranscriptEntry): SessionUpdate {
  const content = {
    toolUseId: block['id'] ?? null,
    name: block['name'] ?? null,
    input: block['input'] ?? null,
    look: look(entry, block),
    parentUuid: parentOf(entry),
  }
  return update(entry, promptId, 'tool_call', content)
}

/** How the terminal shows the call; a server's own tool is the advisor. */
function look(entry: TranscriptEntry, block: TranscriptEntry): Json {
  const shown =
    block['type'] === 'server_tool_use'
      ? advisingLook(textOrEmpty(entry['advisorModel']))
      : lookOf(textOrEmpty(block['name']), block['input'], textOrEmpty(entry['cwd']))
  return shown as unknown as Json
}

/** The advisor's answer, which is kept from everyone: only that it came. */
function advisedUpdate(entry: TranscriptEntry, promptId: string, block: TranscriptEntry): SessionUpdate {
  const { content: answer } = block
  const hasFailed = isEntry(answer) && answer['type'] === 'advisor_tool_result_error'
  const content = {
    toolUseId: block['tool_use_id'] ?? null,
    status: hasFailed ? 'failed' : 'completed',
    result: null,
    output: '',
    came: advisedLook(hasFailed),
    parentUuid: parentOf(entry),
  }
  return update(entry, promptId, 'tool_call_update', content)
}

/**
 * The advisor asked `id`, whose answer never comes: the terminal's dot is red then, and nothing is said under it
 * (`came: null`).
 */
function unadvisedUpdate(entry: TranscriptEntry, promptId: string, id: string): SessionUpdate {
  const content = { toolUseId: id, status: 'failed', result: null, output: '', came: null, parentUuid: parentOf(entry) }
  return update(entry, promptId, 'tool_call_update', content)
}

/** The API's own ID of the message `entry` is a block of; undefined for a user's. */
function messageIdOf(entry: TranscriptEntry): string | undefined {
  const message = entry['message']
  return entry['type'] === 'assistant' && isEntry(message) ? text(message['id']) : undefined
}

/**
 * What an assistant entry's block shows: a text block a message_chunk; a note on the way a progress_note; a tool_use
 * block, or the advisor asked, a tool_call; the advisor's answer a tool_call_update; else nothing.
 */
function assistantBlock(entry: TranscriptEntry, promptId: string, block: Json): SessionUpdate[] {
  if (!isEntry(block)) return []
  if (block['type'] === 'text') return [textUpdate(entry, promptId, block)]
  if (block['type'] === 'thinking') return noteUpdates(entry, promptId, block)
  if (block['type'] === 'advisor_tool_result') return [advisedUpdate(entry, promptId, block)]
  return isCall(block) ? [toolUpdate(entry, promptId, block)] : []
}

/** What Claude Code writes in Claude's place where a turn was given no answer: for the model alone. */
const NO_ANSWER = 'No response requested.'

function isPlaceholder(entry: TranscriptEntry): boolean {
  return isSynthetic(entry) && userText(entry) === NO_ANSWER
}

/** Whether Claude Code wrote the entry in Claude's place: NO_ANSWER, or that the API failed. */
export function isSynthetic(entry: TranscriptEntry): boolean {
  const message = entry['message']
  return isEntry(message) && message['model'] === '<synthetic>'
}

/**
 * Whether a user entry is the mark Claude Code leaves of a turn interrupted by Esc (2.1.319 to 2.1.358, measured). A
 * turn ended by `$.turn.abort` is documented to leave none.
 */
export function isInterruption(entry: TranscriptEntry): boolean {
  return entry['type'] === 'user' && !opensTurn(entry) && userText(entry).startsWith('[Request interrupted by user')
}

function isCall(block: TranscriptEntry): boolean {
  return block['type'] === 'tool_use' || (block['type'] === 'server_tool_use' && block['name'] === 'advisor')
}

function assistantUpdates(entry: TranscriptEntry, promptId: string): SessionUpdate[] {
  if (isPlaceholder(entry)) return []
  return blocks(entry).flatMap((block) => assistantBlock(entry, promptId, block))
}

/** The tool calls met with no result yet, by id: a result names its call by id alone. */
export type OpenCalls = ReadonlyMap<string, OpenCall>

interface OpenCall {
  readonly name: string
  readonly input: Json
  /** Where the session was as it made the call. */
  readonly cwd: string
}

function resultUpdates(entry: TranscriptEntry, promptId: string, open: OpenCalls): SessionUpdate[] {
  const parentUuid = parentOf(entry)
  const result = entry['toolUseResult'] ?? null
  return blocks(entry).flatMap((block) => {
    if (!isEntry(block) || block['type'] !== 'tool_result') return []
    const status = block['is_error'] === true ? 'failed' : 'completed'
    const toolUseId = block['tool_use_id'] ?? null
    const call = open.get(textOrEmpty(toolUseId))
    const output = outputOf(block)
    const done = call === undefined ? '' : cameOf(call.name, call.input, result, call.cwd)
    const came = status === 'failed' ? refusedLook(output) : done
    const content = { toolUseId, status, result, output, came, parentUuid }
    return [update(entry, promptId, 'tool_call_update', content)]
  })
}

/** A command Claude Code ran by itself, as `command`, and what it printed, as `command_output`. */
function localUpdates(entry: TranscriptEntry, promptId: string): SessionUpdate[] {
  const written = userText(entry)
  if (written.startsWith('<command-name>')) return [update(entry, promptId, 'command', { text: typedText(entry) })]
  const printed = tagged(written, 'local-command-stdout') || tagged(written, 'local-command-stderr')
  return printed === '' ? [] : [update(entry, promptId, 'command_output', { text: printed })]
}

function userUpdates(entry: TranscriptEntry, promptId: string, open: OpenCalls): SessionUpdate[] {
  const isNote = entry['isMeta'] === true || entry['isCompactSummary'] === true
  if (isNote && !opensTurn(entry)) return []
  if (ranLocally(entry)) return localUpdates(entry, promptId)
  if (opensTurn(entry)) {
    const content = {
      role: 'user',
      text: typedText(entry),
      source: sourceOf(entry),
      parentUuid: parentOf(entry),
      sentAtMs: entry['sentAtMs'] ?? null,
      ...(sourceOf(entry) === 'task-notification' ? { ended: endedTasks(userText(entry)) ?? null } : {}),
    }
    return [update(entry, promptId, 'message_chunk', content)]
  }
  return resultUpdates(entry, promptId, open)
}

/**
 * The neutral updates of one entry (spec §6.1 "M6 交出的那一层"), in the turn `promptId`: one per content block it
 * shows, which in Claude Code 2.1.353 is at most one, since each assistant entry holds exactly one block. None for
 * what M6 does not hand over (§7.4 item 2): an entry without `uuid`, a subagent's, an attachment, a note (`isMeta`), a
 * compaction summary, a thinking block that is no note on the way, a system entry other than `compact_boundary` and `turn_duration`. `open`: the calls before it with
 * no result yet, one of which it may be the result of.
 */
export function translate(entry: TranscriptEntry, promptId: string, open: OpenCalls = new Map()): SessionUpdate[] {
  if (outside(entry)) return []
  if (entry['type'] === 'user') return userUpdates(entry, promptId, open)
  if (entry['type'] === 'assistant') return assistantUpdates(entry, promptId)
  return entry['type'] === 'attachment' ? attachedUpdates(entry, promptId) : systemUpdates(entry, promptId)
}

/** A background task that ended as the turn ran, which Claude is told of on the way. */
function attachedUpdates(entry: TranscriptEntry, promptId: string): SessionUpdate[] {
  const attached = isEntry(entry['attachment']) ? entry['attachment'] : {}
  if (attached['commandMode'] !== 'task-notification') return []
  const ended = endedTasks(textOrEmpty(attached['prompt']))
  return ended === undefined ? [] : [update(entry, promptId, 'event', ended)]
}

/** The conversation compacted, and the turn over: how long it took by Claude Code's own count, and what it waits for. */
function systemUpdates(entry: TranscriptEntry, promptId: string): SessionUpdate[] {
  if (entry['subtype'] === 'compact_boundary') {
    const content = { notice: 'compact', logicalParentUuid: entry['logicalParentUuid'] ?? null }
    return [update(entry, promptId, 'notice', content)]
  }
  if (entry['subtype'] !== 'turn_duration') return []
  const content = { tookMs: entry['durationMs'] ?? null, agents: entry['pendingBackgroundAgentCount'] ?? 0 }
  return [update(entry, promptId, 'turn_ended', content)]
}

/**
 * The session this one was cleared from: the `id` a `derived-from` entry names `via: "clear"` (spec §7.4 item 7).
 * Undefined for any other entry, and for one derived otherwise: started from inside another session (`subprocess`),
 * or the session's own compaction (`compact`).
 */
export function clearedFrom(entry: TranscriptEntry): string | undefined {
  const sessions = entry['sessions']
  if (entry['type'] !== 'derived-from' || !Array.isArray(sessions)) return undefined
  for (const session of sessions as readonly Json[]) {
    if (isEntry(session) && session['via'] === 'clear') return text(session['id'])
  }
  return undefined
}

/** The advisor asked, and not answered yet: in which turn, and in which message of Claude's. */
interface Asked {
  readonly promptId: string
  readonly messageId: string | undefined
}

/**
 * A transcript read entry by entry from the start of its file: the updates of each, and the index from `uuid` to
 * place (spec §7.4 item 9), so that following can hand over what comes after the sync progress. The turn of an entry
 * without its own `promptId` (an assistant's) is the latest turn opened before it in the file.
 */
export class Transcript {
  private turn: string
  private count: number
  private cleared: string | undefined
  private called: Title | undefined
  /** Whether entries are still kept for `find` and `after`. */
  private indexing: boolean
  private readonly places = new Map<string, Place>()
  private readonly open = new Map<string, OpenCall>()
  private readonly asked = new Map<string, Asked>()
  private updates: { readonly position: number; readonly updates: readonly SessionUpdate[] }[] = []

  constructor() {
    this.turn = ''
    this.count = 0
    this.indexing = true
  }

  /**
   * Lets go of the index once following has started (`after` is only asked then, follow.ts): from now on entries are
   * read for their updates and turns, and nothing of them is kept, so that the index does not grow with the session.
   */
  letGoIndex(): void {
    this.indexing = false
    this.places.clear()
    this.updates = []
  }

  /** The session this one was cleared from, once its `derived-from` entry has been read. */
  get clearedFrom(): string | undefined {
    return this.cleared
  }

  /** What the session is called, as far as it was read. */
  get title(): Title | undefined {
    return this.called
  }

  /** How many entries have been read. */
  get size(): number {
    return this.count
  }

  /** One line read: the updates of its entry, or undefined when the line is not a JSON object (nothing is counted). */
  addLine(line: string): readonly SessionUpdate[] | undefined {
    const entry = parseLine(line)
    return entry === undefined ? undefined : this.add(entry)
  }

  /** One entry read: its updates, which are also kept for `after`. */
  add(entry: TranscriptEntry): readonly SessionUpdate[] {
    const position = this.count
    this.count += 1
    this.cleared ??= clearedFrom(entry)
    this.called = titleAfter(this.called, entry)
    const own = entry['type'] === 'user' ? text(entry['promptId']) : undefined
    if (opensTurn(entry) && own !== undefined) this.turn = own
    const promptId = own ?? this.turn
    const uuid = text(entry['uuid'])
    const updates = [...this.unadvised(entry), ...translate(entry, promptId, this.open)]
    this.remember(entry, promptId)
    if (!this.indexing) return updates
    if (uuid !== undefined) this.places.set(uuid, { position, promptId })
    if (updates.length > 0) this.updates.push({ position, updates })
    return updates
  }

  /**
   * The advisor's answer stands in the message that asked (2.1.358, measured: 184 of 184): once the conversation goes
   * on in another, what was asked and not answered never is (79 of 263, most asked beside another call).
   */
  private unadvised(entry: TranscriptEntry): SessionUpdate[] {
    const isSaid = entry['type'] === 'user' || entry['type'] === 'assistant'
    if (this.asked.size === 0 || !isSaid || outside(entry)) return []
    const messageId = messageIdOf(entry)
    const left = [...this.asked].filter(([, asked]) => messageId === undefined || asked.messageId !== messageId)
    return left.map(([id, { promptId }]) => {
      this.asked.delete(id)
      return unadvisedUpdate(entry, promptId, id)
    })
  }

  /** Keeps the calls `entry` makes until the entry with their results. */
  private remember(entry: TranscriptEntry, promptId: string): void {
    for (const block of blocks(entry)) {
      if (!isEntry(block)) continue
      if (block['type'] === 'tool_use') {
        const { id, name, input } = block
        const cwd = textOrEmpty(entry['cwd'])
        this.open.set(textOrEmpty(id), { name: textOrEmpty(name), input: input ?? null, cwd })
      } else if (block['type'] === 'tool_result') this.open.delete(textOrEmpty(block['tool_use_id']))
      else if (block['type'] === 'advisor_tool_result') this.asked.delete(textOrEmpty(block['tool_use_id']))
      else if (isCall(block) && !outside(entry))
        this.asked.set(textOrEmpty(block['id']), { promptId, messageId: messageIdOf(entry) })
    }
  }

  /** Where the entry with this `uuid` is, or undefined when no entry read so far has it. */
  find(uuid: string): Place | undefined {
    return this.places.get(uuid)
  }

  /** The updates of the entries after the one with this `uuid`, in file order; undefined when it is not found. */
  after(uuid: string): readonly SessionUpdate[] | undefined {
    const place = this.places.get(uuid)
    if (place === undefined) return undefined
    return this.updates.filter((item) => item.position > place.position).flatMap((item) => item.updates)
  }
}
