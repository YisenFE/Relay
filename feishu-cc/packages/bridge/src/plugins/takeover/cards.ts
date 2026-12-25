// The cards of the `takeover` plugin (spec §8.4, §9): a topic's header card, the note that opens the topic, and the card
// that asks whether the topic is to follow a terminal that went to another conversation. Pure functions.

import { basename } from 'node:path'
import type { History, Session, SessionUpdate, Takeover } from '../../host/contract.ts'
import { brief, button, card, type Element, markdown, note, plain, row, type Tone } from '../../ui/card.ts'
import { excerpt } from '../../ui/excerpt.ts'
import type { Card } from '../feishu/contract.ts'
import { textAt } from './parts.ts'

/** How the plugin's buttons are named: the keys it answers `card.action` by. */
export const ACTIONS = {
  on: 'takeover.on',
  off: 'takeover.off',
  follow: 'takeover.follow',
  stay: 'takeover.stay',
} as const

/** The buttons of the `render` plugin: one sends the whole transcript as a file, one ends the turn that runs. */
const RECORD = 'render.record'
const CANCEL = 'render.cancel'

/** How much of the latest answer the opening note shows, in characters. */
const ANSWER_LENGTH = 300

/** What a session is called: its name, or its directory's with the start of its ID, which tells two of one directory apart. */
export function nameOf(session: Session): string {
  return session.name ?? `${basename(session.cwd)} · ${session.sessionId.slice(0, 8)}`
}

/** Where the session's terminal stands, and, while it is taken over, what that means for a message sent now. */
export function terminalText(session: Session, enabled: boolean): string {
  if (session.forgottenAt !== null) return '很久没用，已从会话列表移除'
  switch (session.liveness) {
    case 'attached':
      return session.kind === 'bg' ? '在后台运行' : '终端开着'
    case 'blocked':
      return enabled ? '终端开着，但没在用 feishu-cc，发来的话不会执行' : '终端开着，但没在用 feishu-cc'
    case 'detached':
      return enabled ? '终端已关闭，发消息会在后台继续这个对话' : '终端已关闭'
    case null:
      return '还不知道终端是否开着'
  }
}

/**
 * The topic's header card: the session, whether it is taken over, and where its terminal stands. Its button carries since
 * when that is so, so that pressing it, the other and it again within 10 s is no repeated click (spec §4.4 "去重").
 */
export function headerCard(session: Session, takeover: Takeover | undefined): Card {
  const { sessionId } = session
  const enabled = takeover?.enabled === true
  const args = { sessionId, since: takeover?.since ?? 0 }
  const state = enabled ? '已接管' : '已停止接管'
  const toggle = enabled ? button('停止接管', ACTIONS.off, args) : button('重新接管', ACTIONS.on, args, 'primary')
  const elements = [
    markdown(`**${state}** · ${terminalText(session, enabled)}`),
    note(`目录：${plain(session.cwd)}\n会话 ID：${plain(sessionId)}`),
    row(...(enabled ? [button('中断', CANCEL, { sessionId })] : []), toggle),
  ]
  return card(elements, {
    title: nameOf(session),
    tone: toneOf(session, enabled),
    summary: `${state}：${nameOf(session)}`,
  })
}

/** The header card of a session whose directory is not let into Feishu any more: nothing of the session itself. */
export function hiddenCard(): Card {
  const text = '这个会话的目录已设为不进飞书，已停止同步。'
  return card([note(text)], { title: '已停止同步', tone: 'grey', summary: text })
}

function toneOf(session: Session, enabled: boolean): Tone {
  if (!enabled) return 'grey'
  return session.liveness === 'blocked' ? 'orange' : 'green'
}

/**
 * The first reply under the header card, which opens the topic: what was taken over, and where it had got to; for a
 * session a form opened, `first`, the words it begins with, which stand nowhere else once the form's card is the header.
 */
export function openingCard(session: Session, answer: string | undefined, first = ''): Card {
  const { sessionId, cwd } = session
  const start = excerpt(answer ?? '', ANSWER_LENGTH)
  const latest: Element[] = start === '' ? [] : [markdown(`**最近一次回答的开头**\n${plain(start)}`)]
  const words = brief(first, ANSWER_LENGTH)
  const begun: Element[] = words === '' ? [] : [markdown(`**第一句话**\n${plain(words)}`)]
  const elements = [
    markdown(
      `已接管 **${plain(nameOf(session))}**。在这个话题里发消息就是对它说话，它干活时发“停”就中断；电脑上的终端照常能用。`,
    ),
    note(`目录：${plain(cwd)}`),
    ...begun,
    ...latest,
    row(button('完整记录', RECORD, { sessionId })),
  ]
  return card(elements, { summary: `已接管：${nameOf(session)}` })
}

/** The latest thing the assistant said in `history`; undefined when it said nothing. */
export function latestAnswer(history: History | undefined): string | undefined {
  const said = history?.updates.findLast(isAnswer)
  return said === undefined ? undefined : textAt(said.content, 'text')
}

function isAnswer({ kind, content }: SessionUpdate): boolean {
  return kind === 'message_chunk' && textAt(content, 'role') === 'assistant' && textAt(content, 'text').trim() !== ''
}

/** Asks whether the topic `threadId` is to follow its terminal, which went to another conversation (spec §9.7). */
export function followCard(threadId: string): Card {
  const question = '这个终端开始了另一段对话。本话题要继续跟着它吗？'
  const elements = [
    markdown(question),
    note('选好之前，在本话题里发的话不会执行。'),
    row(button('继续用本话题', ACTIONS.follow, { threadId }, 'primary'), button('不用', ACTIONS.stay, { threadId })),
  ]
  return card(elements, { summary: question })
}

/** What a follow card becomes once it is answered or no longer holds: `text`, and no button. */
export function settledCard(text: string): Card {
  return card([note(text)], { summary: text })
}
