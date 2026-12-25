// What a click on a question's card does (spec §7.6): it answers the question, once, and the card says so at once. An
// answer that says too little, or that nobody would hear, answers nothing and is told in a toast.

import type { AskResponse, Asked } from '@feishu-cc/mod/protocol'
import type { CardAction, CardAnswer, Question } from '../../host/contract.ts'
import { argument } from '../../ui/card.ts'
import { answersIn, fieldsOf, typedIn } from './answers.ts'
import { answeredText, closedCard, NOTE } from './cards.ts'
import { type Desk, type Outcome, outcomeOf, RELEASED } from './desk.ts'

/** What a button came to: the answer it gives, or what is missing for one. */
type Pressed = Outcome | { readonly missing: string }

/** A button of a card: what pressing it on a question comes to; undefined for one that is not its card's. */
type Button = (asked: Asked, action: CardAction, question: Question) => Pressed | undefined

/** Presses `button` on the question the click names; `answered` hears the session once it is answered with that. */
export function press(
  desk: Desk,
  action: CardAction,
  button: Button,
  answered: (sessionId: string) => void = nobody,
): CardAnswer {
  const id = argument(action.value, 'questionId')
  const question = typeof id === 'string' ? desk.find(id) : undefined
  if (question === undefined) return warning('这个问题已经不在了')
  const { questionId, sessionId, asked } = question
  if (question.status !== 'open') return done(desk, question, asked)
  const pressed = button(asked, action, question)
  if (pressed === undefined) return warning('这个按钮已经失效了')
  if ('missing' in pressed) return warning(pressed.missing)
  if (!desk.isShown(sessionId)) return warning(RELEASED)
  if (!desk.isAsked(questionId)) return warning('终端现在没有响应，请过一会儿再按，或到终端里回答')
  desk.answer(questionId, pressed)
  answered(sessionId)
  return { card: closedCard(asked, pressed.text) }
}

function nobody(): void {
  // Nobody hears of most answers.
}

/** An option of a single choice, pressed: the same as chosen in a form. */
export function choose(asked: Asked, action: CardAction): Pressed | undefined {
  const option = argument(action.value, 'option') ?? null
  return submitted(asked, { ...action, form: { [fieldsOf(0).choice]: option } })
}

/** The form of a choice, submitted. */
export function submitted(asked: Asked, { form = {} }: CardAction): Pressed | undefined {
  if (asked.kind !== 'choice') return undefined
  const read = answersIn(asked.questions, form)
  if ('answers' in read) return answersGiven(read.answers)
  return {
    missing: asked.questions.length === 1 ? missingOne(asked) : `第 ${read.missing.join('、')} 个问题还没有回答`,
  }
}

function missingOne({ questions }: Extract<Asked, { readonly kind: 'choice' }>): string {
  return questions[0]?.multiSelect === true ? '还没有选，也没有写' : '请先写你的回答'
}

/** A plan approved. */
export function approve(asked: Asked): Pressed | undefined {
  return asked.kind === 'plan' ? { text: '已在飞书批准，Claude 开始执行', response: { kind: 'approve' } } : undefined
}

/** A plan sent back with what to change. */
export function revise(asked: Asked, { form = {} }: CardAction): Pressed | undefined {
  if (asked.kind !== 'plan') return undefined
  const text = typedIn(form, NOTE)
  return text === ''
    ? { missing: '请先写要改什么' }
    : { text: `已提修改意见：${text}`, response: { kind: 'revise', text } }
}

/** A permission given; the session goes on in `mode`, when it is to change. */
export function allow(asked: Asked, mode: string | undefined): Pressed | undefined {
  if (asked.kind !== 'permission') return undefined
  if (mode === undefined) return { text: '已在飞书允许', response: { kind: 'allow' } }
  return { text: '已在飞书允许，这个会话接着改文件、删文件不再逐个问', response: { kind: 'allow', mode } }
}

/** A permission refused, with why when the person says. */
export function deny(asked: Asked, { form = {} }: CardAction): Pressed | undefined {
  if (asked.kind !== 'permission') return undefined
  const why = typedIn(form, NOTE)
  if (why === '') return { text: '已在飞书拒绝', response: { kind: 'deny', message: '用户拒绝了这次操作' } }
  return { text: `已在飞书拒绝：${why}`, response: { kind: 'deny', message: `用户拒绝了这次操作：${why}` } }
}

function answersGiven(answers: Readonly<Record<string, string>>): Pressed {
  const response: AskResponse = { kind: 'answers', answers }
  return { text: answeredText('已在飞书回答', answers), response }
}

function done(desk: Desk, question: Question, asked: Asked): CardAnswer {
  const text = desk.isShown(question.sessionId) ? outcomeOf(question).text : RELEASED
  return { ...warning('已经有回答了'), card: closedCard(asked, text) }
}

function warning(text: string): CardAnswer {
  return { toast: { kind: 'warning', text } }
}
