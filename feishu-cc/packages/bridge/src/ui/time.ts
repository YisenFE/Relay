// Moments as a person says them in Feishu, and how long something took as a terminal says it.

import { timeOfDay } from '../host/clock.ts'

const DAY_MS = 86_400_000

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/**
 * `at` as said at `now`, to the minute, in this machine's time zone: `今天 14:00`, `明天 09:00`, `周三 09:00` within the
 * six days ahead, `昨天 18:30`; any other day by its date, `12月31日 09:00`.
 */
export function momentText(at: number, now: number): string {
  return `${dayText(new Date(at), new Date(now))} ${timeText(at)}`
}

/** The time of day of `at`, to the minute. */
export function timeText(at: number): string {
  return timeOfDay(at).slice(0, 5)
}

function dayText(day: Date, today: Date): string {
  // Rounded: a day the clocks change on is an hour longer or shorter.
  const ahead = Math.round((midnight(day) - midnight(today)) / DAY_MS)
  if (ahead >= -1 && ahead <= 1) return ['昨天', '今天', '明天'][ahead + 1] ?? ''
  if (ahead > 1 && ahead < 7) return WEEKDAYS[day.getDay()] ?? ''
  return `${String(day.getMonth() + 1)}月${String(day.getDate())}日`
}

function midnight(day: Date): number {
  return new Date(day).setHours(0, 0, 0, 0)
}

/** How long `ms` is, as Claude Code says it, whole seconds past: `14s`, `1m 5s`, `2h 3m`. */
export function lasted(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const [minutes, hours] = [Math.floor(seconds / 60), Math.floor(seconds / 3600)]
  if (minutes === 0) return `${String(seconds)}s`
  return hours === 0 ? `${String(minutes)}m ${String(seconds % 60)}s` : `${String(hours)}h ${String(minutes % 60)}m`
}
