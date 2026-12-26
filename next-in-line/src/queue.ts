// Who waits for the user, in what order. Pure: the clock and the marks come in as arguments.
import type { Session } from './sessions.ts'
import type { Tail } from './transcript.ts'

/** A session left this long is not called any more, only listed. Nine in ten returns come within an hour. */
export const SET_ASIDE_MS = 2 * 3600_000
/** A session whose turn is over but whose background command runs usually goes on by itself; after this it is called. */
export const SHELL_GRACE_MS = 10 * 60_000

export interface Stop {
  /** Names this very stop: marks and briefs hold for it and not for the next one of the same session. */
  readonly id: string
  readonly session: Session
  readonly tail: Tail
  readonly since: number
}

export interface Marks {
  /** Session ID to the stop the user is done with. The next stop of that session is called again. */
  readonly done: ReadonlyMap<string, string>
  /** Session ID to the stop put off and the order it was put off in. */
  readonly later: ReadonlyMap<string, { stopId: string; order: number }>
}

export interface Line {
  readonly waiting: readonly Stop[]
  readonly stillRunning: readonly Stop[]
  readonly setAside: readonly Stop[]
}

/** What the arrow keys can stand on: a session, or the title of the group that is set aside. */
export type Spot = Stop | 'aside'

export function spots(line: Line, asideOpen: boolean): Spot[] {
  const aside: Spot[] = line.setAside.length === 0 ? [] : asideOpen ? ['aside', ...line.setAside] : ['aside']
  return [...line.waiting, ...line.stillRunning, ...aside]
}

export function stopOf(session: Session, tail: Tail): Stop | undefined {
  if (session.status === 'busy') return undefined
  if (tail.said === '' && tail.told.length === 0) return undefined // opened, nothing asked yet
  // Opening a dialog moves the status clock, so a finished turn is timed by what the session last said.
  const midTurn = tail.question !== undefined || tail.approval !== undefined
  // A dialog opened after the last answer is a stop of its own: the session says nothing new, yet it now wants something else.
  const id = session.status === 'waiting' ? `${tail.stopId} ${session.waitingFor ?? ''}` : tail.stopId
  return { id, session, tail, since: midTurn ? session.statusSince : (tail.saidAt ?? session.statusSince) }
}

export function lineUp(stops: readonly Stop[], marks: Marks, now: number): Line {
  const open = stops.filter(stop => marks.done.get(stop.session.id) !== stop.id)
  const put = (stop: Stop): number => {
    const later = marks.later.get(stop.session.id)
    return later?.stopId === stop.id ? later.order : 0
  }
  const running = (stop: Stop): boolean => stop.session.status === 'shell' && !stop.session.showsBatch && now - stop.since < SHELL_GRACE_MS
  const aside = (stop: Stop): boolean => now - stop.since >= SET_ASIDE_MS
  return {
    waiting: open.filter(s => !running(s) && !aside(s)).sort((a, b) => put(a) - put(b) || a.since - b.since),
    stillRunning: open.filter(running).sort((a, b) => a.since - b.since),
    setAside: open.filter(aside).sort((a, b) => b.since - a.since),
  }
}
