// What the person chose on a choice's card, as Claude's AskUserQuestion takes it: by each question's text, the label
// chosen, several joined by ", " (as Claude Code joins them, measured), or the words typed under "其他".

import type { ChoiceQuestion } from '@feishu-cc/mod/protocol'
import type { Json } from '../../host/contract.ts'

export type Form = Readonly<Record<string, Json>>

/** The names of the fields of question `n` in the card's form. */
export function fieldsOf(n: number): { readonly choice: string; readonly other: string } {
  return { choice: `choice_${String(n)}`, other: `other_${String(n)}` }
}

/** The answers the form holds; or the questions, by their number from 1, that have none. */
export function answersIn(
  questions: readonly ChoiceQuestion[],
  form: Form,
): { readonly answers: Readonly<Record<string, string>> } | { readonly missing: readonly number[] } {
  const answers = questions.map((question, n) => [question.question, answerTo(question, n, form)] as const)
  const missing = answers.flatMap(([, answer], n) => (answer === '' ? [n + 1] : []))
  return missing.length > 0 ? { missing } : { answers: Object.fromEntries(answers) }
}

/** What is typed under "其他" stands in place of a single choice, and beside several. */
function answerTo({ options, multiSelect }: ChoiceQuestion, n: number, form: Form): string {
  const { choice, other } = fieldsOf(n)
  const typed = typedIn(form, other)
  if (typed !== '' && !multiSelect) return typed
  const chosen = [form[choice]].flat().flatMap((value) => options[indexIn(value)]?.label ?? [])
  return [...chosen, ...(typed === '' ? [] : [typed])].join(', ')
}

/** The option a list's value names, by its place; -1 for a list left as it was, whatever Feishu sends for it. */
function indexIn(value: Json | undefined): number {
  return value === undefined || value === null || value === '' ? -1 : Number(value)
}

/** What the form's text field `name` holds, without the spaces around it. */
export function typedIn(form: Form, name: string): string {
  const value = form[name]
  return typeof value === 'string' ? value.trim() : ''
}
