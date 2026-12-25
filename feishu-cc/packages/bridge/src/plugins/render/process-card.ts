// What Claude did in a turn, as a card laid out as the agent's own terminal has it (spec §10.2): what it said, a dot
// before it; the tool calls counted together on one line, or on a line of their own, each opening on what went in and
// came out; and at the bottom how the turn stands. Once the answer follows, all of it folds into one line. A pure
// function of the turn: the words of a call are its adapter's (`RowLook`), so that another agent's turn reads as that
// agent's terminal does.

import type { Granularity } from '../../host/config-schema.ts'
import type { Tally } from '../../host/contract.ts'
import { brief, type Element, note, plain, small } from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'
import { bytesOf, cutText, isTableRule, safeMarkdown, shownText, TABLES, tablesIn } from './text.ts'
import { inputShown, outputOf } from './tools.ts'
import {
  dot,
  type Ending,
  endingLine,
  endingNote,
  happenedLine,
  headOf,
  LEAST,
  runningLine,
  standing,
  type Stops,
  turnCard,
  workedFor,
} from './turn-card.ts'
import { type Block, isSeen, type Task, type ToolCall, type Turn } from './turn.ts'

/** What a card of the process shows. */
export interface ProcessView {
  readonly turn: Turn
  /** The blocks on it: from `from` up to `to`. */
  readonly from: number
  readonly to: number
  /** Undefined while the turn runs. */
  readonly ending: Ending | undefined
  /** Whether it is the first thing shown of the turn, and says where that came from. */
  readonly opens: boolean
  /** What comes after it: nothing yet; more of the process, on a card of its own; or the answer. */
  readonly followedBy: 'nothing' | 'process' | 'answer'
  readonly late: string | undefined
  readonly granularity: Granularity
  /**
   * The turn, when it may be interrupted from the card; undefined while Claude's words are typed onto it, since
   * Feishu takes few presses on a card that is written without a pause (spec §8.7).
   */
  readonly stops?: Stops | undefined
  /** Without Markdown and details: for a card Feishu refused. */
  readonly bare: boolean
}

/** Calls beside each other that are counted on one line, from the block `at` on. */
interface Run {
  readonly at: number
  readonly calls: Shown[]
}

/** A call, and the bytes it may take for what went in and came out. */
interface Shown {
  readonly call: ToolCall
  readonly detail: number
}

/** What a text between two calls takes at most, in bytes: a longer one, about 1,000 characters of Chinese, has a card. */
const LONG = 3000

/** Whether a text is too much to stand between the calls: it has a card of its own, on which all of it is shown. */
export function isLong(text: string): boolean {
  return text.length > LONG || tablesIn(text) > TABLES || bytesOf(safeMarkdown(text)) > LONG
}

/** What a card takes: 25,000 bytes, less what stands around the lines; elements, of which Feishu takes 200; tables. */
const ROOM = { bytes: 22_000, elements: 188, tables: TABLES }

/**
 * The elements of a line that opens: itself, its title, its arrow and what it opens on, as Feishu counts them (48 such
 * lines are taken, 58 are not); a call with a line of its own has what came of it under it too. Any other line is one.
 */
const FOLD = 4

/** The longest title of a call, and the bytes that stand around one, the fold's own and what came of it among them. */
const TITLE = 160
const AROUND = 650

/** The bytes that stand around calls counted on one line: a fold's own, and the words of the count. */
const COUNTED = 500

/** The least bytes worth showing of what went in and came out: a call that has no room for them shows its line alone. */
const DETAIL = 300

/** What each call may take for what went in and came out, by its place among the blocks of the card. */
type Details = (at: number) => number

/** The most bytes what came of a call takes, `TITLE` characters of Chinese; a call that runs is given them ahead. */
const OUTCOME = 480

/** The bytes a block takes, `detail` being what a call may take for what went in and came out. */
function bytesOfBlock(block: Block, detail: number): number {
  if (block.kind === 'text' || block.kind === 'note') return bytesOf(safeMarkdown(wordsOf(block))) + 120
  if (block.kind === 'event') return bytesOf(block.event.text) + 120
  if (block.kind !== 'tool') return 100
  const { call } = block
  // The room of what is still to come of a call is kept, for a full card has no more given back.
  const isRunning = call.status === 'running'
  // What came of a call counted with others is only the word that it failed.
  const owed = (isRunning ? detail : 0) + (isRunning && !isCounted(block) ? OUTCOME : 0)
  const words = [headOfCall(call), outcomeOf(call), codeOf(call, detail)]
  const around = isCounted(block) ? 20 : aroundOf(call, detail)
  return words.reduce((sum, text) => sum + bytesOf(text), owed + around)
}

/** What stands around a call with a line of its own: a fold's own, when there is something to open it on. */
function aroundOf(call: ToolCall, detail: number): number {
  return codeOf(call, detail) === '' ? 250 : AROUND
}

/** The words of a text, or of a note on the way, which is a sentence or two: of one that is too much, the beginning. */
function wordsOf({ kind, text }: Extract<Block, { readonly kind: 'text' | 'note' }>): string {
  if (kind === 'text' || !isLong(text)) return text
  return `${shownText(text, 0, cutText(text, 0, { bytes: LONG, tables: TABLES })).trimEnd()}\n…`
}

function isCounted(block: Block | undefined): boolean {
  return block?.kind === 'tool' && block.call.look?.tally != null
}

/** What is left of a card as its blocks go on it one by one. */
interface Left {
  readonly room: typeof ROOM
  /** The last block that was seen: calls counted together have one line, and one fold. */
  readonly last?: Block
  /** The plan, which the card has once, as it stands. */
  readonly tasks?: readonly Task[]
}

/** What is left once `block` is on the card too, a call taking at most `detail` for what went in and came out. */
function after(left: Left, block: Block, detail: number): Left {
  if (block.kind === 'plan') return { ...left, tasks: block.tasks }
  if (!isSeen(block)) return left
  const goesOn = isCounted(left.last) && isCounted(block)
  const { bytes, elements, tables } = left.room
  const fold = isCounted(block) && !goesOn ? COUNTED : 0
  const room = {
    bytes: bytes - bytesOfBlock(block, detail) - fold,
    elements: goesOn ? elements : elements - elementsOf(block, detail),
    tables: block.kind === 'text' || block.kind === 'note' ? tables - tablesIn(wordsOf(block)) : tables,
  }
  return { ...left, room, last: block }
}

function elementsOf(block: Block, detail: number): number {
  if (block.kind !== 'tool') return 1
  if (isCounted(block)) return FOLD
  return codeOf(block.call, detail) === '' ? 2 : FOLD + 1
}

/** Whether all that is on the card fits. */
function fits({ room, tasks }: Left): boolean {
  const plan = tasks === undefined ? 0 : bytesOf(plannedText(tasks))
  return room.bytes >= plan && room.elements >= 0 && room.tables >= 0
}

/**
 * Where a card that begins with the block `from` is full: the block the next one begins with. What went in and came out
 * of the calls gives way first (`detailsOf`), so that a turn is on one card, as it is in one piece in the terminal.
 */
export function fullAt(blocks: readonly Block[], from: number): number {
  let left: Left = { room: ROOM }
  for (const [index, block] of blocks.slice(from).entries()) {
    left = after(left, block, 0)
    if (index > 0 && !fits(left)) return from + index
  }
  return blocks.length
}

export function processCard(view: ProcessView): Card {
  const { turn, ending, followedBy } = view
  const head = headOf(view)
  const lines = linesOf(view)
  if (followedBy !== 'nothing') {
    const title = followedBy === 'process' ? '✻ Earlier steps' : workedFor(turn)
    const shown = lines.length === 0 ? [standing(title)] : [panel('all', grey(title), lines, WHOLE)]
    return turnCard([...head, ...shown], { summary: title.slice(2) })
  }
  const last = ending === undefined ? runningLine(view.stops) : endingNote(turn, ending)
  return turnCard([...head, ...lines, last], {
    summary: ending === undefined ? 'Claude 正在运行…' : endingLine(turn, ending),
  })
}

/** The lines of the card: a text, a line of calls each; and the plan as it stands. */
function linesOf(view: ProcessView): Element[] {
  const { turn, from, to } = view
  const blocks = turn.blocks.slice(from, to)
  const details = detailsOf(view, blocks)
  const plan = blocks.findLast((block) => block.kind === 'plan')
  const lines = groupsOf(view, blocks, details).flatMap(({ at, block, calls }) =>
    calls.length > 0 ? counted({ at, calls }) : lineOf(block, at, details(at - from), view.bare),
  )
  return plan === undefined ? lines : [...lines, small(plannedText(plan.tasks), 'plan')]
}

/** What has one line: a block, or the calls beside each other that are counted together, from the block `at` on. */
interface Group extends Run {
  readonly block: Block
}

function groupsOf({ from, ending }: ProcessView, blocks: readonly Block[], details: Details): Group[] {
  const groups: Group[] = []
  for (const [index, own] of blocks.entries()) {
    // Neither stands between two calls that are counted together.
    if (own.kind === 'plan' || (own.kind === 'tool' && own.call.look === null)) continue
    const block = ending === undefined ? own : stopped(own)
    const calls = countedCall(block, details(index))
    const last = groups.at(-1)
    if (calls.length > 0 && last !== undefined && last.calls.length > 0) last.calls.push(...calls)
    else groups.push({ at: from + index, block, calls })
  }
  return groups
}

/** The call of a block that is counted, alone; none for any other block. */
function countedCall(block: Block, detail: number): Shown[] {
  return block.kind === 'tool' && isCounted(block) ? [{ call: block.call, detail }] : []
}

/** A call of a turn that ended runs no more, though its result never came. */
function stopped(block: Block): Block {
  if (block.kind !== 'tool' || block.call.status !== 'running') return block
  return { kind: 'tool', call: { ...block.call, status: 'completed' } }
}

function lineOf(block: Block, at: number, detail: number, bare: boolean): Element[] {
  if (block.kind === 'tool') return alone(at, block.call, detail)
  if (block.kind === 'event') return [happenedLine(block.event)]
  if (block.kind === 'compact') return [note('✻ Conversation compacted')]
  return block.kind !== 'plan' && block.text.trim() !== '' ? [said(wordsOf(block), at, bare)] : []
}

/**
 * What each call may take for what went in and came out: as much as all of them can have alike; when they cannot all
 * have `DETAIL`, the latest have it, as many as there is room for, and the earlier ones show their line alone. The
 * session's whole record has the rest.
 */
function detailsOf({ granularity, bare }: ProcessView, blocks: readonly Block[]): Details {
  if (bare) return () => 0
  const most = granularity === 'verbose' ? 4000 : 1200
  const alike = [most, most / 2, most / 4, DETAIL].find((detail) => allFit(blocks, () => detail))
  if (alike !== undefined) return () => alike
  const first = blocks.findIndex((_, from) => allFit(blocks, (at) => (at >= from ? DETAIL : 0)))
  return (at) => (first !== -1 && at >= first ? DETAIL : 0)
}

function allFit(blocks: readonly Block[], details: Details): boolean {
  const start: Left = { room: ROOM }
  return fits(blocks.reduce((left, block, at) => after(left, block, details(at)), start))
}

/** What a line begins with that Markdown reads as more than words, so that no dot may stand before it. */
const BLOCK = /^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||`{3}|~{3}|[-*_]{3,}\s*$)/

function said(text: string, at: number, bare: boolean): Element {
  const own = text.trim()
  const [first = '', second = ''] = own.split('\n', 2)
  const gap = !bare && (BLOCK.test(first) || isTableRule(second)) ? '\n' : ' '
  return small(`<font color='grey-400'>●</font>${gap}${bare ? plain(own) : safeMarkdown(own)}`, `t${String(at)}`)
}

/** Calls counted on one line, `Read 1 file, ran 2 shell commands`, which opens on each of them. */
function counted({ at, calls: shown }: Run): Element[] {
  const calls = shown.map(({ call }) => call)
  const isRunning = calls.some(({ status }) => status === 'running')
  const last = calls.findLast(({ status }) => status === 'running')?.look?.tally
  const line = panel(
    `g${String(at)}`,
    grey(plain(tallied(calls, isRunning))),
    [small(shown.map(({ call, detail }) => detailed(call, detail)).join('\n'))],
    CALLS,
  )
  return last == null ? [line] : [line, note(`⎿ ${plain(brief(last.now, 80))}`)]
}

/** The words of the count, as the terminal has them: each kind once, in its order, and how many calls failed. */
function tallied(calls: readonly ToolCall[], isRunning: boolean): string {
  const kinds = Map.groupBy(
    calls.flatMap(({ look }) => (look?.tally === null || look === null ? [] : [look.tally])),
    ({ rank }) => rank,
  )
  const parts = [...kinds.entries()].toSorted(([a], [b]) => a - b).map(([, own]) => countOf(own, isRunning))
  const words = parts.map((part, index) => (index === 0 ? part : `${part.slice(0, 1).toLowerCase()}${part.slice(1)}`))
  const failed = calls.filter(({ status }) => status === 'failed').length
  return `${words.join(', ')}${isRunning ? '…' : ''}${failed === 0 ? '' : ` · ${String(failed)} failed`}`
}

function countOf(own: readonly Tally[], isRunning: boolean): string {
  const [first] = own
  if (first === undefined) return ''
  const named = new Set(own.flatMap(({ what }) => (what === null ? [] : [what])))
  const many = named.size + own.filter(({ what }) => what === null).length
  return `${isRunning ? first.doing : first.done} ${String(many)} ${many === 1 ? first.one : first.many}`
}

/** A call by its name and what follows it, `Update(src/a.ts)`. */
function headOfCall({ look }: ToolCall): string {
  if (look === null) return ''
  // What follows a name in words stands apart from it, which `brief` takes away.
  const gap = look.rest.startsWith(' ') ? ' ' : ''
  return `**${plain(look.name)}**${gap}${plain(brief(look.rest, TITLE))}`
}

function failureOf(call: ToolCall): string {
  const [first = ''] = outputOf(call).trim().split('\n', 1)
  return first === '' ? 'Error' : first
}

/** What came of a call, in a line; empty for nothing to say. */
function outcomeOf(call: ToolCall): string {
  const came = call.came === '' && call.status === 'failed' ? failureOf(call) : call.came
  return plainWithin(brief(came ?? '', TITLE), OUTCOME)
}

/** `line` as plain words, cut where they would take more than `bytes`: each mark of Markdown takes five. */
function plainWithin(line: string, bytes: number): string {
  let used = bytesOf('…')
  let shown = ''
  for (const character of line) {
    const next = plain(character)
    used += bytesOf(next) - 2
    if (used > bytes) return `${shown}…`
    shown += next
  }
  return shown
}

/** A call among those counted, as its line opens on it. */
function detailed(call: ToolCall, detail: number): string {
  const head = `${headOfCall(call)}${stood(call)}`
  const code = codeOf(call, detail)
  return code === '' ? head : `${head}\n${code}`
}

function stood({ status }: ToolCall): string {
  if (status === 'running') return '…'
  return status === 'failed' ? ' · failed' : ''
}

/** A call with a line of its own, and what came of it. */
function alone(at: number, call: ToolCall, detail: number): Element[] {
  const title = `${dot(call.status)} ${headOfCall(call)}${call.status === 'running' ? '…' : ''}`
  const code = codeOf(call, detail)
  const line = code === '' ? small(title, `r${String(at)}`) : panel(`r${String(at)}`, title, [small(code)], CALLS)
  const came = outcomeOf(call)
  return came === '' ? [line] : [line, note(`⎿ ${came}`)]
}

/** What went in and came out of a call, as code, in at most `bytes`. */
function codeOf(call: ToolCall, bytes: number): string {
  if (bytes < 150) return ''
  const input = inputShown(call)
  const parts = [fit(input, Math.floor(bytes / 2)), fit(outputOf(call).trimEnd(), Math.floor(bytes / 2))]
  const code = parts.filter((part) => part.trim() !== '').join('\n')
  // A fence inside would end the block.
  return code === '' ? '' : `\`\`\`plain_text\n${code.replaceAll('```', "'''")}\n\`\`\``
}

const MARKS = { completed: '✔', in_progress: '◼', pending: '◻' } as const

/** The plan as the terminal lists it. */
function plannedText(tasks: readonly Task[]): string {
  const lines = tasks.map(({ status, subject }) => {
    const text = `${MARKS[status]} ${plain(brief(subject, 60))}`
    return status === 'in_progress' ? `**${text}**` : text
  })
  const shown = lines.length > 30 ? [...lines.slice(0, 30), `… +${String(lines.length - 30)}`] : lines
  return shown.length === 0 ? '（计划已清空）' : shown.join('\n')
}

/** The size of a line that others are folded under, its arrow as high as its words. */
interface Size {
  readonly words: string
  readonly arrow: string
}

/** The size of a line of calls, and of the one that all that was done is folded under. */
const CALLS: Size = { words: 'notation', arrow: '12px 12px' }
const WHOLE: Size = { words: LEAST, arrow: '10px 10px' }

function grey(words: string): string {
  return `<font color='grey'>${words}</font>`
}

/** Elements folded under a line; its id keeps it open for who opened it while the card is written. */
function panel(id: string, title: string, elements: readonly Element[], size: Size): Element {
  return {
    tag: 'collapsible_panel',
    element_id: id,
    expanded: false,
    padding: '0px 0px 0px 12px',
    vertical_spacing: '6px',
    header: {
      title: {
        tag: 'markdown',
        content: title,
        text_size: size.words,
      },
      width: 'auto_when_fold',
      icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', color: 'grey', size: size.arrow },
      icon_position: 'follow_text',
      icon_expanded_angle: -180,
    },
    elements,
  }
}

/** `text`, cut to take at most `bytes` of JSON. */
function fit(text: string, bytes: number): string {
  // No character takes less than a byte: of a long output only the beginning is looked at.
  if (text.length <= bytes && bytesOf(text) <= bytes) return text
  // The longest beginning that fits, by halves; what is cut in the middle of a character is dropped.
  let [low, high] = [0, Math.min(text.length, bytes)]
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (bytesOf(text.slice(0, middle)) <= bytes - 6) low = middle
    else high = middle - 1
  }
  return `${text.slice(0, low).replace(/[\uD800-\uDBFF]$/, '')}…`
}
