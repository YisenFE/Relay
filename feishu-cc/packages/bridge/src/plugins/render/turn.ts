// A turn as the updates of its session tell it (spec §10.2): where its input came from, what Claude wrote and which tools
// it called, in order, and its plan. A pure fold over the updates, so that a card written as the turn runs, one redrawn
// after a restart and the whole record all come from the same reading.
//
// `at`, `stopReason` and `output` may be missing from an update: each is read when it is there.

import type { Json, RowLook, SessionUpdate } from '../../host/contract.ts'

export type JsonObject = Readonly<Record<string, Json>>

/** What a person or a program put in to start the turn. */
export interface Input {
  /** `terminal`, `feishu`, or the origin the transcript gives (`sdk`, `task-notification`, …). */
  readonly source: string
  readonly text: string
  /** What ended to start it, a background task, when the update says. */
  readonly ended: Happened | null
}

/** Something that happened of itself, as the agent's terminal says it, and whether it went wrong. */
export interface Happened {
  readonly text: string
  readonly failed: boolean
}

export interface ToolCall {
  readonly name: string
  readonly input: JsonObject
  readonly status: 'running' | 'completed' | 'failed'
  /** The tool's own record of its result; null while it runs. */
  readonly result: Json
  /** The result as text, when the update carries it. */
  readonly output: string
  /** How the agent's terminal shows it; null for one it does not. */
  readonly look: RowLook | null
  /** What the terminal says came of it, a line; empty for nothing, null for a failure it says nothing of. */
  readonly came: string | null
}

/** One thing that happened in a turn, in the transcript's order. */
export type Block =
  | { readonly kind: 'text'; readonly text: string }
  /** What the agent says on the way of what it found and does next: never the answer. */
  | { readonly kind: 'note'; readonly text: string }
  | { readonly kind: 'tool'; readonly call: ToolCall }
  | { readonly kind: 'compact' }
  | { readonly kind: 'event'; readonly event: Happened }
  /** The plan as a call of its tools left it. */
  | { readonly kind: 'plan'; readonly tasks: readonly Task[] }

export type TaskStatus = 'pending' | 'in_progress' | 'completed'

export interface Task {
  readonly id: string
  readonly subject: string
  readonly status: TaskStatus
}

/** A plan, by the ids of its tasks. */
export type Tasks = ReadonlyMap<string, Task>

export interface Turn {
  /** Undefined until the entry that opened the turn is read. */
  readonly input: Input | undefined
  readonly blocks: readonly Block[]
  readonly tasks: readonly Task[]
  /** Whether Claude's last text ended its answer. */
  readonly answered: boolean
  /** When the first and the last entry were written, in ms; null when no entry says. */
  readonly startedAt: number | null
  readonly lastAt: number | null
  /** How the agent itself says the turn stands, once it is over; null until then. */
  readonly over: Over | null
}

/** How long a turn took by the agent's own count, in ms, and how many agents in the background it still waits for. */
export interface Over {
  readonly tookMs: number
  readonly agents: number
}

/** Whether there is anything to see of a block. */
export function isSeen(block: Block | undefined): boolean {
  if (block === undefined) return false
  if (block.kind === 'text' || block.kind === 'note') return block.text.trim() !== ''
  return block.kind !== 'tool' || block.call.look !== null
}

/** Whether a JSON value is an object. */
export function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A string field, or the empty string. */
export function textOf(from: Json | undefined, key: string): string {
  const value = isObject(from) ? from[key] : undefined
  return typeof value === 'string' ? value : ''
}

/** A number field, or undefined. */
export function numberOf(from: Json | undefined, key: string): number | undefined {
  if (!isObject(from) || typeof from[key] !== 'number') return undefined
  return from[key]
}

/** What tells one update from another: an entry may give several, and one update may be handed over twice. */
export function keyOf(update: SessionUpdate): string {
  return JSON.stringify([
    update.uuid,
    update.kind,
    textOf(update.content, 'toolUseId') || textOf(update.content, 'text'),
  ])
}

/**
 * The turn its committed `updates` tell, with `typed`, the text shown as Claude types it and not yet in the transcript,
 * after them. `before` is the plan as the turns before it left it, which goes on until all of it is done.
 */
export function turnOf(updates: readonly SessionUpdate[], typed = '', before: Tasks = new Map()): Turn {
  const reading = new Reading(before)
  for (const update of updates) reading.add(update)
  return reading.turn(typed)
}

/** The plan as `turn` left it, `before` being what it began with, which stays unless the turn changed it. */
export function tasksAfter({ blocks, tasks }: Turn, before: Tasks): Tasks {
  return blocks.every(({ kind }) => kind !== 'plan') ? before : new Map(tasks.map((task) => [task.id, task]))
}

/** The tools whose calls are the plan, not lines of their own. */
const PLAN_TOOLS: ReadonlySet<string> = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite', 'TaskList', 'TaskGet'])

/** One reading of a turn's updates. */
class Reading {
  private readonly before: Tasks
  private input: Input | undefined
  private readonly blocks: Block[] = []
  /** Where each tool call is in `blocks`, by its id. */
  private readonly calls = new Map<string, number>()
  /** The calls that change the plan, by id. */
  private readonly planning = new Map<string, ToolCall>()
  private tasks: Map<string, Task>
  private answered: boolean
  private startedAt: number | null
  private lastAt: number | null
  private over: Over | null

  constructor(before: Tasks) {
    this.before = before
    const isDone = [...before.values()].every(({ status }) => status === 'completed')
    this.tasks = new Map(isDone ? [] : before)
    this.answered = false
    this.startedAt = null
    this.lastAt = null
    this.over = null
  }

  add(update: SessionUpdate): void {
    const { kind, content } = update
    if (kind === 'turn_ended') {
      this.over = { tookMs: numberOf(content, 'tookMs') ?? 0, agents: numberOf(content, 'agents') ?? 0 }
      return
    }
    this.timed(content)
    if (kind === 'notice') {
      this.blocks.push({ kind: 'compact' })
      return
    }
    // The turn goes on, whatever was said of its end; the conversation compacted after it is no part of it.
    this.over = null
    this.happens(kind, content)
  }

  private happens(kind: string, content: Json): void {
    if (kind === 'message_chunk') this.message(content)
    else if (kind === 'tool_call') this.called(content)
    else if (kind === 'tool_call_update') this.returned(content)
    else if (kind === 'progress_note') this.noted(content)
    else if (kind === 'event') this.blocks.push({ kind: 'event', event: happened(content) })
  }

  turn(typed: string): Turn {
    const { input, answered, startedAt, lastAt, over } = this
    const blocks: Block[] = typed.trim() === '' ? [...this.blocks] : [...this.blocks, { kind: 'text', text: typed }]
    return { input, blocks, tasks: [...this.tasks.values()], answered, startedAt, lastAt, over }
  }

  private timed(content: Json): void {
    const at = numberOf(content, 'at') ?? numberOf(content, 'sentAtMs')
    if (at === undefined) return
    this.startedAt ??= at
    this.lastAt = at
  }

  private message(content: Json): void {
    const text = textOf(content, 'text')
    if (textOf(content, 'role') === 'user') {
      const ended = isObject(content) && isObject(content['ended']) ? happened(content['ended']) : null
      this.input ??= { source: textOf(content, 'source'), text, ended }
      return
    }
    this.blocks.push({ kind: 'text', text })
    this.answered = textOf(content, 'stopReason') === 'end_turn'
  }

  private noted(content: Json): void {
    this.answered = false
    this.blocks.push({ kind: 'note', text: textOf(content, 'text') })
  }

  private called(content: Json): void {
    this.answered = false
    const id = textOf(content, 'toolUseId')
    const name = textOf(content, 'name')
    const given = isObject(content) ? content['input'] : undefined
    const call: ToolCall = {
      name,
      input: isObject(given) ? given : {},
      status: 'running',
      result: null,
      output: '',
      look: lookOf(content, name),
      came: '',
    }
    if (PLAN_TOOLS.has(name)) {
      this.planning.set(id, call)
      this.planned(call)
      return
    }
    this.calls.set(id, this.blocks.length)
    this.blocks.push({ kind: 'tool', call })
  }

  private returned(content: Json): void {
    const id = textOf(content, 'toolUseId')
    const done = resultOf(content)
    const plan = this.planning.get(id)
    if (plan?.name === 'TaskCreate' && done.status === 'completed') this.created({ ...plan, ...done })
    const position = this.calls.get(id) ?? -1
    const block = this.blocks[position]
    if (block?.kind === 'tool') this.blocks[position] = { kind: 'tool', call: { ...block.call, ...done } }
  }

  /** A task made: its id comes with the result, as `task.id` or in the words of the result (`Task #1 …`). */
  private created(call: ToolCall): void {
    const task = isObject(call.result) ? call.result['task'] : undefined
    const words = call.output === '' && typeof call.result === 'string' ? call.result : call.output
    const id = textOf(task, 'id') || (/#(\w+)/.exec(words)?.[1] ?? String(this.tasks.size + 1))
    this.tasks.set(id, { id, subject: textOf(call.input, 'subject'), status: 'pending' })
    this.replanned()
  }

  private replanned(): void {
    this.blocks.push({ kind: 'plan', tasks: [...this.tasks.values()] })
  }

  /** What a call of the plan's tools changes as it is made: the whole list, or one task. */
  private planned({ name, input }: ToolCall): void {
    if (name === 'TodoWrite') this.tasks = todos(input['todos'])
    else if (name === 'TaskUpdate') this.changed(input)
    else return
    this.replanned()
  }

  private changed(input: JsonObject): void {
    const id = textOf(input, 'taskId')
    const status = textOf(input, 'status')
    if (status === 'deleted') {
      this.tasks.delete(id)
      return
    }
    const before: Omit<Task, 'id'> = this.tasks.get(id) ??
      this.before.get(id) ?? { subject: `任务 ${id}`, status: 'pending' }
    const subject = textOf(input, 'subject') || before.subject
    this.tasks.set(id, { id, subject, status: statusOf(status) ?? before.status })
  }
}

function happened(content: Json): Happened {
  return { text: textOf(content, 'text'), failed: isObject(content) && content['failed'] === true }
}

/** How the adapter says the call is shown; one that says nothing has the tool's name on a line of its own. */
function lookOf(content: Json, name: string): RowLook | null {
  const look = isObject(content) ? content['look'] : undefined
  if (look === null) return null
  return isObject(look) ? (look as unknown as RowLook) : { name, rest: '', tally: null }
}

/** What a tool_call_update adds to its call. */
function resultOf(content: Json): Pick<ToolCall, 'status' | 'result' | 'output' | 'came'> {
  const result = isObject(content) ? content['result'] : undefined
  const status = textOf(content, 'status') === 'failed' ? 'failed' : 'completed'
  const came = isObject(content) && content['came'] === null ? null : textOf(content, 'came')
  return { status, result: result ?? null, output: textOf(content, 'output'), came }
}

/** The list a TodoWrite gives, whole each time. */
function todos(list: Json | undefined): Map<string, Task> {
  const items: readonly Json[] = Array.isArray(list) ? (list as readonly Json[]) : []
  return new Map(
    items.map((item, index) => {
      const id = String(index + 1)
      return [id, { id, subject: textOf(item, 'content'), status: statusOf(textOf(item, 'status')) ?? 'pending' }]
    }),
  )
}

function statusOf(text: string): TaskStatus | undefined {
  return text === 'pending' || text === 'in_progress' || text === 'completed' ? text : undefined
}

/**
 * The text Claude types before the transcript has it (`committed: false`, spec §10.1). The transcript's own text takes
 * its place once it comes, whichever of the two is ahead: what was typed beyond it stays, and what is still to be typed
 * of it is not shown again.
 */
export class Typing {
  private shown: string
  /** The end of the text the transcript gave that was not typed yet. */
  private owed: string

  constructor(shown = '', owed = '') {
    this.shown = shown
    this.owed = owed
  }

  get text(): string {
    return this.shown
  }

  typed(delta: string): void {
    if (this.owed.startsWith(delta)) {
      this.owed = this.owed.slice(delta.length)
      return
    }
    this.owed = ''
    this.shown += delta
  }

  committed(text: string): void {
    const ahead = this.shown.trimStart()
    this.owed = text.startsWith(ahead) ? text.slice(ahead.length) : ''
    this.shown = ahead.startsWith(text) ? ahead.slice(text.length) : ''
  }
}
