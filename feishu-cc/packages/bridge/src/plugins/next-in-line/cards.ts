// The cards of the `next-in-line` plugin (spec §12.2). Pure functions.

import { basename } from 'node:path'
import {
  brief,
  button,
  card,
  type Element,
  folded,
  listed,
  markdown,
  note,
  plain,
  row,
  type Topic,
  topicButton,
} from '../../ui/card.ts'
import { momentText, timeText } from '../../ui/time.ts'
import type { Card } from '../feishu/contract.ts'
import { ACTIONS as TAKEOVER, nameOf, settledCard } from '../takeover/cards.ts'
import { type Line, type Waiting, wants } from './stops.ts'

/** What the topic is called. */
const NAME = '叫号机'

/** The most lines of either group: a card takes 30 KB, and nobody reads on. */
export const LINES = 10

/** The first message of the topic; with its `topic`, once there is one, the way into it. */
export function rootCard(topic?: Topic): Card {
  return card(
    [
      markdown('停下来等你的会话都排在这个话题里，等得最久的在最上面。'),
      note('你离开电脑以后有会话在等，这里响一次；坐在电脑前不响。'),
      ...(topic === undefined ? [] : [row(topicButton('打开叫号机', topic, 'primary'))]),
    ],
    { title: NAME, summary: NAME },
  )
}

/** Who waits, since when and for what, each with the way to it. */
export function queueCard({ waiting, aside }: Line, now: number): Card {
  const title = waiting.length === 0 ? '没有会话在等你' : `${String(waiting.length)} 个会话在等你`
  const [first] = waiting
  const longest = first === undefined ? '' : `。最久的是「${nameOf(first.session)}」：${wants(first)}`
  return card(
    [
      ...(waiting.length === 0 ? [note('哪个会话停下来等你，会自己出现在这里。')] : linesOf(waiting, now)),
      ...(aside.length === 0 ? [] : [folded(`停了两小时以上的 ${String(aside.length)} 个`, linesOf(aside, now))]),
    ],
    { title, tone: waiting.length === 0 ? 'grey' : 'orange', summary: brief(`${title}${longest}`, 120) },
  )
}

function linesOf(all: readonly Waiting[], now: number): Element[] {
  const more = all.length - LINES
  const lines = all.slice(0, LINES).map((one) => lineOf(one, now))
  return more > 0 ? [...lines, note(`还有 ${String(more)} 个，前面的回掉了就排上来`)] : lines
}

function lineOf(one: Waiting, now: number): Element {
  const { session, stop, topic, isComing } = one
  const { sessionId, cwd, name } = session
  // Without a name of its own a session is called by its directory.
  const where = name === null ? '' : ` · ${plain(basename(cwd))}`
  const when = `<font color='grey'>${stoppedText(stop.since, now)}${where}</font>`
  const words = `**${plain(nameOf(session))}**\n${plain(wants(one))}\n${when}`
  if (topic !== undefined) return listed(markdown(words), [topicButton('进话题', topic, 'primary')])
  if (isComing) return markdown(`${words}\n<font color='grey'>正在建它的话题…</font>`)
  // One taken over whose topic did not come gets it by the same button.
  return listed(markdown(words), [button('在飞书接管', TAKEOVER.on, { sessionId })])
}

/** `17:54 停下`, with the day when that is not today. */
function stoppedText(since: number, now: number): string {
  const isToday = new Date(since).toDateString() === new Date(now).toDateString()
  return `${isToday ? timeText(since) : momentText(since, now)} 停下`
}

/** What a queue's card becomes once a newer one was sent. */
export function pastQueue(at: number, now: number): Card {
  return settledCard(`${momentText(at, now)} 叫过一次，看最新的那张`)
}

/** What a reminder of the plugin before this one becomes when one of its buttons is pressed. */
export function pastReminder(): Card {
  return settledCard('空闲提醒换成了叫号机：谁在等你，都在“叫号机”那个话题里。')
}
