// The world of the `next-in-line` plugin's tests (spec §12): the real core and the fake Feishu (test/chat-world.ts), the
// sessions' transcripts and what a model says of them the test's own, and the person who leaves the computer and comes
// back (test/fixtures/presence.ts).

import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { History, Json, SessionUpdate } from '../src/host/contract.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { SETTLE_MS, SOON_MS, TICK_MS } from '../src/plugins/next-in-line/queue.ts'
import { SURE_MS } from '../src/plugins/next-in-line/stops.ts'
import { chatWorld, quiet, registration, type Seen, USER } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { AT_COMPUTER, person } from './fixtures/presence.ts'
import { shows } from './fixtures/shows.ts'
import { wired } from './fixtures/wired.ts'

export const MINUTE_MS = 60_000
export const AWAY_MS = 15 * MINUTE_MS

/** What it takes from the round in which the person is first seen away to the one that is sure of it. */
export const SEEN_MS = SURE_MS + TICK_MS

/** Something of a turn in a transcript, written at `at`. */
export function entry(kind: string, at: number, content: Readonly<Record<string, Json>>): SessionUpdate {
  return { kind, uuid: `${kind}-${String(at)}`, promptId: 'p-1', committed: true, content: { ...content, at } }
}

export function said(at: number, text: string): SessionUpdate {
  return entry('message_chunk', at, { role: 'assistant', text })
}

/** A bridge with the plugin, its sessions' transcripts the test's own. */
export async function queued(
  t: TestContext,
  {
    reminder = [] as readonly string[],
    takeover = false,
    paired = true,
    dirs = ['/'] as readonly string[],
    beside = [] as readonly string[],
  } = {},
) {
  const w = await chatWorld(t, { reminder: ['reply_notice: true', ...reminder], takeover, paired, dirs, beside })
  const histories = new Map<string, History>()
  wired.answer = (request) => {
    if (request.op === 'classify') return { movesSession: false }
    if (request.op !== 'history') return undefined
    return { history: histories.get(request.sessionId) ?? { updates: [], lastUuid: null } }
  }
  /** Time passes, one round of the plugin after another. */
  const pass = async (ms: number): Promise<void> => {
    for (let gone = 0; gone < ms; gone += TICK_MS) {
      await w.walk(Math.min(TICK_MS, ms - gone))
      await quiet()
    }
  }
  /** What a change brings is on the card. */
  const settle = async (): Promise<void> => {
    for (const ms of [SOON_MS, SETTLE_MS, SOON_MS]) {
      await w.walk(ms)
      await quiet()
    }
  }
  const open = (sessionId: string, name: string | null = null, cwd = '/home/u/project'): void => {
    w.via().sessions.upsert({ ...registration(sessionId, name), cwd })
    w.via().sessions.setLiveness(sessionId, 'attached')
  }
  /** The phone rang at `at` in the topic of `sessionId` for what it waits with, as the plugins that show it there tell. */
  const rings = (sessionId: string, at = w.clock.now()): void => {
    const rang = shows.rang ?? assert.fail('nothing shows the sessions')
    rang(sessionId, at)
  }
  /** The session runs, then stops, the last thing in its transcript `text`, said now. */
  const stops = (sessionId: string, text = '测试都通过了', ended?: History['ended']): void => {
    w.does(sessionId, 'busy')
    const updates = [said(w.clock.now(), text)]
    histories.set(sessionId, { updates, lastUuid: 'u', ...(ended === undefined ? {} : { ended }) })
    w.does(sessionId, 'idle')
  }
  /** The person interrupts the turn the session runs, which says so and is idle; nothing in its transcript does. */
  const interrupts = (sessionId: string): void => {
    const ended = { interrupted: true, reason: 'aborted' }
    w.via().sessions.setState(sessionId, { state: 'idle', waitingFor: null, promptId: 'p-1', ended })
  }
  /** The cards of the queue's topic, the first message of it left out, by their IDs. */
  const cards = (): string[] =>
    w
      .side()
      .posted.filter(({ threadId }) => threadId !== null && w.via().bindings.byThread(threadId) === undefined)
      .map(({ messageId }) => messageId)
  /** What a model is asked from now on, by session, each answered with what `say` gives; a hold keeps it waiting. */
  const model = (say: (text: string) => string | undefined): (readonly [string, string])[] => {
    const asked: (readonly [string, string])[] = []
    const before = wired.answer
    wired.answer = (request) => {
      if (request.op !== 'ask') return before(request)
      asked.push([request.sessionId, request.text])
      const line = say(request.text)
      return line === undefined ? { failed: '模型没有回答' } : { said: line }
    }
    return asked
  }
  /** What the queue shows now. */
  const queue = () => w.shows(cards().at(-1) ?? assert.fail('no card of the queue'))
  /** The person leaves the computer now, and nothing is touched from then on, for all it can tell. */
  const leaves = (locked = false, asleep = (): number => 0): void => {
    const from = w.clock.now()
    Object.defineProperty(person, 'now', {
      configurable: true,
      enumerable: true,
      get: () => ({ locked, idleMs: w.clock.now() - from - asleep() }),
    })
  }
  /** From now on it is told `value` of the person. */
  const tells = (value: typeof person.now): void => {
    Object.defineProperty(person, 'now', { configurable: true, enumerable: true, writable: true, value })
  }
  const comesBack = (): void => {
    tells(AT_COMPUTER)
  }
  /** The settings are saved, those of `reminder` and the directories let in. */
  const save = (lines: readonly string[], into: readonly string[] = dirs): Promise<void> =>
    w.reload({ allowlist: [USER], newDirs: [], reminder: ['reply_notice: true', ...lines], dirs: [...into] })
  t.after(comesBack)
  return {
    ...w,
    save,
    rings,
    interrupts,
    histories,
    pass,
    settle,
    open,
    stops,
    model,
    cards,
    queue,
    leaves,
    tells,
    comesBack,
  }
}

export type World = Awaited<ReturnType<typeof queued>>

/** The link the button `label` of a card opens. */
export function linkOn({ buttons }: Seen, label: string): string {
  const link = buttons.get(label)
  return typeof link === 'string' ? link : assert.fail(`${label} opens no link`)
}

/** The clock's time of day at `at`, as a line has it. */
export function clockText(at: number): string {
  const date = new Date(at)
  return [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':')
}

/** Feishu knows a message by its key: a second reply with one gives back the first, as it was. */
export function dedupes(): void {
  const { side } = fakeService
  const reply = side.reply.bind(side)
  side.reply = (messageId, content, inThread, uuid) =>
    side.posted.find((one) => one.uuid === uuid) ?? reply(messageId, content, inThread, uuid)
}

/** The next reply reaches Feishu, and its answer is lost on the way. */
export function losesAnswer(): void {
  const { side } = fakeService
  const reply = side.reply.bind(side)
  side.reply = (...args) => {
    side.reply = reply
    reply(...args)
    throw new FeishuError('transient', '回答没到')
  }
}
