// The cards of the `takeover` plugin (spec §8.4, §9): a topic's header card, the note that opens the topic, and the card
// that asks whether the topic is to follow a terminal that went to another conversation. Pure functions.

import { basename } from 'node:path'
import type { History, Session, SessionUpdate, Takeover } from '../../host/contract.ts'
import {
  brief,
  button,
  card,
  type Element,
  interruptButton,
  markdown,
  note,
  plain,
  row,
  type Tone,
} from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'
import { bytesOf, cutText, shownText, TABLES } from '../render/text.ts'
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

/** How much of the first words the opening note shows, in characters. */
const WORDS_LENGTH = 300

/** The room the latest answer has in the opening note: a card takes 30 KB. */
const ROOM = { bytes: 24_000, tables: TABLES }

/**
 * What a session is called: its name, or its directory's with the start of its ID, which tells two of one directory
 * apart; in a group, where neither is written, none.
 */
export function nameOf(session: Session, inGroup = false): string {
  if (session.name === null && inGroup) return '新对话'
  return session.name ?? `${basename(session.cwd)} · ${session.sessionId.slice(0, 8)}`
}

/**
 * What a session is called where only the beginning of a line shows: Feishu's message list, which puts the bot's name
 * before it. A label the person begins names with (`doing|…`) goes to the end, since names that share it look the same.
 * Only a short word of Latin letters counts: in `修登录|doing` the label is at the end already.
 */
function listedName(session: Session, inGroup: boolean): string {
  return nameOf(session, inGroup).replace(/^([\w-]{1,12})\|\s*(\S.*)$/, '$2|$1')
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
 * when that is so, so that pressing it, the other and it again within 10 s is no repeated click (spec §4.4 "去重"). In a
 * group, where others read it, it has nothing of the computer, no button for the whole session, and how to go on.
 */
export function headerCard(session: Session, takeover: Takeover | undefined, inGroup = false): Card {
  const { sessionId } = session
  const enabled = takeover?.enabled === true
  const args = { sessionId, since: takeover?.since ?? 0 }
  const state = enabled ? '已接管' : '已停止接管'
  const toggle = enabled ? button('停止接管', ACTIONS.off, args) : button('重新接管', ACTIONS.on, args, 'primary')
  const interrupt = enabled ? [interruptButton(CANCEL, { sessionId })] : []
  const { about, record } = aboutOf(session, inGroup)
  const elements = [
    markdown(`**${state}** · ${terminalText(session, enabled)}`),
    note(about),
    row(...interrupt, ...record, toggle),
  ]
  return card(elements, {
    title: nameOf(session, inGroup),
    tone: toneOf(session, enabled),
    summary: enabled ? listedName(session, inGroup) : `${listedName(session, inGroup)}（${state}）`,
  })
}

/** What a header card says of the session, and its button for the whole of it. */
interface About {
  readonly about: string
  readonly record: readonly Element[]
}

const IN_GROUP: About = { about: '接着说，在这个话题里 @我。目前只有叫我来的人能指挥。', record: [] }

function aboutOf({ cwd, sessionId }: Session, inGroup: boolean): About {
  if (inGroup) return IN_GROUP
  const about = `目录：${plain(cwd)}\n会话 ID：${plain(sessionId)}`
  return { about, record: [button('完整记录', RECORD, { sessionId })] }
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

/** What the opening note says of the session. */
export interface Opening {
  /** The latest thing Claude said in it. */
  readonly answer?: string | undefined
  /** The words one a form opened begins with, which stand nowhere else once the form's card is the header. */
  readonly first?: string | undefined
  /** The answer without its Markdown: for a note Feishu refused. */
  readonly bare?: boolean
  /** Whether it may stand in a group. */
  readonly inGroup?: boolean
}

/**
 * The first reply under the header card, without which Feishu opens no topic: only what the header does not say. That
 * is where the session had got to, its whole latest answer: what it wants of the person is said at its end, and they
 * come here to say the next word (requirements §7, 2026-12-26); and a line for one nothing was said in.
 */
export function openingCard(
  session: Session,
  { answer = '', first = '', bare = false, inGroup = false }: Opening,
): Card {
  const words = brief(first, WORDS_LENGTH)
  const begun: Element[] = words === '' ? [] : [markdown(`**第一句话**\n${plain(words)}`)]
  const said = [...begun, ...latestOf(answer, bare)]
  return card(said.length === 0 ? [note('在这个话题里发消息，就是对它说话')] : said, {
    summary: `已接管：${nameOf(session, inGroup)}`,
  })
}

function latestOf(answer: string, bare: boolean): Element[] {
  if (answer.trim() === '') return []
  const end = bare ? bareEnd(answer) : cutText(answer, 0, ROOM)
  const shown = bare ? plain(answer.slice(0, end)) : shownText(answer, 0, end)
  const rest = end < answer.length ? [note('没放完，后面的点上面那张卡片的“完整记录”看。')] : []
  return [note('最近一次回答'), markdown(shown), ...rest]
}

/** Where `answer` without its Markdown is cut to fit: each mark made harmless takes the room of several. */
function bareEnd(answer: string): number {
  let end = answer.length
  while (bytesOf(plain(answer.slice(0, end))) > ROOM.bytes) end = Math.floor(end * 0.8)
  return end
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

/** What a card becomes once it is answered or no longer holds: `text`, and no button. */
export function settledCard(text: string): Card {
  return card([note(text)], { summary: text })
}
