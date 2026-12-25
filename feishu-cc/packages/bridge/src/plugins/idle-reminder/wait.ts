// A session's wait for the person (spec §12.1), and when it is due for a reminder. Pure functions.

import type { Activity, History, Session, SessionState } from '../../host/contract.ts'
import type { Config, Threshold } from '../../host/config-schema.ts'
import { expandHome, isWithin } from '../../host/dirs.ts'
import { argument } from '../../ui/card.ts'

/** A wait, as the plugin's store keeps it under its session. */
export interface Wait {
  readonly state: Activity
  readonly waitingFor: string | null
  /** Since when, in ms. */
  readonly since: number
  /** How many reminders it had. */
  readonly sent: number
  /** When it had the last one. */
  readonly remindedAt: number | null
  /** When the session was taken over, from which the threshold counts anew until the next reminder; null if it was not. */
  readonly takenAt: number | null
  /** When the next one is due, whatever the count and the threshold: the person put it off. */
  readonly later: number | null
  /** The card of the last reminder, its buttons still there. */
  readonly card: string | null
  /** The start of the session's latest answer, as that card shows it. */
  readonly answer: string | null
  /** How the latest turn ended: with its answer, or interrupted; null for otherwise, and while not known. */
  readonly ending: NonNullable<History['ended']> | null
}

export function newWait({ state, waitingFor }: Pick<SessionState, 'state' | 'waitingFor'>, since: number): Wait {
  const reminders = { sent: 0, remindedAt: null, takenAt: null, later: null, card: null }
  return { state, waitingFor, since, ...reminders, answer: null, ending: null }
}

/** The wait the store gave back; undefined when it holds none. */
export function asWait(value: unknown): Wait | undefined {
  return typeof value === 'object' && value !== null && 'since' in value ? (value as Wait) : undefined
}

/** Whether a session in `state` waits, as `count_mode` counts. */
export function counts(state: Activity, reminder: Config['reminder']): boolean {
  return state !== 'busy' || reminder.count_mode === 'since_last_activity'
}

/**
 * How long the session waits before a reminder: `off` in an excluded directory, or taken over when those are not
 * reminded of; else its own threshold, its directory's, the innermost first, or everyone's.
 */
export function thresholdOf(
  { sessionId, cwd }: Pick<Session, 'sessionId' | 'cwd'>,
  takenOver: boolean,
  reminder: Config['reminder'],
  home: string,
): Threshold {
  if (takenOver && !reminder.remind_taken_over) return 'off'
  if (reminder.exclude_dirs.some((dir) => isWithin(cwd, dir, home))) return 'off'
  const own = reminder.per_session[sessionId]
  if (own !== undefined) return own
  const [innermost] = Object.entries(reminder.per_session)
    .filter(([dir]) => /^[/~]/.test(dir) && isWithin(cwd, dir, home))
    .toSorted(([a], [b]) => expandHome(b, home).length - expandHome(a, home).length)
  return innermost?.[1] ?? reminder.threshold
}

/** When the wait is due for its next reminder; undefined when it gets none. */
export function dueAt(wait: Wait, threshold: Threshold, reminder: Config['reminder']): number | undefined {
  if (wait.later !== null) return wait.later
  if (threshold === 'off' || wait.sent >= reminder.max_times) return undefined
  if (wait.takenAt !== null) return wait.takenAt + threshold
  return wait.remindedAt === null ? wait.since + threshold : wait.remindedAt + reminder.repeat_every
}

/** When the last thing of a turn in the transcript was written; undefined when it does not say. A slash command is none. */
export function lastAt(history: History | undefined): number | undefined {
  const ofTurns = history?.updates.filter(({ kind }) => kind !== 'command' && kind !== 'command_output') ?? []
  const moments = ofTurns.flatMap(({ content }) => argument(content, 'at') ?? [])
  return moments.filter((at) => typeof at === 'number').at(-1)
}
