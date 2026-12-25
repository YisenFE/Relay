// The cards of the `questions` plugin (spec §7.6): each question open, with what answers it, and closed, saying what came
// of it. Pure functions.

import type { Asked, ChoiceQuestion } from '@feishu-cc/mod/protocol'
import {
  brief,
  button,
  card,
  type Element,
  exact,
  folded,
  form,
  input,
  markdown,
  note,
  plain,
  row,
  select,
  submit,
} from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'
import { cutText, safeMarkdown, TABLES } from '../render/text.ts'
import { fieldsOf } from './answers.ts'

/** How the plugin's buttons are named: the keys it answers `card.action` by. */
export const ACTIONS = {
  choose: 'questions.choose',
  submit: 'questions.submit',
  approve: 'questions.approve',
  revise: 'questions.revise',
  allow: 'questions.allow',
  deny: 'questions.deny',
} as const

/** The text field of a form that takes one: what to change of a plan, why a permission is refused. */
export const NOTE = 'note'

type Choice = Extract<Asked, { readonly kind: 'choice' }>
type Plan = Extract<Asked, { readonly kind: 'plan' }>
type Permission = Extract<Asked, { readonly kind: 'permission' }>

/** How much of a plan its card shows, in bytes of the card's JSON, which may be 30 KB; the whole goes in a file then. */
const PLAN_ROOM = { bytes: 22_000, tables: TABLES }

/** The card of an open question; `more`, what answering a permission does besides. */
export function openCard(questionId: string, asked: Asked, more?: string): Card {
  const summary = summaryOf(asked)
  return card(openElements(questionId, asked, more), { title: titleOf(asked), tone: 'orange', summary })
}

/**
 * What a question's card becomes once `text` came of it: no button is left, and the title says the outcome, which the
 * bottom of a long card has too.
 */
export function closedCard(asked: Asked, text: string): Card {
  const said = markdown(plain(text))
  const [outcome = ''] = text.split(/[，：\n]/, 1)
  const title = `${CLOSED_TITLES[asked.kind]}：${outcome}`
  return card([...keptOf(asked), said], { title, tone: 'grey', summary: brief(text, 60) })
}

/** What a closed card still shows of the question, beside what came of it. */
function keptOf(asked: Asked): Element[] {
  if (asked.kind === 'plan') return [folded('计划', planElements(asked))]
  return asked.kind === 'permission' ? permissionElements(asked) : []
}

/** What was answered, a line for each question, after `lead`. */
export function answeredText(lead: string, answers: Readonly<Record<string, string>>): string {
  return [lead, ...Object.entries(answers).map(([question, answer]) => `${question} → ${answer}`)].join('\n')
}

/** Whether the card of `asked` shows only the beginning of its plan. */
export function isCut({ plan = '' }: Plan): boolean {
  return cutText(plan, 0, PLAN_ROOM) < plan.length
}

const TITLES = { choice: 'Claude 问你', plan: '计划等你批准', permission: '等你授权' } as const
/** Once closed, nothing waits for the person any more. */
const CLOSED_TITLES = { choice: 'Claude 的提问', plan: '计划', permission: '授权' } as const

function titleOf({ kind }: Asked): string {
  return TITLES[kind]
}

function summaryOf(asked: Asked): string {
  if (asked.kind === 'choice') return `Claude 问你：${brief(asked.questions[0]?.question ?? '', 40)}`
  return asked.kind === 'permission' ? `等你授权：${brief(`${asked.tool} ${asked.detail}`, 40)}` : titleOf(asked)
}

function openElements(questionId: string, asked: Asked, more: string | undefined): Element[] {
  if (asked.kind === 'plan') return planOpen(questionId, asked)
  return asked.kind === 'choice' ? choiceOpen(questionId, asked) : permissionOpen(questionId, asked, more)
}

/** One question with one answer has a button for each option, pressed once; any other choice is a form. */
function choiceOpen(questionId: string, { questions }: Choice): Element[] {
  const [first] = questions
  if (first === undefined || questions.length > 1 || first.multiSelect || first.options.length === 0)
    return [form('answers', [...questions.flatMap(asForm), submit('提交', ACTIONS.submit, { questionId }, 'primary')])]
  const buttons = first.options.map(({ label }, option) =>
    button(brief(label, 40), ACTIONS.choose, { questionId, option }, 'primary'),
  )
  const other = [
    input(fieldsOf(0).other, { placeholder: '都不合适？在这里写你的回答' }),
    submit('发送', ACTIONS.submit, { questionId }),
  ]
  return [...described(first), row(...buttons), form('answers', other)]
}

function asForm(question: ChoiceQuestion, n: number): Element[] {
  const { choice, other } = fieldsOf(n)
  const { options, multiSelect } = question
  const values = options.map(({ label }, option) => ({ text: brief(label, 80), value: String(option) }))
  const list =
    values.length === 0
      ? []
      : [select(choice, values, { placeholder: multiSelect ? '可以选几个' : '选一个', multiple: multiSelect })]
  return [
    ...described(question),
    ...list,
    input(other, { placeholder: list.length === 0 ? '写你的回答' : '其他（可以不填）' }),
  ]
}

/** The question, and its options with what each means. */
function described({ question, options }: ChoiceQuestion): Element[] {
  const lines = options.map(({ label, description }) => {
    const meaning = description === '' ? '' : `：${plain(description)}`
    return `- **${plain(label)}**${meaning}`
  })
  return [markdown([`**${plain(question)}**`, ...lines].join('\n'))]
}

function planOpen(questionId: string, asked: Plan): Element[] {
  const change = [input(NOTE, { placeholder: '要改什么' }), submit('提修改意见', ACTIONS.revise, { questionId })]
  return [
    ...planElements(asked),
    row(button('批准', ACTIONS.approve, { questionId }, 'primary')),
    form('changes', change),
  ]
}

function planElements(asked: Plan): Element[] {
  const { plan } = asked
  if (plan === undefined) return [note('没有读到计划的内容，请到终端里看；也可以在这里直接批准。')]
  const end = cutText(plan, 0, PLAN_ROOM)
  const shown = markdown(safeMarkdown(plan.slice(0, end)))
  return end < plan.length ? [shown, note('计划太长，这里只放得下开头；全文在下面的文件里。')] : [shown]
}

function permissionOpen(questionId: string, asked: Permission, more: string | undefined): Element[] {
  const refusal = [
    input(NOTE, { placeholder: '拒绝的话，可以告诉 Claude 为什么（可以不填）' }),
    submit('拒绝', ACTIONS.deny, { questionId }, 'danger'),
  ]
  return [
    ...permissionElements(asked),
    ...(more === undefined ? [] : [note(more)]),
    row(button('允许', ACTIONS.allow, { questionId }, 'primary')),
    form('refusal', refusal),
  ]
}

/** What is to be done, exactly as it is, and where; for a subagent, which kind. */
function permissionElements({ tool, detail, cwd, agentType }: Permission): Element[] {
  const by = agentType === undefined ? '' : `子代理 ${plain(agentType)} 要用 `
  return [markdown(`${by}**${plain(tool)}**`), exact(detail), note(`目录：${plain(cwd)}`)]
}
