// Claude's answer, as cards of its own (spec §10.2, §10.4): a pure function from the turn, how it stands and where a
// card starts in the answer to the card. A card written as Claude types, one frozen as the turn goes on, one redrawn
// after a restart and the tests all go through `pageOf`; posts.ts says where one starts and ends. What Claude did before
// it is on a card laid out as the terminal has it (process-card.ts).

import {
  brief,
  card,
  type CardOptions,
  type Element,
  interruptButton,
  listed,
  markdown,
  note,
  plain,
  small,
  topicButton,
} from '../../ui/card.ts'
import { lasted } from '../../ui/time.ts'
import type { Card } from '../feishu/contract.ts'
import type { Back } from '../next-in-line/contract.ts'
import { headline, shownText } from './text.ts'
import type { Happened, Input, Turn } from './turn.ts'

/** How a turn ended: as the session's agent says it, `left` when its process went, `released` when the takeover did. */
export type Ending = 'answer' | 'aborted' | 'error' | 'refusal' | 'left' | 'released' | 'ended'

/** What a card of a text shows beside it. */
export interface View {
  readonly turn: Turn
  /** Undefined while the turn runs. */
  readonly ending: Ending | undefined
  /** Whether nothing of the turn is shown before the card: it says where the turn came from. */
  readonly opens: boolean
  /** Whether nothing of the turn is shown after the text: its last card says how the turn stands. */
  readonly closes: boolean
  /** What a turn shown late says of when it was; undefined for one shown as it runs. */
  readonly late: string | undefined
  /** The way back to the queue, under the end of an answer; undefined for none. */
  readonly back?: Back | undefined
  /** The text without its Markdown: for a card Feishu refused. */
  readonly bare: boolean
}

/** Where a card starts: the block of its text, and how far into it. */
export interface Position {
  readonly block: number
  readonly offset: number
}

/** What ended turns say. */
const ENDINGS: Readonly<Record<Ending, string>> = {
  answer: 'Claude',
  aborted: 'Interrupted',
  error: '出错停下了，详情看终端',
  refusal: 'Claude 拒绝了这次请求',
  left: '会话已退出，这个回合没有跑完',
  released: '已停止接管，后面的内容不再同步',
  ended: 'Claude',
}

/** The green of the terminal's dot, as the person has it on theirs: Feishu's own is much darker. */
const DONE = { 'cus-done': 'rgba(79,186,101,1)' }

/** A card of a turn, with the colours its lines have. */
export function turnCard(elements: readonly Element[], options: Pick<CardOptions, 'summary'> = {}): Card {
  return card(elements, { ...options, colors: DONE })
}

/** The card of the text at `start`, up to `end`. */
export function pageOf(view: View, start: Position, end: number): Card {
  const block = view.turn.blocks[start.block]
  const text = block?.kind === 'text' ? block.text : ''
  const head = start.offset === 0 ? headOf(view) : [note('接上一条')]
  const last = [...lastOf(view), ...backOf(view)]
  const goesOn = end < text.length
  const shown = view.bare ? plain(text.slice(start.offset, end)) : shownText(text, start.offset, end)
  const elements = [...head, markdown(shown, 'text'), ...(goesOn ? [note('未完，接下一条')] : last)]
  return turnCard(elements, { summary: summaryOf(view, text) })
}

/** Where the turn came from, on the first thing shown of it. */
export function headOf({ opens, late, turn }: Pick<View, 'opens' | 'late' | 'turn'>): Element[] {
  if (!opens) return []
  const { input } = turn
  const started = input?.ended ?? null
  const lines = [late === undefined ? '' : `补发：${late}`, started === null ? plain(inputLine(input)) : '']
  return [...lines.filter((line) => line !== '').map(note), ...(started === null ? [] : [happenedLine(started)])]
}

/**
 * The dot before a line of what was done, in the colour the terminal has it; blue while it is being done, where the
 * terminal's blinks: grey is that of the dot before a text.
 */
export function dot(status: 'running' | 'completed' | 'failed'): string {
  const color = { running: 'blue', completed: 'cus-done', failed: 'red' }[status]
  return `<font color='${color}'>●</font>`
}

/** What happened of itself, such as a background agent that finished, a line each. */
export function happenedLine({ text, failed }: Happened): Element {
  const mark = dot(failed ? 'failed' : 'completed')
  return small(
    text
      .split('\n')
      .map((line) => `${mark} ${plain(brief(line, INPUT))}`)
      .join('\n'),
  )
}

/** The longest input shown: enough to know it by. */
const INPUT = 120

/** Where a turn came from, in a line; empty for one from Feishu, whose message stands above. */
export function inputLine(input: Input | undefined): string {
  if (input === undefined || input.source === 'feishu') return ''
  const { source, text } = input
  // What Claude Code or another session wrote is for Claude, not for a person.
  if (FOR_CLAUDE.has(source)) return `${sourceName(source)}，Claude 接着处理`
  return `${sourceName(source)}：${brief(text, INPUT)}`
}

const FOR_CLAUDE: ReadonlySet<string> = new Set(['task-notification', 'task_notification', 'peer'])

const NAMES: ReadonlyMap<string, string> = new Map([
  ['feishu', '飞书输入'],
  ['terminal', '终端输入'],
  ['sdk', '程序输入'],
  ['scheduled', '定时任务'],
  ['task-notification', '后台任务有了结果'],
  ['task_notification', '后台任务有了结果'],
  ['peer', '另一个会话发来消息'],
])

/** What a source of input (`Input.source`) is called. */
export function sourceName(source: string | undefined): string {
  return NAMES.get(source ?? '') ?? '自动开始'
}

/** The size of the terminal's line of how the turn stands, `✻ …`: the smallest Feishu has. */
export const LEAST = 'x-small'

/** How the turn stands, under what was done. */
export function standing(line: string): Element {
  return { ...note(line), text_size: LEAST }
}

/** What stands under a turn that runs. */
const RUNNING = standing('✻ Working…')

/** A turn by its session and its prompt, which its own button names: pressed late, it ends no turn that came after. */
export type Stops = Readonly<{ sessionId: string; promptId: string }>

/** The same with what ends the turn, as the terminal has its "esc to interrupt" there. */
export function runningLine(stops: Stops | undefined): Element {
  return stops === undefined ? RUNNING : listed(RUNNING, [interruptButton('render.cancel', stops)])
}

function lastOf({ closes, opens, turn, ending }: View): Element[] {
  if (!closes) return []
  if (ending === undefined) return [RUNNING]
  if (ending !== 'answer') return [endingNote(turn, ending)]
  // The process above has said how long it took.
  return opens && tookOf(turn) >= 1000 ? [standing(workedFor(turn))] : []
}

/** For the person who goes through the sessions that wait, one after another: nobody is sent back for nothing. */
function backOf({ back, closes }: View): Element[] {
  if (back === undefined || !closes) return []
  const link = topicButton(`回叫号机，还有 ${String(back.waiting)} 个`, back.topic)
  return [{ ...link, type: 'text', size: 'small' }]
}

/** `endingLine` on a card: as small as the line of a turn that runs, unless it says what went wrong. */
export function endingNote(turn: Turn, ending: Ending): Element {
  const line = endingLine(turn, ending)
  return line.startsWith('✻') ? standing(line) : note(line)
}

/** How a turn ended that ended without an answer, or was cut off, as the terminal's last line of it. */
export function endingLine(turn: Turn, ending: Ending): string {
  return ending === 'answer' || ending === 'ended' ? workedFor(turn) : `⎿ ${ENDINGS[ending]}`
}

function tookOf({ startedAt, lastAt, over }: Turn): number {
  if (over !== null) return over.tookMs
  return startedAt === null || lastAt === null ? 0 : lastAt - startedAt
}

/** How long the turn took, or what it waits for before Claude goes on, as the terminal says it. */
export function workedFor(turn: Turn): string {
  const agents = turn.over?.agents ?? 0
  if (agents > 0) return `✻ Waiting for ${String(agents)} background agent${agents === 1 ? '' : 's'} to finish`
  return `✻ Worked for ${lasted(Math.max(1000, tookOf(turn)))}`
}

/** What the chat list and the phone show: constant while it is typed, so that a word does not write the whole card. */
function summaryOf({ ending, closes }: View, text: string): string {
  if (closes && ending === undefined) return 'Claude 正在回复…'
  return brief(headline(text), 80) || (ending === undefined ? 'Claude' : ENDINGS[ending])
}

/** What stands in place of a card Feishu refuses even without its Markdown: how the turn stands is still on it. */
export function leastCard({ turn, ending, closes }: Pick<View, 'turn' | 'ending' | 'closes'>): Card {
  const last = ending === undefined ? RUNNING : endingNote(turn, ending)
  return turnCard([note('这一段飞书不收，内容请看终端'), ...(closes ? [last] : [])])
}

/** The least a card of a turn that runs says: what one left by an earlier run of the bridge is taken for. */
export function runningCard(): Card {
  return turnCard([RUNNING])
}

/** `shown`, a card of a turn that ran, as the end of its takeover leaves it: what it showed, and that no more comes. */
export function cutOffCard(shown: Card): Card {
  const { elements } = shown['body'] as { readonly elements: readonly Element[] }
  const text = `⎿ ${ENDINGS.released}`
  // By its words: an earlier build had them in another size.
  const runs = JSON.stringify(elements.at(-1)).includes(JSON.stringify(RUNNING['content']))
  return turnCard(runs ? [...elements.slice(0, -1), note(text)] : elements, { summary: text })
}
