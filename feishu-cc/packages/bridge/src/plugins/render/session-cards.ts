// The messages of one session's turns (spec §10): what its updates, its state and the end of a turn change, and the one
// loop that brings Feishu up to it. A hook's handler only notes what changed; the loop runs `stream_interval` after,
// draws the turns in order, each on the messages posts.ts plans for it, and then moves the sync progress on.
//
// What must outlive the bridge is in the plugin's store, a record for each turn not finished and for the latest one
// (`SavedTurn`): each of its messages, where it starts and how far it got. The rest is read back from the transcript
// through `sessions.history`: so a turn met half way, after a restart or as a takeover begins, is shown whole.

import type {
  BindingsService,
  Clock,
  CompletedTurn,
  Json,
  PluginLog,
  Session,
  SessionsService,
  SessionState,
  SessionUpdate,
  Store,
  SyncCursor,
  SyncService,
  TakeoverService,
} from '../../host/contract.ts'
import { timeOfDay } from '../../host/contract.ts'
import type { Config } from '../../host/config-schema.ts'
import { brief } from '../../ui/card.ts'
import type { Card, FeishuService } from '../feishu/contract.ts'
import type { NextInLineService } from '../next-in-line/contract.ts'
import { endOf, extend, type Plan, type Post, type ProcessPost, type TextPost } from './posts.ts'
import { processCard, type ProcessView } from './process-card.ts'
import { failureOf, patchedSheet, refused, type Sheet, streamedSheet } from './sheet.ts'
import { cutOffCard, type Ending, leastCard, pageOf, runningCard, type View } from './turn-card.ts'
import { isObject, isSeen, keyOf, numberOf, type Tasks, tasksAfter, textOf, type Turn, turnOf, Typing } from './turn.ts'

/** What the plugin works with. */
export interface RenderParts {
  readonly feishu: FeishuService
  readonly sessions: SessionsService
  readonly bindings: BindingsService
  readonly sync: SyncService
  readonly takeover: TakeoverService
  /** The queue: the way back to it, and where it is told that the phone rang; undefined with that plugin off. */
  readonly queue: () => NextInLineService | undefined
  readonly store: Store
  readonly clock: Clock
  readonly log: PluginLog
  readonly display: Config['display']
  readonly reminder: Config['reminder']
  /** Aborted once the generation is disposed. */
  readonly signal: AbortSignal
}

/** How long after a turn's end its last entries may take to reach the transcript, when none says it is the last. */
export const SETTLE_MS = 1500

/** How long after a failure of Feishu's the cards are tried again. */
export const RETRY_MS = 15_000

/** How long a turn runs with nothing written before a card says that it does: a quick answer needs none. */
export const THINK_MS = 3000

/** A turn that began this long before the plugin was there to show it is marked as sent late. */
const LATE_MS = 10_000

/** A turn, as the store keeps it. */
interface SavedTurn {
  /** When it was first met, in ms: their order. */
  readonly met: number
  readonly posts: Post[]
  /** Whether it is shown late, and says so. */
  late: boolean
  /** How it ended, once its messages may say so. */
  ending: Ending | null
  /** Whether everything was sent that its end brings. */
  finished: boolean
}

/** A turn as this run of the bridge knows it. */
class LiveTurn {
  readonly promptId: string
  readonly saved: SavedTurn
  /** Its committed updates, in the transcript's order, by `keyOf`. */
  updates: Map<string, SessionUpdate>
  typing: Typing
  /** Its cards as this run holds them, by post. */
  readonly sheets: (Sheet | undefined)[]
  /** What each card is to show, by post, as JSON: the frame last put there. */
  readonly shown: (string | undefined)[]
  /** What each card shows, by post, and whether it is closed: the frame, or the form of it Feishu took. */
  readonly held: (readonly [Card, boolean] | undefined)[]
  /** Whether this run has shown anything of it. */
  touched: boolean
  /** Whether something changed since it was drawn. */
  dirty: boolean
  /** Whether the transcript has to be read for what it holds. */
  unread: boolean
  /** How it ended, once told, until its last entries are here. */
  told: Ending | undefined
  /** Whether what ended it may be shown now. */
  due: boolean
  /** Cancels the wait of its end. */
  cancel: (() => void) | undefined
  /** Cancels the wait for the card of a turn that writes nothing. */
  waiting: (() => void) | undefined

  constructor(promptId: string, saved: SavedTurn, unread: boolean) {
    this.promptId = promptId
    this.saved = saved
    this.updates = new Map()
    this.typing = new Typing()
    this.sheets = []
    this.shown = []
    this.held = []
    this.touched = false
    this.dirty = true
    this.unread = unread
    this.told = undefined
    this.due = false
    this.cancel = undefined
    this.waiting = undefined
  }

  /** Takes one committed update; whether it is new. */
  add(update: SessionUpdate): boolean {
    const key = keyOf(update)
    if (this.updates.has(key)) return false
    this.updates.set(key, update)
    if (isAnswer(update)) this.typing.committed(textOf(update.content, 'text'))
    return true
  }

  /** Takes the turn as the transcript holds it; what it does not hold yet stays after it. */
  read(updates: readonly SessionUpdate[]): void {
    for (const update of updates) this.add(update)
    const whole = new Map(updates.map((update) => [keyOf(update), update]))
    for (const [key, update] of this.updates) if (!whole.has(key)) whole.set(key, update)
    this.updates = whole
    this.unread = false
  }

  turn(before: Tasks): Turn {
    const updates = [...this.updates.values()]
    const last = updates.findLastIndex(({ kind }) => kind !== 'notice' && kind !== 'turn_ended')
    // The conversation compacted after a turn (`/compact`) is no part of it, though the transcript has it so.
    const own = updates.filter(({ kind }, at) => at <= last || kind === 'turn_ended')
    const isEnded = this.told !== undefined || this.saved.ending !== null
    return turnOf(isEnded ? own : updates, this.typing.text, before)
  }
}

function isAnswer({ kind, content }: SessionUpdate): boolean {
  return kind === 'message_chunk' && textOf(content, 'role') === 'assistant'
}

function opens({ kind, content }: SessionUpdate): boolean {
  return kind === 'message_chunk' && textOf(content, 'role') === 'user'
}

/** The sessions of which the store keeps a turn not finished. */
export function unfinished(store: Store): ReadonlySet<string> {
  const open = store.list().filter(({ value }) => isSaved(value) && !value.finished)
  return new Set(open.map(({ key }) => key.split('/')[1] ?? ''))
}

/** Whether a record is a turn as it is kept now: one of an earlier build, whose cards were others, is let go. */
function isSaved(value: unknown): value is SavedTurn {
  const { posts } = (isObject(value as Json) ? value : {}) as Partial<SavedTurn>
  return Array.isArray(posts) && posts.every((post) => 'messageId' in post)
}

/** Where the store keeps the turns of `sessionId`. */
export function savedKey(sessionId: string, promptId = ''): string {
  return `turn/${sessionId}/${promptId}`
}

export class SessionCards {
  private readonly parts: RenderParts
  private readonly sessionId: string
  /** The turns not finished, and the latest, in order. */
  private readonly turns: Map<string, LiveTurn>
  /** The session's plan, which a later turn goes on with, naming its tasks by id alone. */
  private tasks: Tasks
  /** The plan each turn began with. */
  private readonly before: Map<string, Tasks>
  /** Whether the plan is that of the whole transcript: not of what was written before the takeover, or while it was off. */
  private isPlanKnown: boolean
  /** The end told last of a turn not met yet. */
  private early: { readonly promptId: string | null; readonly ending: Ending } | undefined
  /** When this object began to hear the session, in ms. */
  private readonly startedAt: number
  /** The last transcript entry taken in. */
  private lastUuid: string | undefined
  private timer: (() => void) | undefined
  private drawing: boolean
  /** Whether something changed while drawing. */
  private again: boolean
  /** Whether what failed is worth trying at once: Feishu, or the topic, came while drawing. */
  private kicked: boolean

  constructor(parts: RenderParts, sessionId: string) {
    this.parts = parts
    this.sessionId = sessionId
    this.turns = new Map()
    this.tasks = new Map()
    this.before = new Map()
    this.isPlanKnown = false
    this.lastUuid = undefined
    this.early = undefined
    this.timer = undefined
    this.drawing = false
    this.again = false
    this.kicked = false
    this.startedAt = parts.clock.now()
    const own = savedKey(sessionId)
    const kept = parts.store.list().filter(({ key }) => key.startsWith(own))
    const turns = kept.flatMap(({ key, value }) => {
      if (isSaved(value)) return [new LiveTurn(key.slice(own.length), value, true)]
      parts.store.delete(key)
      return []
    })
    for (const turn of turns.sort((a, b) => a.saved.met - b.saved.met)) {
      turn.dirty = !turn.saved.finished
      this.turns.set(turn.promptId, turn)
    }
  }

  /** `session.update`. */
  update(update: SessionUpdate): void {
    const turn = this.turnOf(update)
    if (turn === undefined) return
    if (!update.committed) {
      if (turn.saved.ending !== null) return
      turn.typing.typed(textOf(update.content, 'text'))
      this.changed(turn)
      return
    }
    this.lastUuid = update.uuid
    if (!isPast(turn, update) && turn.add(update)) this.changed(turn)
    else this.wake()
    if (turn.told !== undefined && textOf(update.content, 'stopReason') === 'end_turn') this.settled(turn)
  }

  /** `turn.completed`: a turn with no name is the one that runs. */
  completed({ promptId, ended }: CompletedTurn): void {
    const turn = promptId === null ? this.running().at(-1) : this.turns.get(promptId)
    // A turn may end before the first line of it is read.
    if (turn === undefined) this.early = { promptId, ending: endingOf(ended) }
    // Once the takeover ended, nothing that comes changes what the turn shows.
    else if (turn.saved.ending === null && turn.told !== 'released') this.told(turn, endingOf(ended))
  }

  private told(turn: LiveTurn, ending: Ending): void {
    turn.told = ending
    if (ending === 'answer' && this.read(turn).answered) this.settled(turn)
    else
      this.later(turn, () => {
        this.settled(turn)
      })
  }

  /** `session.state`: a turn it no longer names, whose end was never told, ended. */
  state(state: SessionState): void {
    const named = this.turns.get(state.promptId ?? '')
    if (named !== undefined && mayGoOn(named) && (state.state === 'busy' || state.state === 'waiting'))
      this.reopen(named)
    for (const turn of this.running()) {
      if (state.promptId === turn.promptId) this.changed(turn)
      else this.suspect(turn)
    }
  }

  /** The session is taken over: a plan may have been made meanwhile. */
  takenOver(): void {
    this.isPlanKnown = false
  }

  /** The session's process went, or its takeover: what runs is shown no further. */
  ended(ending: Ending): void {
    for (const turn of this.running()) {
      turn.told ??= ending
      this.settled(turn)
    }
    // One whose end was being drawn may have been held back meanwhile.
    this.wake()
  }

  /** The topic is there, or Feishu is back: what waits is drawn now. */
  kick(): void {
    this.kicked = true
    this.timer?.()
    this.timer = undefined
    this.wake(0)
  }

  /**
   * As the plugin starts: what the transcript holds after the sync progress, which the adapter may have handed over
   * before this plugin heard it, is taken in, each turn begun meanwhile marked as sent late.
   */
  async resume(): Promise<void> {
    const cursor = this.parts.sync.get(this.sessionId)
    const history = cursor === undefined ? undefined : await this.parts.sessions.history(this.sessionId, null)
    if (cursor === undefined || history === undefined) {
      this.wake()
      return
    }
    const { updates } = history
    this.recall(updates)
    for (const update of after(updates, cursor)) this.update(update)
    for (const turn of this.running()) this.missed(turn)
    for (const turn of this.running()) this.judge(turn)
    this.wake()
  }

  /** Takes the plan, and what each turn found of it, from the whole transcript. */
  private recall(updates: readonly SessionUpdate[]): void {
    this.tasks = new Map()
    for (const [promptId, own] of Map.groupBy(updates, (update) => update.promptId)) {
      this.before.set(promptId, this.tasks)
      this.tasks = tasksAfter(turnOf(own, '', this.tasks), this.tasks)
    }
    this.isPlanKnown = true
  }

  /** The generation is disposed, or the session forgotten. */
  stop(): void {
    this.timer?.()
    for (const turn of this.turns.values()) {
      turn.cancel?.()
      turn.waiting?.()
    }
  }

  /** The session is forgotten: its records go. */
  forget(): void {
    this.stop()
    for (const promptId of this.turns.keys()) this.parts.store.delete(savedKey(this.sessionId, promptId))
    this.turns.clear()
  }

  /** The turn `update` belongs to, begun when it is new; undefined for what begins none. */
  private turnOf(update: SessionUpdate): LiveTurn | undefined {
    const { promptId, kind } = update
    const known = this.turns.get(promptId)
    if (known !== undefined) {
      if (
        known.saved.ending === 'released' ||
        (mayGoOn(known) && isMore(update) && !known.updates.has(keyOf(update)))
      ) {
        this.reopen(known)
        // Its end may have been told already, while nothing of it was heard.
        this.suspect(known)
      }
      return known
    }
    if (promptId === '' || (kind !== 'message_chunk' && kind !== 'tool_call')) return undefined
    return this.begun(promptId, !opens(update))
  }

  private begun(promptId: string, unread: boolean): LiveTurn {
    for (const turn of this.running()) this.suspect(turn)
    const saved: SavedTurn = { met: this.parts.clock.now(), posts: [], late: false, ending: null, finished: false }
    const turn = new LiveTurn(promptId, saved, unread)
    this.turns.set(promptId, turn)
    if (this.early?.promptId === promptId) this.told(turn, this.early.ending)
    return turn
  }

  /**
   * A turn shown as ended goes on: after its answer on a new card, or else on the card it stopped on; and it is read
   * back, for what it wrote meanwhile was not handed over.
   */
  private reopen(turn: LiveTurn): void {
    const last = turn.saved.posts.at(-1)
    if (last?.kind === 'text') last.kept = true
    else if (last !== undefined) last.to = null
    turn.unread = true
    turn.saved.ending = null
    turn.saved.finished = false
    turn.told = undefined
    turn.due = false
  }

  /** The turns whose end is not shown yet, in order. */
  private running(): LiveTurn[] {
    return [...this.turns.values()].filter((turn) => turn.saved.ending === null)
  }

  private read(turn: LiveTurn): Turn {
    const whole = turn.turn(this.before.get(turn.promptId) ?? this.tasks)
    if (this.granularity() !== 'text_only') return whole
    // What was typed on the computer is not for a group to read.
    const input = this.inGroup() ? undefined : whole.input
    // Each keeps its place, by which a card names what it shows.
    return {
      ...whole,
      input,
      blocks: whole.blocks.map((block) => (block.kind === 'text' ? block : { kind: 'text', text: '' })),
    }
  }

  private changed(turn: LiveTurn): void {
    turn.dirty = true
    this.wake()
  }

  private later(turn: LiveTurn, then: () => void): void {
    turn.cancel?.()
    turn.cancel = this.parts.clock.setTimeout(then, SETTLE_MS)
  }

  /** What ended the turn may be shown. */
  private settled(turn: LiveTurn): void {
    turn.cancel?.()
    turn.due = true
    this.changed(turn)
  }

  /** The turn may have ended with nobody saying so: it did, unless the session says a moment later that it runs. */
  private suspect(turn: LiveTurn): void {
    if (turn.told !== undefined) return
    this.later(turn, () => {
      const session = this.parts.sessions.get(this.sessionId)
      if (session !== undefined && maybeRuns(session, turn.promptId)) return
      turn.told = 'ended'
      this.settled(turn)
    })
  }

  /** Marks a turn that began well before this object heard the session, and is on no card, as sent late. */
  private missed(turn: LiveTurn): void {
    const [first] = turn.updates.values()
    const at = first === undefined ? undefined : timeOf(first)
    if (turn.saved.posts.length === 0 && at !== undefined && at < this.startedAt - LATE_MS) turn.saved.late = true
  }

  /** What became, while the bridge was away, of a turn it was showing or finds now. */
  private judge(turn: LiveTurn): void {
    const session = this.parts.sessions.get(this.sessionId)
    if (session?.promptId === turn.promptId || turn.told !== undefined) return
    const newer = [...this.turns.values()].at(-1) !== turn
    if (newer) turn.told = 'ended'
    else if (session?.liveness === 'detached') turn.told = 'left'
    // Not known: the session says once its process registers again, or is found gone.
    else return
    turn.due = true
  }

  /** Has the loop run `ms` from now, unless it is to run already. */
  private wake(ms = this.parts.display.stream_interval): void {
    if (this.drawing) this.again = true
    else this.timer ??= this.parts.clock.setTimeout(() => void this.run(), ms)
  }

  private async run(): Promise<void> {
    this.timer = undefined
    this.drawing = true
    this.again = false
    this.kicked = false
    const drawn = await this.draw()
    this.drawing = false
    if (this.parts.signal.aborted) return
    this.rewake(drawn)
  }

  /** Runs the loop again: soon for what changed while it drew, later for what failed, unless Feishu came back since. */
  private rewake(drawn: boolean): void {
    if (!drawn && !this.kicked) this.wake(RETRY_MS)
    else if (!drawn || this.again) this.wake()
  }

  /** Draws every turn that changed, in order, and moves the sync progress on; false when it has to be tried again. */
  private async draw(): Promise<boolean> {
    const reached = this.lastUuid
    try {
      for (const turn of this.turns.values()) {
        // No topic yet: `binding.changed` draws it.
        if (turn.dirty && !(await this.drawn(turn))) return true
      }
      if (reached !== undefined) this.advance(reached)
      return true
    } catch (error) {
      if (!this.parts.signal.aborted) this.parts.log.write('warn', 'render.failed', { session: this.sessionId, error })
      return false
    }
  }

  /** Draws the turn, which stays changed when that fails; false while it has no topic to be sent to. */
  private async drawn(turn: LiveTurn): Promise<boolean> {
    turn.dirty = false
    try {
      if (this.isCutOff(turn)) await this.abandon(turn)
      else {
        await this.settle(turn)
        if (turn.updates.size > 0) await this.drawTurn(turn)
      }
      return true
    } catch (error) {
      turn.dirty = true
      if (error instanceof NoTopic) return false
      throw error
    }
  }

  /** Whether Feishu must not be told of the session any more: its directory was taken out of `security.dirs`. */
  private isHidden(): boolean {
    const { sessions } = this.parts
    const session = sessions.get(this.sessionId)
    return session !== undefined && !sessions.admits(session.cwd)
  }

  /**
   * Whether nothing more of the turn may be shown: the session is hidden; or it is taken over no more and the turn
   * would have to be read back, which would bring what was written since.
   */
  private isCutOff(turn: LiveTurn): boolean {
    return this.isHidden() || (turn.unread && this.parts.takeover.get(this.sessionId)?.enabled !== true)
  }

  /** Ends the turn as its messages show it now: what they do not show is let go of, and nothing is read back for it. */
  private async abandon(turn: LiveTurn): Promise<void> {
    turn.cancel?.()
    turn.updates = new Map()
    turn.typing = new Typing()
    turn.unread = true
    turn.saved.ending ??= 'released'
    await this.freeze(turn)
    turn.saved.finished = true
    this.save(turn)
  }

  /** Closes every message of the turn that is open, with what it shows now. */
  private async freeze(turn: LiveTurn): Promise<void> {
    for (const [index, post] of turn.saved.posts.entries()) {
      // Of a card an earlier run left only that the last one was open is known.
      const left = [runningCard(), index < turn.saved.posts.length - 1] as const
      const [card, frozen] = turn.held[index] ?? left
      const sheet = this.sheetOf(turn, index, post)
      if (frozen || sheet === undefined) continue
      const cut = cutOffCard(card)
      await this.unlessRefused(sheet.show(cut, true))
      turn.shown[index] = JSON.stringify([cut, true])
      turn.held[index] = [cut, true]
    }
  }

  private advance(uuid: string): void {
    const open = this.running().at(-1)?.saved.posts.at(-1)?.messageId ?? null
    const known = this.parts.sync.get(this.sessionId)
    if (known?.lastUuid !== uuid || known.openCardId !== open) this.parts.sync.advance(this.sessionId, uuid, open)
  }

  /** Reads the turn back when it is not known whole, and once more as it ends, before its cards say so. */
  private async settle(turn: LiveTurn): Promise<void> {
    if (turn.unread) await this.readBack(turn)
    if (turn.told === undefined || !turn.due || turn.saved.ending !== null) return
    // The last entries may be in the file and not yet handed over; those after a takeover are not to be shown.
    if (turn.told !== 'released') await this.readBack(turn)
    this.end(turn, turn.told)
  }

  private end(turn: LiveTurn, told: Ending): void {
    const { answered } = this.read(turn)
    const away = told === 'ended' || told === 'left'
    turn.saved.ending = away && answered ? 'answer' : told
    // What was typed stays until the transcript has the answer.
    if (answered && turn.saved.ending === 'answer') turn.typing = new Typing()
  }

  private async drawTurn(turn: LiveTurn): Promise<void> {
    if (!this.isPlanKnown) {
      const history = await this.parts.sessions.history(this.sessionId, null)
      if (history !== undefined) this.recall(history.updates)
    }
    if (!this.before.has(turn.promptId)) this.before.set(turn.promptId, this.tasks)
    const read = this.read(turn)
    this.tasks = tasksAfter(read, this.tasks)
    await this.drawPosts(turn, read)
    if (turn.saved.ending !== null && !turn.saved.finished) await this.finish(turn, turn.saved.ending)
  }

  private async readBack(turn: LiveTurn): Promise<void> {
    const history = await this.parts.sessions.history(this.sessionId, turn.promptId)
    if (history !== undefined) turn.read(history.updates)
    // Read or not, it was asked: what comes is drawn from what there is.
    turn.unread = false
    if (turn.saved.ending === null && turn.told === undefined && !turn.touched && this.answeredAway(turn)) {
      turn.told = 'answer'
      turn.due = true
      turn.saved.ending = 'answer'
    }
  }

  /** Whether a turn read back had its answer already, and the session does not say it runs. */
  private answeredAway(turn: LiveTurn): boolean {
    const session = this.parts.sessions.get(this.sessionId)
    return this.read(turn).answered && session?.promptId !== turn.promptId
  }

  /** Brings each message of the turn up to it, sending those that are not sent yet. */
  private async drawPosts(turn: LiveTurn, read: Turn): Promise<void> {
    const { posts } = turn.saved
    extend(posts, this.planOf(turn, read))
    for (const [index, post] of posts.entries()) {
      if (post.kind === 'text') await this.drawText(turn, read, index, post)
      else await this.drawProcess(turn, read, index, post)
    }
    this.save(turn)
  }

  private planOf(turn: LiveTurn, read: Turn): Plan {
    const { saved } = turn
    const ended = saved.ending !== null
    const due = this.parts.clock.now() >= saved.met + THINK_MS
    if (!ended && !due && !read.blocks.some(isSeen)) this.awaitDue(turn)
    return { turn: read, ended, answered: saved.ending === 'answer', due }
  }

  /** Draws the turn again once its card is due, though it writes nothing until then. */
  private awaitDue(turn: LiveTurn): void {
    const then = (): void => {
      turn.waiting = undefined
      this.changed(turn)
    }
    turn.waiting ??= this.parts.clock.setTimeout(then, turn.saved.met + THINK_MS - this.parts.clock.now())
  }

  private async drawText(turn: LiveTurn, read: Turn, index: number, post: TextPost): Promise<void> {
    const { posts, ending, late } = turn.saved
    const next = posts[index + 1]
    const view: View = {
      turn: read,
      ending: ending ?? undefined,
      opens: index === 0,
      closes: next === undefined,
      late: late ? spanOf(read) : undefined,
      back: ending === 'answer' && !late && !this.inGroup() ? this.parts.queue()?.back(this.sessionId) : undefined,
      bare: false,
    }
    const end = endOf(read, post, next)
    await this.show(turn, index, {
      card: pageOf(view, post, end),
      plainly: () => pageOf({ ...view, bare: true }, post, end),
      least: () => leastCard(view),
      frozen: ending !== null || next !== undefined,
    })
  }

  private async drawProcess(turn: LiveTurn, read: Turn, index: number, post: ProcessPost): Promise<void> {
    const { posts, ending, late } = turn.saved
    const next = posts[index + 1]
    const view: ProcessView = {
      turn: read,
      from: post.block,
      to: post.to ?? read.blocks.length,
      ending: ending ?? undefined,
      opens: index === 0,
      followedBy: followerOf(posts.slice(index + 1)),
      late: late ? spanOf(read) : undefined,
      granularity: this.granularity(),
      stops: turn.typing.text === '' ? { sessionId: this.sessionId, promptId: turn.promptId } : undefined,
      bare: false,
    }
    await this.show(turn, index, {
      card: processCard(view),
      plainly: () => processCard({ ...view, bare: true }),
      least: () => leastCard({ ...view, closes: next === undefined }),
      frozen: ending !== null || next !== undefined,
    })
  }

  /** Has card `index` of the turn show `card`; one Feishu refuses goes without its Markdown, or with its last line alone. */
  private async show(turn: LiveTurn, index: number, frame: Frame): Promise<void> {
    const json = JSON.stringify([frame.card, frame.frozen])
    if (turn.shown[index] === json) return
    if (!(await this.takes(turn, index, frame)) && turn.sheets[index]?.restored === true) {
      this.replace(turn, index)
      await this.takes(turn, index, frame)
    }
    turn.shown[index] = json
  }

  /** Puts the card there in the first of its forms Feishu takes; false when it takes none. */
  private async takes(turn: LiveTurn, index: number, frame: Frame): Promise<boolean> {
    const forms = [() => frame.card, frame.plainly, frame.least]
    for (const [tries, form] of forms.entries()) {
      if (this.isHidden()) throw new NoTopic(this.sessionId)
      if (await this.taken(turn, index, { card: form(), frozen: frame.frozen, tries })) return true
    }
    return false
  }

  /** Puts a form of card `index` there; false when Feishu refuses it. */
  private async taken(turn: LiveTurn, index: number, form: Form): Promise<boolean> {
    try {
      await this.put(turn, index, form.card, form.frozen)
      turn.held[index] = [form.card, form.frozen]
      return true
    } catch (error) {
      if (!refused(error)) throw error
      const [level, event] = form.tries === 0 ? ['warn', 'refused'] : ['error', 'refused-plain']
      const detail = { index, tries: form.tries }
      this.parts.log.write(level as 'warn' | 'error', `render.${event}`, { session: this.sessionId, error, detail })
      return false
    }
  }

  /** Puts `card` on card `index`, sending the card when it is not there yet. */
  private async put(turn: LiveTurn, index: number, card: Card, frozen: boolean): Promise<void> {
    const post = turn.saved.posts[index]
    if (post === undefined) return
    const sheet = this.sheetOf(turn, index, post)
    if (sheet === undefined) {
      const sent = await this.send(card, frozen)
      turn.sheets[index] = sent
      turn.touched = true
      post.messageId = sent.messageId
      if (post.kind === 'text') post.sentAt = this.parts.clock.now()
      this.save(turn)
      return
    }
    try {
      await sheet.show(card, frozen)
    } catch (error) {
      // The stream's plugin is gone: the card is put in place whole from now on.
      if (failureOf(error) === 'stopped') turn.sheets[index] = patchedSheet(this.parts.feishu, sheet.messageId, true)
      throw error
    }
  }

  /** The card an earlier run left cannot be changed: it stays as it is, and a new one shows the whole (V17). */
  private replace(turn: LiveTurn, index: number): void {
    this.parts.log.write('warn', 'render.replaced', { session: this.sessionId, detail: { index } })
    const post = turn.saved.posts[index]
    if (post !== undefined) post.messageId = null
    turn.sheets[index] = undefined
    turn.saved.late = true
    // The turn is drawn again, with that it is shown late.
    turn.dirty = true
    this.again = true
  }

  private sheetOf(turn: LiveTurn, index: number, { messageId }: Post): Sheet | undefined {
    if (messageId === null) return undefined
    return (turn.sheets[index] ??= patchedSheet(this.parts.feishu, messageId, true))
  }

  /** A new card in the topic: streaming, unless nothing more is to come on it. */
  private async send(card: Card, frozen: boolean): Promise<Sheet> {
    const { feishu } = this.parts
    const { rootMessageId, chatId } = this.topic()
    if (!frozen) return streamedSheet(await feishu.stream({ reply: rootMessageId, chatId, inThread: true }, card))
    const { messageId } = await feishu.reply(rootMessageId, chatId, { card }, { inThread: true })
    return patchedSheet(feishu, messageId, false)
  }

  /** How much of a turn is shown: in a group, where others read it, never what Claude does on the computer. */
  private granularity(): RenderParts['display']['granularity'] {
    return this.inGroup() ? 'text_only' : this.parts.display.granularity
  }

  /**
   * Whether the topic is in a group. The way to the person's queue is left out there, and the queue is told of no ring,
   * since a group may be muted.
   */
  private inGroup(): boolean {
    const binding = this.parts.bindings.get(this.sessionId)
    return binding !== undefined && this.parts.feishu.isGroup(binding.chatId)
  }

  private topic(): { readonly rootMessageId: string; readonly chatId: string } {
    const binding = this.parts.bindings.get(this.sessionId)
    if (binding === undefined || this.isHidden()) throw new NoTopic(this.sessionId)
    return binding
  }

  /**
   * The last a turn brings: a message that it failed, for the phone to ring; the queue is told when the phone rang for
   * its end; and the turns before it are let go.
   */
  private async finish(turn: LiveTurn, ending: Ending): Promise<void> {
    const rangAt =
      ending === 'answer'
        ? answeredAt(turn.saved.posts)
        : await this.failed(turn, noticeOf(this.read(turn), ending, this.inGroup()))
    if (rangAt !== undefined && !this.inGroup()) this.parts.queue()?.rang(this.sessionId, rangAt)
    turn.saved.finished = true
    this.save(turn)
    for (const [promptId, other] of this.turns) {
      if (!other.saved.finished || [...this.turns.values()].at(-1) === other) continue
      this.turns.delete(promptId)
      this.before.delete(promptId)
      this.parts.store.delete(savedKey(this.sessionId, promptId))
    }
  }

  /** Says with `text` that the turn failed; when the phone rang for it, undefined when it did not. */
  private async failed(turn: LiveTurn, text: string | undefined): Promise<number | undefined> {
    const latest = [...this.turns.values()].at(-1) === turn
    if (!this.parts.reminder.reply_notice || !latest || turn.saved.late || text === undefined) return undefined
    const { rootMessageId, chatId } = this.topic()
    const uuid = `done-${turn.promptId}`.slice(0, 50)
    const reply = this.parts.feishu.reply(rootMessageId, chatId, { text }, { inThread: true, uuid })
    return (await this.unlessRefused(reply)) && this.parts.clock.now()
  }

  private async unlessRefused<T>(call: Promise<T>): Promise<T | undefined> {
    try {
      return await call
    } catch (error) {
      if (!refused(error)) throw error
      this.parts.log.write('warn', 'render.refused', { session: this.sessionId, error })
      return undefined
    }
  }

  private save(turn: LiveTurn): void {
    // Written as JSON at once, so that what changes later does not reach it.
    this.parts.store.set(savedKey(this.sessionId, turn.promptId), turn.saved as unknown as Json)
  }
}

/** Something was to be sent for a session with no topic, or one Feishu must not be told of. */
class NoTopic extends Error {
  override readonly name = 'NoTopic'
}

/** A card to show: what it shows, the same without Markdown, and whether nothing more is to come on it soon. */
interface Frame {
  readonly card: Card
  readonly plainly: () => Card
  /** What is shown when Feishu refuses that as well. */
  readonly least: () => Card
  readonly frozen: boolean
}

/** What the posts after one of the process are: more of it, or the answer. */
function followerOf(later: readonly Post[]): ProcessView['followedBy'] {
  if (later.length === 0) return 'nothing'
  return later.some(({ kind }) => kind === 'process') ? 'process' : 'answer'
}

/** One form of a card, and how many before it Feishu refused. */
interface Form {
  readonly card: Card
  readonly frozen: boolean
  readonly tries: number
}

/** Whether the turn was taken for ended with nothing said to the contrary: a hook may have it go on after its answer. */
function mayGoOn({ saved: { ending } }: LiveTurn): boolean {
  return ending === 'answer' || ending === 'ended' || ending === 'left'
}

/** Whether Claude wrote or did something more, or was told of something on the way. */
function isMore(update: SessionUpdate): boolean {
  return update.committed && (update.kind === 'tool_call' || update.kind === 'event' || isAnswer(update))
}

/**
 * Whether `update` changes nothing of a turn an earlier run showed to its end: that its time came late, or the
 * conversation was compacted after it, is not worth touching its cards, which Feishu may refuse to change by now: they
 * would be sent again.
 */
function isPast({ saved, unread }: LiveTurn, update: SessionUpdate): boolean {
  return saved.finished && unread && !isMore(update)
}

/** What of a transcript comes after the progress. */
function after(updates: readonly SessionUpdate[], cursor: SyncCursor): readonly SessionUpdate[] {
  const reached = updates.findLastIndex((update) => update.uuid === cursor.lastUuid)
  if (reached !== -1) return updates.slice(reached + 1)
  // The progress a takeover began with names the transcript's last entry, which may show nothing.
  return updates.filter((update) => (timeOf(update) ?? 0) > cursor.syncedAt)
}

/** Whether the session says that the turn runs. */
function runs({ state, promptId }: Session, turn: string): boolean {
  return promptId === turn && state !== 'idle' && state !== null
}

/** Whether the turn may be the one the session runs: it says so, or runs one it does not name. */
function maybeRuns(session: Session, turn: string): boolean {
  return runs(session, turn) || (session.promptId === null && (session.state === 'busy' || session.state === 'waiting'))
}

function endingOf({ interrupted, reason }: CompletedTurn['ended']): Ending {
  if (interrupted) return 'aborted'
  return reason === 'error' || reason === 'refusal' ? reason : 'answer'
}

/** What is said once more in a message of its own: an answer is one already. */
function noticeOf(turn: Turn, ending: Ending, inGroup: boolean): string | undefined {
  if (ending === 'refusal') return 'Claude 拒绝了这次请求，等你输入'
  if (ending !== 'error') return undefined
  const last = turn.blocks.at(-1)
  const why = last?.kind === 'text' ? brief(last.text, 150) : ''
  // Claude Code tried again before it gave up (docs, "Automatic retries"): nothing goes on until the person says so.
  const how = inGroup ? '在这个话题里 @我 说“继续”' : '回一句“继续”'
  return `出错停下了${why === '' ? '' : `：${why}`}\n它不会自己恢复。${how}，它就接着做；额度或登录的问题要先处理好。`
}

/** When the phone rang for the answer, which the last card holds; undefined for one written on a card that was there. */
function answeredAt(posts: readonly Post[]): number | undefined {
  const last = posts.at(-1)
  return last?.kind === 'text' ? last.sentAt : undefined
}

/** When what a card shows late was written. */
function spanOf({ startedAt, lastAt }: Turn): string {
  if (startedAt === null || lastAt === null) return '桥接程序没在运行时的内容'
  const [from, to] = [startedAt, lastAt].map((at) => timeOfDay(at).slice(0, 5))
  return from === to ? `${String(from)} 的内容` : `${String(from)}–${String(to)} 的内容`
}

function timeOf({ content }: SessionUpdate): number | undefined {
  return isObject(content) ? (numberOf(content, 'at') ?? numberOf(content, 'sentAtMs')) : undefined
}
