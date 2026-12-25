// The `inbound` service, the entry (spec §4.3, §4.4 "入口" steps 0 to 3 and the routing of a message): every message,
// every card click and every menu click passes here, and only here. A message is registered in one transaction, then
// routed (src/core/routing.ts): interception runs between transactions, since its hooks are asynchronous, and the facts
// are read again in the transaction that writes the outcome. A message whose text is the pairing code in effect pairs
// its sender instead (step 0, spec §16.3 "配对"; the code is src/core/pairing.ts's), whoever sent it: it is registered as
// `handled` and the code used up, then the allowlist written. A form's first message, which opens its session (spec
// §4.4 "开会话路径"), comes in through `claimSpawn` and is routed the same way (src/core/spawn.ts follows it). `/feishu`
// typed in a terminal comes in through `terminalCommand`, from the agent adapter. The notices of the states the person
// is told about are recorded and replayed here (src/core/notices.ts). A card click or a menu click past the entry, and
// `/feishu`, go to their keyed dispatch hook through the core's keyed dispatch (src/core/calls.ts), whose outcome,
// handled, unhandled or failed, goes back to the caller.

import { cardAction, commandTerminal, menuClick } from '../host/contract.ts'
import { dispatchKeyed } from './calls.ts'
import type { ConfigService } from './config-service.ts'
import {
  inboundRow,
  inboundRows,
  moveTo,
  newAttempt,
  purgeSettled,
  raiseState,
  settledAt,
  type Value,
} from './inbound-rows.ts'
import type {
  CardAction,
  CardAnswer,
  Claimed,
  Clicked,
  Dispatched,
  Inbound,
  InboundState,
  Kind,
  MenuClick,
  MenuClicked,
  Message,
  NoticeOf,
  Path,
  SpawnClaimed,
  SpawnForm,
  TerminalCommand,
} from './model.ts'
import { replayNotices, setNotice } from './notices.ts'
import type { Issued, Pairing } from './pairing.ts'
import type { Parts } from './parts.ts'
import { commandWord, isSlash, route } from './routing.ts'
import { pendingSpawn } from './spawn.ts'
import { messageOf } from './store.ts'

/** How long the same button of the same card is not handled again (spec §4.4 "去重"). */
export const CLICK_REPEAT_MS = 10_000

/** The `inbound` service as plugins call it. */
export interface InboundService {
  /**
   * The one entry of a message from Feishu: the pairing code, the allowlist, the idempotency key, the path, then
   * routing. A message seen for the first time is registered with its text and attachments as they came. Resolves to
   * whether it was seen for the first time and where it stands; or, for a message whose text is the pairing code in
   * effect, whoever sent it and whenever, whether it paired: registered as `handled` either way, its sender is then the
   * whole allowlist, or why config.update could not write that (spec §16.3 "配对").
   */
  claim(message: Message): Promise<Claimed>
  /**
   * The entry of a form's first message, which opens a session (spec §4.4 "开会话路径"), once its click passed the
   * entry: registered under `spawn:<cardId>`, or the selector's message taking its path when the form came from one,
   * then routed, which opens the session. A form submitted again changes nothing ("已经提交过") unless its message
   * failed, which takes a new attempt and opens a session again.
   */
  claimSpawn(form: SpawnForm): Promise<SpawnClaimed>
  /**
   * The entry of a card click: the allowlist, repeated clicks, then `card.action` by the action's name, whose outcome
   * comes back: handled with the `CardAnswer` the handler returned, as it came; unhandled; or failed with the handler's
   * error.
   */
  click(action: CardAction): Promise<Clicked>
  /**
   * The entry of a menu click: the allowlist, then whether it was clicked offline, told as a message sent offline is
   * (`pathOf`), which is ignored (spec §13.4), then `menu.click` by the item's event key, whose outcome comes back as a
   * card click's does. Repeated events are the Feishu plugin's to drop (spec §4.4 "去重").
   */
  menu(click: MenuClick): Promise<MenuClicked>
  /**
   * `/feishu` typed in a terminal, as the agent adapter hands it in: `command.terminal` by its subcommand, the first
   * word of its arguments. Resolves to what came of it: handled with the line the handler gives, unhandled, or failed
   * with the handler's error; the agent adapter turns each into the one line the terminal shows (protocol rule 13).
   */
  terminalCommand(command: TerminalCommand): Promise<Dispatched<string>>
  /**
   * Records `cardId` as the notice of the state `of` names, the `inbound.state` event the notice was posted for, so that
   * `replayNotices` leaves the message out until its state changes; returns whether it did. When the message has moved
   * on from that state or attempt since, nothing is recorded and it returns false: the notice is of a state left, and
   * the new state's event comes after. Throws `Refused` when there is no such message.
   */
  setNotice(of: NoticeOf, cardId: string): boolean
  /**
   * Broadcasts `inbound.state` again, marked as a replay, for every message in a state the person is told about
   * (`awaiting_pick`, `rejected`, `dropped`, `failed`, `unknown`, `discarded`) whose notice is not recorded, in queue
   * order; returns how many. The core calls it at the start; the plugins that post notices, as
   * they start, and `inbound` as Feishu connects.
   */
  replayNotices(): number
  get(key: string): Inbound | undefined
  /** The session's messages in `state`, in its queue order. */
  list(sessionId: string, state: InboundState): readonly Inbound[]
}

/**
 * What the entry's step 0 works with besides the core's parts (spec §4.4 "入口"): the pairing code, and the config
 * service it writes the allowlist through.
 */
export interface PairingParts {
  readonly pairing: Pairing
  readonly config: Pick<ConfigService, 'update'>
}

export class InboundEntry implements InboundService {
  private readonly parts: Parts
  private readonly pairing: Pairing
  private readonly config: Pick<ConfigService, 'update'>
  /** When each button (card, action, value and the form it submits) was last handled, for CLICK_REPEAT_MS. */
  private readonly clicks: Map<string, number>
  constructor(parts: Parts, { pairing, config }: PairingParts) {
    this.parts = parts
    this.pairing = pairing
    this.config = config
    this.clicks = new Map()
  }

  async claim(message: Message): Promise<Claimed> {
    const code = this.pairing.match(message.text)
    if (code !== undefined) return this.pair(message, code)
    if (!this.allowed(message.sender)) return this.refuse(message)
    const pathed = pathOf(message, this.parts.clock.now())
    const as = { kind: kindOf(message), path: pathed.path, state: 'received' } as const
    const seen = this.parts.commits.run(() => this.register(message, as))
    if (seen !== undefined) return { outcome: 'seen', state: seen.state }
    const state = await route(this.parts, message.messageId)
    this.claimed(message.messageId, { threadId: message.threadId, state, ...offline(pathed) }, message.text)
    return { outcome: 'first', state }
  }

  async claimSpawn(form: SpawnForm): Promise<SpawnClaimed> {
    const key = form.messageId ?? `spawn:${form.cardId}`
    const refused = this.parts.commits.run(() => this.registerSpawn(key, form))
    if (refused !== undefined) return refused
    const state = await route(this.parts, key)
    this.claimed(key, { path: form.path, state }, form.text)
    return { outcome: 'started', state }
  }

  async click(action: CardAction): Promise<Clicked> {
    return this.allowedThen(action.operator, 'inbound.click-refused', { cardId: action.cardId }, async () => {
      if (this.repeated(action)) return { outcome: 'duplicate' } as const
      const call = async (): Promise<CardAnswer | undefined> => this.parts.hooks.call(cardAction, action.action, action)
      return dispatchKeyed(this.parts.log, cardAction.id, action.action, call)
    })
  }

  async menu(click: MenuClick): Promise<MenuClicked> {
    const { eventKey } = click
    const call = async (): Promise<unknown> => this.parts.hooks.call(menuClick, eventKey, click)
    return this.allowedThen(click.operator, 'inbound.menu-refused', { eventKey }, async () => {
      const pathed = pathOf(click, this.parts.clock.now())
      if (pathed.path === 'live') return dispatchKeyed(this.parts.log, menuClick.id, eventKey, call)
      const { createTime, connectedAt } = click
      this.parts.log.write('info', 'inbound.menu-offline', { detail: { eventKey, createTime, connectedAt, ...pathed } })
      return { outcome: 'offline' } as const
    })
  }

  async terminalCommand(command: TerminalCommand): Promise<Dispatched<string>> {
    const subcommand = commandWord(command.args)
    const call = async (): Promise<string | undefined> => this.parts.hooks.call(commandTerminal, subcommand, command)
    return dispatchKeyed(this.parts.log, commandTerminal.id, subcommand, call)
  }

  setNotice(of: NoticeOf, cardId: string): boolean {
    return this.parts.commits.run(() => setNotice(this.parts, of, cardId))
  }

  replayNotices(): number {
    return this.parts.commits.run(() => replayNotices(this.parts))
  }

  get(key: string): Inbound | undefined {
    return inboundRow(this.parts, key)
  }

  list(sessionId: string, state: InboundState): readonly Inbound[] {
    return inboundRows(this.parts, sessionId, [state])
  }

  /**
   * Logs a message taken in and routed, under `key`, with `detail`; its text goes in as content, which the log writes
   * only while `log.include_content` is true (spec §17 item 3).
   */
  private claimed(key: string, detail: Readonly<Record<string, unknown>>, text: string): void {
    this.parts.log.write('info', 'inbound.claimed', { detail: { key, ...detail }, content: { text } })
  }

  private allowed(openId: string): boolean {
    return this.parts.config().security.allowlist.includes(openId)
  }

  /**
   * Step 0 (spec §4.4, §16.3 "配对"): `message` brought `code`, the pairing code in effect. In one transaction it is
   * registered as `handled`: a `prompt` (six digits never start with `/`) on the `live` path, whatever its path would
   * be, since `catchup` in this table means "taken as offline, not run" (spec §4.4 step 3). Then, in the same
   * synchronous step, with no `await` anywhere, the code is used up and the allowlist written as its sender alone
   * through config.update, outside any transaction (a file write cannot be rolled back). So Feishu sending it again
   * finds it seen, or refused while the configuration in effect does not have its sender (until the reload the write
   * queued, or for good when the write failed and the sender was not on the allowlist before): never a message to
   * route. A transaction that fails changes nothing, and the code is still in effect. A message whose key is registered already
   * pairs nothing: it is seen, as at step 2, and the code stays in effect.
   */
  private pair(message: Message, code: Issued): Claimed {
    const as = { kind: 'prompt', path: 'live', state: 'handled' } as const
    const seen = this.parts.commits.run(() => this.register(message, as))
    if (seen !== undefined) return { outcome: 'seen', state: seen.state }
    const { messageId: key, sender } = message
    const written = updated(this.config, sender)
    if (written.ok) {
      this.pairing.end(code, { state: 'paired', openId: sender })
      this.parts.log.write('info', 'pair.paired', { detail: { key, sender } })
      return { outcome: 'paired' }
    }
    const { reason, error } = written
    this.pairing.end(code, { state: 'failed', reason })
    this.parts.log.write('error', 'pair.failed', { error, detail: { key, sender, reason } })
    return { outcome: 'pair-failed', reason }
  }

  /**
   * Step 1 (spec §4.4): the sender is not on the allowlist, so the message is only logged, and not registered. While a
   * pairing code is in effect, a text of six digits that is not the code is a try at it (spec §16.3 "“试”的算法"); the
   * fifth voids it, which is logged.
   */
  private refuse(message: Message): Claimed {
    const { messageId, sender } = message
    if (this.pairing.tried(messageId, message.text)) {
      this.parts.log.write('warn', 'pair.exhausted', { detail: { messageId, sender } })
    }
    this.parts.log.write('info', 'inbound.refused', { detail: { messageId, sender } })
    return { outcome: 'refused' }
  }

  /**
   * A click by `operator`: what `then` comes to when `operator` is on the allowlist; otherwise `unauthorized`, logged as
   * `event`, with `detail` and the operator, and `then` is not run.
   */
  private async allowedThen<T>(
    operator: string,
    event: string,
    detail: Record<string, string>,
    then: () => Promise<T>,
  ): Promise<T | { readonly outcome: 'unauthorized' }> {
    if (this.allowed(operator)) return then()
    this.parts.log.write('info', event, { detail: { ...detail, operator } })
    return { outcome: 'unauthorized' }
  }

  /**
   * Registers the form's message as `received` under `key`, with what to start and nowhere to go yet: a new row; the
   * selector's message, which stops waiting for a pick and keeps its attempt, place and attachments; or a form's
   * message that failed, as a new attempt. Undefined then; otherwise why nothing changed.
   */
  private registerSpawn(key: string, form: SpawnForm): SpawnClaimed | undefined {
    purgeSettled(this.parts)
    const row = inboundRow(this.parts, key)
    const set: Record<string, Value> = {
      kind: isSlash(form.text) ? 'slash' : 'prompt',
      path: form.path,
      text: form.text,
      send_text: null,
      session_id: null,
      origin_card: form.cardId,
      spawn: JSON.stringify(pendingSpawn(form)),
    }
    if (row === undefined) {
      if (form.messageId !== null) return { outcome: 'changed' }
      this.insertSpawn(key, set)
      return undefined
    }
    if (row.spawn !== null) {
      if (row.state !== 'failed') return { outcome: 'submitted', state: row.state }
      moveTo(this.parts, key, 'received', { ...newAttempt(row), ...set })
      return undefined
    }
    if (row.state !== 'awaiting_pick') return { outcome: 'changed' }
    moveTo(this.parts, key, 'received', set)
    return undefined
  }

  /**
   * Inserts a form's message as `received` under `key`, created now, with the columns in `set`. A form carries no
   * attachments, so its row has none: the column's default, an empty list.
   */
  private insertSpawn(key: string, set: Record<string, Value>): void {
    const columns = Object.keys(set)
    const marks = columns.map(() => '?').join(', ')
    this.parts.db
      .prepare(
        `INSERT INTO inbound (key, state, attempt, create_time, ${columns.join(', ')})
         VALUES (?, 'received', 1, ?, ${marks})`,
      )
      .run(key, this.parts.clock.now(), ...Object.values(set))
    const row = inboundRow(this.parts, key)
    if (row === undefined) throw new Error(`inbound row ${key} vanished in its own transaction`)
    raiseState(this.parts, row)
  }

  /**
   * Whether the same button of the same card was handled less than CLICK_REPEAT_MS ago; if not, this click is. A form
   * filled in otherwise and submitted again is another click.
   */
  private repeated(action: CardAction): boolean {
    const now = this.parts.clock.now()
    for (const [button, at] of this.clicks) if (now - at >= CLICK_REPEAT_MS) this.clicks.delete(button)
    // A form submitted again with something else in it is another answer, not a repeated click.
    const button = JSON.stringify([action.cardId, action.action, action.value, action.form])
    if (this.clicks.has(button)) return true
    this.clicks.set(button, now)
    return false
  }

  /**
   * Inserts the message `as` it is registered, with its text and attachments, unless its key exists; the row that was
   * there, or undefined when it is new. The table grows only here and in `claimSpawn`, so the rows settled more than 7
   * days ago are deleted here first (spec §4.2 `inbound`).
   */
  private register(message: Message, as: Registered): Inbound | undefined {
    purgeSettled(this.parts)
    const { messageId, threadId, createTime, text, attachments } = message
    const { kind, path, state } = as
    const settled = settledAt(this.parts, state)
    const inserted = this.parts.db
      .prepare(
        `INSERT INTO inbound (key, kind, thread_id, path, state, attempt, create_time, text, attachments, settled_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING`,
      )
      .run(messageId, kind, threadId, path, state, createTime, text, JSON.stringify(attachments), settled)
    const row = inboundRow(this.parts, messageId)
    if (row === undefined) throw new Error(`inbound row ${messageId} vanished in its own transaction`)
    if (inserted.changes === 0) return row
    raiseState(this.parts, row)
    return undefined
  }
}

/**
 * How a message is registered (`InboundEntry.register`): to be routed, `received` as the entry tells its kind and path;
 * or paired (step 0), `handled` at once.
 */
interface Registered {
  readonly kind: Kind
  readonly path: Path
  readonly state: 'received' | 'handled'
}

/** What writing the allowlist came to: done, or refused, with why and, when config.update threw, what it threw. */
type Written = { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly error?: unknown }

/**
 * Writes `security.allowlist` as `sender` alone through `config` (spec §16.3 "再配对就替换"): what config.update returned,
 * or, when it threw (a file that could not be written), a refusal in the error's words, with the error.
 */
function updated(config: Pick<ConfigService, 'update'>, sender: string): Written {
  try {
    return config.update([{ path: ['security', 'allowlist'], value: [sender] }])
  } catch (error) {
    return { ok: false, reason: messageOf(error), error }
  }
}

/**
 * A topic's message whose first word is `/` and a name is a slash command (`isSlash`, spec §4.4, §11.3); in the main
 * chat, a text command, unless no plugin handles its first word, which makes it a slash command when it waits for a pick
 * (src/core/routing.ts).
 */
export function kindOf(message: Message): Kind {
  if (!isSlash(message.text)) return 'prompt'
  return message.threadId === null ? 'chat_command' : 'slash'
}

/**
 * How long after the SDK instance a message came over came up it may have been created and still be live (spec §4.4
 * step 3): the margin covers a clock of this computer up to 2 s behind Feishu's.
 */
export const CONNECT_MARGIN_MS = 2000

/**
 * How old a message may be as the core takes it in and still be live (spec §4.4 step 3): one sent while the computer
 * was offline comes only as Feishu sends it again, about 15 s later at the soonest, or as a connection that survived a
 * sleep delivers what it held; online, one comes within a second.
 */
export const AGE_LIMIT_MS = 10_000

/** Why a message is taken as sent while the computer was offline (spec §4.4 step 3). */
export type OfflineReason = 'before-connect' | 'aged'

/**
 * The path of a message as the entry works it out (spec §4.4 step 3): live; or catchup, taken as sent offline, with the
 * reason and the message's age in ms, which the log keeps.
 */
export type Pathed =
  | { readonly path: 'live' }
  | { readonly path: 'catchup'; readonly reason: OfflineReason; readonly ageMs: number }

/**
 * The path of `message`, or of a menu click, taken in at `now` (spec §4.4 "定路径"): catchup when it was created before CONNECT_MARGIN_MS
 * after the SDK instance it came over came up (`before-connect`, checked first), or is more than AGE_LIMIT_MS old
 * (`aged`); live otherwise, at either limit exactly included.
 */
export function pathOf(message: Pick<Message, 'createTime' | 'connectedAt'>, now: number): Pathed {
  const ageMs = now - message.createTime
  if (message.createTime < message.connectedAt + CONNECT_MARGIN_MS)
    return { path: 'catchup', reason: 'before-connect', ageMs }
  if (ageMs > AGE_LIMIT_MS) return { path: 'catchup', reason: 'aged', ageMs }
  return { path: 'live' }
}

/** What the log line of a message taken in adds for its path: why it is taken as offline, and its age; nothing when live. */
function offline(pathed: Pathed): Readonly<Record<string, unknown>> {
  return pathed.path === 'live' ? {} : pathed
}
