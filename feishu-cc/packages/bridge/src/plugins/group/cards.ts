// The cards of a request in a group (spec §15.4): the one in the group, which says nothing of the computer; and the form
// in the one-to-one chat, where the directory is chosen, since its paths are for nobody else.

import { card, type Element, form, input, markdown, note, plain, select, submit, topicButton } from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'
import { quote } from '../inbound/cards.ts'
import { type Filled, shortened } from '../new-session/form.ts'
import type { Ask } from './asks.ts'

export const SUBMIT = 'group.submit'

/** The card in the group while its session is not there: `line`, and what was asked. */
export function askCard(line: string, ask: Pick<Ask, 'text' | 'attachments'>): Card {
  const asked = isEmpty(ask) ? [] : [note(plain(quote(ask)))]
  return card([markdown(plain(line)), ...asked], { summary: line })
}

/** Whether nothing was asked but the bot's attention. */
export function isEmpty({ text, attachments }: Pick<Ask, 'text' | 'attachments'>): boolean {
  return text === '' && attachments.length === 0
}

/** What the form shows; `at` makes the button of each rendering its own (new-session/form.ts, `FormState`). */
export interface FormState {
  readonly card: string
  readonly ask: Ask
  readonly dirs: readonly string[]
  readonly filled: Filled
  readonly home: string
  readonly at: number
  readonly trouble?: string
}

/** The form: the directory, and what to do when the group's message did not say. */
export function formCard({ card: asked, ask, dirs, filled, home, at, trouble }: FormState): Card {
  const options = dirs.map((dir) => ({ text: shortened(dir, home), value: dir }))
  const what = { label: '要做什么', placeholder: '要 Claude 做什么', value: filled.text, rows: 4 }
  const fields: Element[] = [
    ...(options.length === 0 ? [] : [markdown('**目录**'), select('dir', options, { value: filled.dir })]),
    input('path', {
      label: options.length === 0 ? '目录' : '或者填一个别的目录',
      placeholder: '如 ~/work/project',
      value: filled.path,
    }),
    // What was typed there stays, though words were added in the topic since.
    ...(isEmpty(ask) || filled.text !== '' ? [input('text', what)] : []),
    submit('开始', SUBMIT, { card: asked, at }, 'primary'),
  ]
  return card(
    [
      ...(trouble === undefined ? [] : [markdown(`<font color='red'>${plain(trouble)}</font>`)]),
      markdown(isEmpty(ask) ? '你在群里 @了我，没有写要做什么。' : `你在群里说：${plain(quote(ask))}`),
      form('group', fields),
      note('这个群以后都用这个目录；要换，在群里说“@我 /new 要做的事”。目录只在这里显示，不会发到群里。'),
      topicButton('去群里的话题', { chatId: ask.chatId, threadId: ask.topic }),
    ],
    { title: '群里的活：在哪个目录做', summary: '群里的活：在哪个目录做' },
  )
}

/** The form once it was submitted. */
export function startedCard(ask: Ask, cwd: string, home: string): Card {
  const line = `已在 ${shortened(cwd, home)} 开始`
  const go = topicButton('去群里的话题', { chatId: ask.chatId, threadId: ask.topic }, 'primary')
  return card([markdown(plain(line)), go], { summary: line })
}
