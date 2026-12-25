// The cards of the `inbound` plugin (spec §4.4 "会话正忙时的小卡片", §11.4), each about one message, which it quotes: the
// cards go under the topic's header, not under the message. Pure functions of the core's row.

import { stripVTControlCharacters } from 'node:util'
import type { Answer, Inbound } from '../../host/contract.ts'
import {
  brief,
  button,
  card,
  type Element,
  markdown,
  note,
  plain,
  row as side,
  type Topic,
  topicButton,
} from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'
import { type Press, pressesOf, whyOf } from './words.ts'

/** The action of each button, by which its click finds the plugin (spec §5.4 `card.action`). */
export const ACTIONS: Readonly<Record<Press, string>> = {
  resend: 'inbound.resend',
  discard: 'inbound.discard',
  takeover: 'inbound.takeover',
}

const LABELS: Readonly<Record<Press, string>> = { resend: '重新发送', discard: '不发了', takeover: '接管并发送' }

/** How much of a message its card quotes. */
const QUOTED = 60

/** What `message` said, quoted; what it carried, when it said nothing. */
export function quote({ text, attachments }: Pick<Inbound, 'text' | 'attachments'>): string {
  const said = brief(text, QUOTED)
  if (said !== '') return `「${said}」`
  return attachments.length === 0 ? '「一条没有文字的消息」' : '「图片或文件」'
}

/** The buttons `message` takes as it stands, each naming the message and the attempt it is for. */
function buttons(message: Inbound): readonly Element[] {
  const { key, attempt } = message
  const made = pressesOf(message).map((press, i) =>
    button(LABELS[press], ACTIONS[press], { key, attempt }, i === 0 && press !== 'discard' ? 'primary' : 'default'),
  )
  return made.length === 0 ? [] : [side(...made)]
}

/** The notice of `message` as it stands: what happened, what to do, and the buttons that do it. */
export function noticeCard(message: Inbound): Card {
  const why = whyOf(message)
  const title = message.state === 'unknown' ? '不确定执行了没有' : '没有执行'
  return card([markdown(plain(why)), note(plain(quote(message))), ...buttons(message)], {
    title,
    tone: message.state === 'unknown' ? 'red' : 'orange',
    summary: `${title}：${quote(message)}`,
  })
}

/** The small card under a message that waits, `line` saying what for. */
export function waitingCard(message: Inbound, line: string): Card {
  return card([markdown(plain(line)), note(plain(quote(message))), ...buttons(message)], { summary: line })
}

/** How much of what a slash command printed its card shows, in characters. */
const PRINTED = 3000

/**
 * What the slash command `message` did in the terminal, `transcribed` what the transcript has of what it printed;
 * undefined for a prompt, and for one that did not run.
 */
export function resultCard(message: Inbound, transcribed = ''): Card | undefined {
  const { kind, state, result } = message
  if (kind !== 'slash' || state !== 'delivered') return undefined
  if (result?.outcome === 'dialog')
    return lineCard(
      message,
      '这个命令在终端里打开了一个界面，只能到电脑上操作（按 Esc 关掉）。关掉之前，在这里发的话不会执行。',
    )
  return result?.outcome === 'ran' ? printedCard(message, `${result.text ?? ''}${transcribed}`) : undefined
}

/** What `message` printed, its terminal colours taken out; a line that it ran, when it printed nothing. */
function printedCard(message: Inbound, text: string): Card {
  const printed = stripVTControlCharacters(text).trim()
  if (printed === '') return lineCard(message, '已执行。')
  const summary = `${message.text}：${brief(printed, QUOTED)}`
  if (!printed.includes('\n') && printed.length <= PRINTED)
    return card([note(plain(quote(message))), markdown(plain(printed))], { summary })
  const cut = printed.length > PRINTED ? `${printed.slice(0, PRINTED)}\n…（后面还有，到终端里看）` : printed
  const block = `\`\`\`\n${cut.replaceAll('```', "'''")}\n\`\`\``
  return card([note(plain(quote(message))), markdown(block)], { summary })
}

/** What a command answered without the terminal shows (answer.ts): a fact a line, and of when they are. */
export function answerCard({ title, facts, note: when }: Answer): Card {
  const lines = facts.map(({ label, value }) => `**${plain(label)}**：${plain(value)}`)
  return card([...(lines.length === 0 ? [] : [markdown(lines.join('\n'))]), note(plain(when))], {
    title,
    summary: `${title}：${facts[0]?.value ?? when}`,
  })
}

/** A line about `message` with nothing left to press but the way to the topic `topic`, when it is there. */
export function lineCard(message: Inbound, line: string, topic?: Topic): Card {
  const way = topic === undefined ? [] : [side(topicButton('去它的话题', topic, 'primary'))]
  return card([markdown(plain(line)), note(plain(quote(message))), ...way], { summary: line })
}
