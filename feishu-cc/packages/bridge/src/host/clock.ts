// The clock the host, the core and the plugins read time from (spec §5.2, "工厂收到的东西"): the real one wraps the
// system clock, and tests pass a fake one they move by hand.

export interface Clock {
  /** Milliseconds since the epoch, as Date.now(). */
  now(): number
  /** Calls `fn` once, `ms` from now; the function returned cancels it. */
  setTimeout(fn: () => void, ms: number): () => void
}

function now(): number {
  return Date.now()
}

function after(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms)
  return () => {
    clearTimeout(timer)
  }
}

export const systemClock: Clock = { now, setTimeout: after }

/**
 * `at`, an instant (milliseconds since the epoch, or ISO 8601), as the time of day it is in this machine's time zone:
 * HH:MM:SS, on a 24-hour clock. The way a line a person reads gives a moment (spec §3.5, §8.1).
 */
export function timeOfDay(at: number | string): string {
  const date = new Date(at)
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(twoDigits).join(':')
}

/**
 * `at` as a line a person reads at `now` gives it: its time of day (timeOfDay), with its date before it, MM-DD, when it
 * is not on the day `now` is on, both in this machine's time zone (spec §8.1 "连接状态").
 */
export function momentOf(at: number, now: number): string {
  const date = new Date(at)
  if (date.toDateString() === new Date(now).toDateString()) return timeOfDay(at)
  return `${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())} ${timeOfDay(at)}`
}

/** How long from `now` until the next midnight in this machine's time zone, when a line's today ends. */
export function untilMidnight(now: number): number {
  const midnight = new Date(now)
  midnight.setHours(24, 0, 0, 0)
  return midnight.getTime() - now
}

/** A part of a date or a time, written with two digits. */
function twoDigits(part: number): string {
  return String(part).padStart(2, '0')
}
