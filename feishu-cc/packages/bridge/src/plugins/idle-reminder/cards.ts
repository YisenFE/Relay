// The cards of the `idle-reminder` plugin (spec §12.2). Pure functions.

import type { Session } from '../../host/contract.ts'
import { button, card, type Element, markdown, note, plain, row } from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'
import { ACTIONS as TAKEOVER, nameOf } from '../takeover/cards.ts'
import type { Wait } from './wait.ts'

/** How the plugin's buttons are named: the keys it answers `card.action` by. */
export const ACTIONS = {
  snooze: 'idle-reminder.snooze',
  mute: 'idle-reminder.mute',
  choose: 'idle-reminder.choose',
  threshold: 'idle-reminder.threshold',
} as const

/** The thresholds "改提醒时间" offers, in minutes. */
export const CHOICES = [5, 15, 30, 60, 120, 240]

/** What a reminder's card is made of. */
export interface Reminder {
  readonly session: Session
  readonly wait: Wait
  readonly takenOver: boolean
  readonly now: number
  /** What the last press on it came to. */
  readonly said?: string
  /** The person is choosing another threshold. */
  readonly choosing?: boolean
}

/** A length of time in words, to the minute. */
export function minutesText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60]
  if (hours === 0) return `${String(rest)} 分钟`
  return rest === 0 ? `${String(hours)} 小时` : `${String(hours)} 小时 ${String(rest)} 分钟`
}

const WAITING: Readonly<Record<string, string>> = {
  'permission prompt': '停在确认框上，等你允许或拒绝',
  'input needed': '问了你一个问题，等你回答',
  'dialog open': '终端里开着一个对话框，等你操作',
}

/** What an idle session waits after: `otherwise` is a turn that failed, and one nobody can say how it ended. */
const ENDED = {
  answer: '回答完了，等你说下一句',
  interrupted: '被中断了，等你说下一句',
  otherwise: '停下来了，等你说下一句',
} as const

/** What the session waits for. */
function waitingText({ state, waitingFor, ending }: Wait): string {
  if (state === 'busy') return '还在执行，但一直没有新动静'
  if (state === 'idle') return ENDED[ending ?? 'otherwise']
  return WAITING[waitingFor ?? ''] ?? '停下来等你操作'
}

export function reminderCard({ session, wait, takenOver, now, said, choosing = false }: Reminder): Card {
  const { sessionId, cwd } = session
  const long = minutesText((wait.remindedAt ?? now) - wait.since)
  const title = `${nameOf(session)}：${wait.state === 'busy' ? `${long}没有动静` : `等了你 ${long}`}`
  // Each rendering's buttons are its own: the core drops the same button pressed twice within 10 s (spec §4.4 "去重").
  const args = { sessionId, at: now }
  // On a row of its own: with all four side by side, a wide screen cuts their labels short rather than wrap.
  const take = takenOver ? [] : [row(button('在飞书接管', TAKEOVER.on, { sessionId }, 'primary'))]
  const answer = wait.answer === null ? [] : [markdown(`**最近一次回答的开头**\n${plain(wait.answer)}`)]
  const choices: Element[] = choosing
    ? [
        markdown('这个会话等多久再提醒？'),
        row(...CHOICES.map((n) => button(minutesText(n * 60_000), ACTIONS.threshold, { ...args, minutes: n }))),
      ]
    : []
  return card(
    [
      markdown(waitingText(wait)),
      ...answer,
      note(`目录：${plain(cwd)}`),
      ...(said === undefined ? [] : [markdown(`**${said}**`)]),
      ...take,
      row(
        button('30 分钟后再提醒', ACTIONS.snooze, args),
        button('别再提醒', ACTIONS.mute, args),
        button('改提醒时间', ACTIONS.choose, args),
      ),
      ...choices,
    ],
    { title, tone: 'orange', summary: title },
  )
}

/** What a reminder's card becomes once it no longer holds: why, and no button. */
export function pastCard(session: Session | undefined, why: string): Card {
  const title = session === undefined ? '空闲提醒' : nameOf(session)
  return card([note(why)], { title, tone: 'grey', summary: `${title}：${why}` })
}
