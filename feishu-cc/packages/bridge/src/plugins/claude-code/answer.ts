// The slash commands that only show something of the session, `/status`, `/usage`, `/cost` and `/context`, answered in
// Feishu (the `answer` op, spec §7.5): in the terminal each opens a screen that nobody in Feishu can read or close. What
// Claude Code counts is what the mod last reported (`figures`, protocol.ts), kept in the plugin's store, so that a
// session whose terminal is closed still answers; the rest is what the core knows now. So are `/model` and `/effort`
// sent without what to change to, which open a choice in the terminal: here each choice is a button that sends the
// command whole.

import type { Figures } from '@feishu-cc/mod/protocol'
import {
  type AdapterAnswer,
  type Answer,
  type AnswerRequest,
  type Session,
  sessions,
  takeover,
} from '../../host/contract.ts'
import { momentText, timeText } from '../../ui/time.ts'
import { nameOf, terminalText } from '../takeover/cards.ts'
import { slashCommand } from './classify.ts'
import type { Generation } from './generation.ts'

type Fact = Answer['facts'][number]

/** What an answer is made of. */
interface Known {
  readonly session: Session
  readonly takenOver: boolean
  /** Undefined before the mod reported any. */
  readonly figures: Figures | undefined
  readonly now: number
}

interface Page {
  readonly title: string
  readonly facts: (known: Known) => readonly Fact[]
}

/** A command that takes one of a few words. */
interface Choice {
  readonly title: string
  /** The words it takes; none while that is not known. */
  readonly words: (figures: Figures | undefined) => readonly string[]
  readonly facts: (figures: Figures | undefined) => readonly Fact[]
  readonly note: string
}

const USAGE: Page = { title: '用量', facts: usageFacts }

/** The commands answered here, by their names in lower case. */
const PAGES: ReadonlyMap<string, Page> = new Map([
  ['status', { title: '会话状态', facts: statusFacts }],
  ['usage', USAGE],
  ['cost', USAGE],
  ['context', { title: '上下文', facts: contextFacts }],
])

/** The commands that open a choice in the terminal when they are sent alone (DIALOG_WITHOUT_ARGUMENTS). */
const CHOICES: ReadonlyMap<string, Choice> = new Map<string, Choice>([
  [
    'model',
    {
      title: '切换模型',
      words: modelsOf,
      facts: modelNow,
      note: '点一个就切换，也会成为以后新会话的默认，和在终端里选一样',
    },
  ],
  [
    'effort',
    {
      title: '思考强度',
      // Of `/effort`'s own usage (2.1.358).
      words: () => ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
      facts: () => [],
      note: '点一个就切换，也会成为以后新会话的默认；max 只管这个会话，auto 是回到模型自己的默认',
    },
  ],
])

/** Claude Code's permission modes, in words; another is shown as it calls it. */
const MODES: ReadonlyMap<string, string> = new Map([
  ['default', '默认，需要时询问'],
  ['acceptEdits', '自动接受编辑'],
  ['plan', '计划模式'],
  ['auto', '自动模式'],
  ['dontAsk', '不询问，没允许过的直接拒绝'],
  ['bypassPermissions', '跳过权限确认'],
])

/** The account's rate limits; another is shown as Claude Code calls it. */
const LIMITS: ReadonlyMap<string, string> = new Map([
  ['five_hour', '5 小时额度'],
  ['seven_day', '7 天额度'],
  ['spend_limit', '消费上限'],
])

/** Answers one of PAGES or CHOICES, in any case and with no arguments; `true`, no answer, for any other command. */
export function answer(generation: Generation, { sessionId, text }: AnswerRequest): AdapterAnswer {
  const { name, args } = slashCommand(text)
  if (args !== '') return true
  const command = name.toLowerCase()
  const choice = CHOICES.get(command)
  if (choice !== undefined) return choiceOf(command, choice, generation.figures(sessionId))
  const page = PAGES.get(command)
  const { ctx, clock } = generation.parts
  const session = ctx.use(sessions).get(sessionId)
  if (page === undefined || session === undefined) return true
  const takenOver = ctx.use(takeover).get(sessionId)?.enabled === true
  const known = { session, takenOver, figures: generation.figures(sessionId), now: clock.now() }
  return { answer: { title: page.title, facts: page.facts(known), note: noteOf(known) } }
}

function modelsOf(figures: Figures | undefined): readonly string[] {
  return figures?.models ?? []
}

function modelNow(figures: Figures | undefined): readonly Fact[] {
  return figures === undefined ? [] : [{ label: '现在', value: figures.model }]
}

/** `choice` to make in Feishu; no answer while its words are not known, and then the command is refused (classify.ts). */
function choiceOf(command: string, { title, words, facts, note }: Choice, figures: Figures | undefined): AdapterAnswer {
  const choices = words(figures).map((word) => ({ label: word, command: `/${command} ${word}` }))
  return choices.length === 0 || { answer: { title, facts: facts(figures), note, choices } }
}

/** Of when the figures are, or that there are none yet. */
function noteOf({ figures, now }: Known): string {
  if (figures === undefined)
    return '还没有收到这个会话的模型、上下文、额度和费用。终端连上时、每次回答之后会报过来，稍后再发一次。'
  const said = momentText(figures.at, now)
  return `数据截至 ${said.startsWith('今天') ? timeText(figures.at) : said}，每次回答之后更新`
}

function statusFacts(known: Known): readonly Fact[] {
  const { session, takenOver, figures } = known
  return [
    { label: '会话', value: nameOf(session) },
    { label: '会话 ID', value: session.sessionId },
    { label: '目录', value: session.cwd },
    { label: '终端', value: terminalText(session, takenOver) },
    { label: '接管', value: takenOver ? '已接管' : '没有接管' },
    ...(figures === undefined ? [] : [...runningFacts(figures), contextFact(figures), ...limitFacts(known)]),
  ]
}

function runningFacts({ model, version, mode }: Figures): readonly Fact[] {
  return [
    { label: '模型', value: model },
    { label: 'Claude Code', value: version },
    ...(mode === undefined ? [] : [{ label: '权限模式', value: MODES.get(mode) ?? mode }]),
  ]
}

function usageFacts(known: Known): readonly Fact[] {
  const { figures } = known
  if (figures === undefined) return []
  const { costUsd, startedAt } = figures
  const since = momentText(startedAt, known.now)
  const cost = `约 $${(costUsd ?? 0).toFixed(2)}（按 API 价格估算，不是账单），从 ${since} 算起`
  return [
    ...limitFacts(known),
    contextFact(figures),
    ...(costUsd === undefined ? [] : [{ label: '这个会话的费用', value: cost }]),
  ]
}

function contextFacts({ figures }: Known): readonly Fact[] {
  return figures === undefined ? [] : [contextFact(figures), { label: '模型', value: figures.model }]
}

function contextFact({ context }: Figures): Fact {
  const { window, tokens, percent } = context
  const share = percent === undefined ? '' : `（${String(percent)}%）`
  const value =
    tokens === undefined
      ? `还没有回答过，窗口 ${tokenText(window)}`
      : `已用 ${tokenText(tokens)}，共 ${tokenText(window)} tokens${share}`
  return { label: '上下文', value }
}

/** A count of tokens, short: 850, 45.2K, 1M. */
function tokenText(tokens: number): string {
  const short = (by: number): string => String(Number((tokens / by).toFixed(1)))
  if (tokens < 1000) return String(tokens)
  // From here a count in thousands would round to 1000K.
  return tokens < 999_950 ? `${short(1000)}K` : `${short(1_000_000)}M`
}

function limitFacts({ figures, now }: Known): readonly Fact[] {
  const limits = figures?.rateLimits ?? []
  if (limits.length === 0) return [{ label: '额度', value: '没有读到（不是订阅账号，或者还没有回答过）' }]
  return limits.map(({ kind, percentUsed, resetsAt = '' }) => ({
    label: LIMITS.get(kind) ?? kind,
    value: limitText(percentUsed, Date.parse(resetsAt), now),
  }))
}

/** How much of a limit is used; of one reset since it was read, only that. */
function limitText(percentUsed: number, resetsAt: number, now: number): string {
  if (resetsAt <= now) return `${momentText(resetsAt, now)} 已重置，之后还没有新数据`
  const used = `已用 ${String(percentUsed)}%`
  return Number.isNaN(resetsAt) ? used : `${used}，${momentText(resetsAt, now)} 重置`
}
