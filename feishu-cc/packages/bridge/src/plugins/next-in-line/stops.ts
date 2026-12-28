// Where a session stopped (spec §12.1): since when, what it wants of the person, the order the sessions are called in,
// and when the phone is to ring. Pure functions.

import type { Activity, History, Json, Session, SessionState, SessionUpdate } from '../../host/contract.ts'
import { argument, brief, type Topic } from '../../ui/card.ts'
import { excerpt } from '../../ui/excerpt.ts'
import { latestAnswer } from '../takeover/cards.ts'

/** A session stopped this long ago is not called any more, only listed: nine in ten returns come within an hour. */
export const ASIDE_MS = 7_200_000

/** A session is stopped this long before it makes the phone ring: many go on by themselves, or are answered at once. */
export const STOPPED_MS = 300_000

/** The model is asked about a stop once it lasted this long: most of them are over before. */
export const ASK_MS = 60_000

/** How long the topic of a session taken over may take to come; then it may be asked for again. */
export const COMING_MS = 30_000

/** How much of what a session wants a line shows, in characters. */
const WANTED = 80

/** One stop of a session, as the plugin's store keeps it. */
export interface Stop {
  readonly state: Activity
  readonly waitingFor: string | null
  /** When the bridge saw it stop, in ms. */
  readonly seenAt: number
  /** Whether it had stopped before the bridge saw it: since when, only its transcript says. */
  readonly isFound: boolean
  /** When the last thing of its turn was written, once that is read; until then, and for one held up, `seenAt`. */
  readonly since: number
  /** When its transcript was last read for it, in ms; null before, when it is not shown. */
  readonly readAt: number | null
  /** What it said last, or the end of it; null when it said nothing, or that is not known. */
  readonly said: string | null
  /** Whether `said` is only its end. */
  readonly isPart: boolean
  /** The call it is held up on, as its terminal words it. */
  readonly held: string | null
  /** Whether nothing was ever answered in it: nobody waits there. */
  readonly blank: boolean
  /** How the latest turn ended: with its answer, interrupted, or on an error; null for otherwise, and while not known. */
  readonly ending: NonNullable<History['ended']> | null
}

export function newStop(now: Pick<SessionState, 'state' | 'waitingFor'>, seenAt: number, isFound: boolean): Stop {
  const { state, waitingFor } = now
  const unread = { readAt: null, said: null, isPart: false, held: null, blank: false }
  return { state, waitingFor, seenAt, isFound, since: seenAt, ...unread, ending: null }
}

/** The stop the store gave back; undefined when it holds none. */
export function asStop(value: unknown): Stop | undefined {
  return typeof value === 'object' && value !== null && 'seenAt' in value ? (value as Stop) : undefined
}

/** `stop` with what its transcript says of it; one that cannot be read leaves it as it was seen. */
export function readInto(stop: Stop, history: History | undefined, readAt: number): Stop {
  if (history === undefined) return { ...stop, readAt }
  const answer = latestAnswer(history)
  const since = sinceOf(stop, history)
  // Read before, and written on since: another turn ended while the bridge was away.
  const isAnother = stop.readAt !== null && since > stop.since
  return {
    ...stop,
    readAt,
    since,
    ...wordsOf(answer ?? ''),
    held: heldOn(history.updates.at(-1)),
    blank: answer === undefined,
    ending: (isAnother ? null : stop.ending) ?? history.ended ?? null,
  }
}

/** What a session is held up on may be a subagent's, of which its transcript has nothing: it stopped as it was seen to. */
function sinceOf({ state, isFound, seenAt }: Stop, history: History): number {
  return state === 'idle' || isFound ? (lastAt(history) ?? seenAt) : seenAt
}

/** What is said and done in a turn. A command's lines, `/compact`'s notice and the mark of a turn's end come after. */
const OF_TURNS = ['message_chunk', 'tool_call', 'tool_call_update']

/** When the last thing of a turn in the transcript was written; undefined when it does not say. */
function lastAt({ updates }: History): number | undefined {
  const ofTurns = updates.filter(({ kind }) => OF_TURNS.includes(kind))
  const moments = ofTurns.flatMap(({ content }) => argument(content, 'at') ?? [])
  return moments.filter((at) => typeof at === 'number').at(-1)
}

/** What a line shows of `answer`: all of a short one, or the end of it. */
function wordsOf(answer: string): Pick<Stop, 'said' | 'isPart'> {
  if (Array.from(answer).length > WANTED) return { said: endOf(answer), isPart: true }
  const said = excerpt(answer, WANTED)
  return { said: said === '' ? null : said, isPart: false }
}

/** The end of an answer, in a line: what a session wants is said last. */
function endOf(answer: string): string | null {
  const paragraphs = answer.split(/\n\s*\n/).map((paragraph) => excerpt(paragraph, WANTED))
  return paragraphs.findLast((line) => line !== '') ?? null
}

/** The call `latest` is, `Bash(rm -r out)`; for a question, what is asked alone. Null when it is no call. */
function heldOn(latest: SessionUpdate | undefined): string | null {
  if (latest?.kind !== 'tool_call') return null
  const look = argument(latest.content, 'look') ?? null
  const [name, rest] = [textAt(look, 'name'), textAt(look, 'rest')]
  const line = name === 'Question' ? rest.replace(/^\((.*)\)$/s, '$1') : `${name}${rest}`
  return line === '' ? null : brief(line, WANTED)
}

function textAt(value: Json, name: string): string {
  const found = argument(value, name)
  return typeof found === 'string' ? found : ''
}

/** What the session wants of the person, in a line: the model's, once it said it. */
export function wants({ stop: { state, waitingFor, said, held, ending }, asked }: Waiting): string {
  if (state !== 'idle') return heldUp(waitingFor, held)
  if (ending === 'interrupted') return '被打断了，等你说下一句'
  if (ending === 'error') return `出错停下了，不会自己恢复：${said ?? '原因看终端'}`
  return asked?.line ?? said ?? '停下来了，等你说下一句'
}

/** Whether the model is to say what the session wants: its own words are too long for a line, and it was not asked yet. */
export function isToAsk({ stop: { state, ending, isPart, since }, asked }: Waiting, now: number): boolean {
  return (
    state === 'idle' &&
    ending !== 'interrupted' &&
    ending !== 'error' &&
    isPart &&
    asked === undefined &&
    now - since >= ASK_MS
  )
}

function heldUp(waitingFor: string | null, held: string | null): string {
  if (waitingFor === 'permission prompt') return held === null ? '停在确认框上，等你允许或拒绝' : `等你批准：${held}`
  if (waitingFor === 'input needed') return held === null ? '问了你一个问题，等你回答' : `问你：${held}`
  return waitingFor === 'dialog open' ? '终端里开着一个对话框，要在电脑上操作' : '停下来等你操作'
}

/** A session that waits, with what its line needs. */
export interface Waiting {
  readonly session: Session
  readonly stop: Stop
  /** Its topic; undefined for one that is not taken over, or has none yet. */
  readonly topic: Topic | undefined
  /** Whether it was taken over just now, its topic on the way. */
  readonly isComing: boolean
  /** That the phone rang for it in its topic; undefined for never. */
  readonly told: Told | undefined
  /** What the model was asked of this stop; undefined before. */
  readonly asked: Asked | undefined
}

/** The phone rang for a session in its topic at `rangAt`, for a stop that had begun when that was told, at `toldAt`. */
export interface Told {
  readonly rangAt: number
  readonly toldAt: number
}

/** That the model was asked what a session wants, once for the stop that began at `since`. */
export interface Asked {
  readonly since: number
  /** What it said; null while it said nothing. */
  readonly line: string | null
}

/** Who waits for the person: those called, the longest waiting first; and those set aside, the latest first. */
export interface Line {
  readonly waiting: readonly Waiting[]
  readonly aside: readonly Waiting[]
}

export function lineUp(all: readonly Waiting[], now: number): Line {
  const shown = all.filter(({ stop }) => stop.readAt !== null && !(stop.state === 'idle' && stop.blank))
  const sorted = shown.toSorted((a, b) => a.stop.since - b.stop.since)
  const isAside = ({ stop }: Waiting): boolean => now - stop.since >= ASIDE_MS
  return { waiting: sorted.filter((one) => !isAside(one)), aside: sorted.filter(isAside).toReversed() }
}

/**
 * The sessions that would have the phone ring at `now`: nothing else told the person of them, who had gone by `goneAt`;
 * with that not known, those that may be.
 */
export function unheard({ waiting }: Line, now: number, goneAt?: number): readonly Waiting[] {
  return waiting.filter((one) => now - one.stop.since >= STOPPED_MS && isUntold(one, goneAt))
}

/** The card of what a session is held up on may be there this long before the session says that it waits. */
const ASKED_MS = 10_000

/**
 * One without a topic, unless that is on its way, or one the phone did not ring for in its topic. The person knows of
 * a turn they interrupted.
 */
function isUntold({ topic, isComing, told, stop }: Waiting, goneAt: number | undefined): boolean {
  if (stop.ending === 'interrupted') return false
  if (topic === undefined) return !isComing
  const from = stop.state === 'idle' ? stop.since : stop.since - ASKED_MS
  return told === undefined || told.toldAt < from || isLeft(told, from, goneAt)
}

/** Whether they went between the ring and the stop: the answer rang as its card came, and was still written then. */
function isLeft({ rangAt }: Told, from: number, goneAt: number | undefined): boolean {
  return goneAt === undefined ? rangAt < from : rangAt < goneAt && goneAt < from
}

/** Whether the person is at the computer, as far as it can tell. */
export interface Presence {
  /** Null when it does not say. */
  readonly locked: boolean | null
  /** How long the keyboard and the mouse were not touched, in ms. */
  readonly idleMs: number
}

/** Whether the person is at work: the screen is open, and something was touched within `after`. */
export function isThere({ locked, idleMs }: Presence, after: number): boolean {
  return locked !== true && idleMs < after
}

/** A time away from the computer, as the looks at it found it, one after another. */
export interface Away {
  /** The last touch before it, in ms. */
  readonly since: number
  /** The first of the looks that followed each other closely, and the latest. */
  readonly from: number
  readonly seenAt: number
  /** How long nothing was touched at the latest. */
  readonly idleMs: number
}

/** Two looks further apart do not follow each other: the computer slept in between. They come every 15 s. */
export const GAP_MS = 35_000

/**
 * The time away the person is found in at `now`: `before`, which goes on until they are found at work, or a new one. A
 * touch on a locked screen ends none: somebody passed.
 */
export function awayOn(before: Away | undefined, { idleMs }: Presence, now: number): Away {
  const isNear = before !== undefined && now - before.seenAt <= GAP_MS
  return { since: before?.since ?? now - idleMs, from: isNear ? before.from : now, seenAt: now, idleMs }
}

/**
 * How long the person must be found away, and nothing touched meanwhile, before that is sure: they sit at the lock
 * screen of a computer that woke, which may count the sleep as time in which nothing was touched.
 */
export const SURE_MS = 60_000

export function isSure({ from, seenAt, idleMs }: Away): boolean {
  return Math.min(seenAt - from, idleMs) >= SURE_MS
}
