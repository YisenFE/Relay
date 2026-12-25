// Where a message goes next (spec §4.4): routing a message from the entry, again after "重新发送", a pick or
// "接管并发送", or again at the start (`received`, spec §3.4 start order step 7); queueing it again where it stood (spec §4.4 "要点", "在原来的位置重新排
// 队"); deciding a `queued` message again once what it waited for settled; and telling the session's agent adapter, after
// the commit, that the commands it may list changed. Every one goes through the decision (src/core/decide.ts) with the
// facts read in the transaction that writes the outcome, and a message that is to wait gets its limit (src/core/waits.ts)
// and, waiting for a resume, starts one (src/core/spawn.ts). A slash command is first classified by its agent's adapter
// (M6 ticket 18): refused, or marked as moving its session (`inbound.move`). A form's first message whose session has not registered
// opens it instead (src/core/spawn.ts, spec §4.4 "开会话路径"). A message of the main chat, or of a topic no session
// is bound to, runs as a text command of the bridge or waits for the person to pick its session (`routeLoose`). The
// entry and delivery share it.

import { KernelError } from '@excitedjs/dreamux-kernel'
import { agentAdapter, commandChat, inboundRewrite, inboundVeto } from '../host/contract.ts'
import { bounded, dispatchKeyed, limitOf } from './calls.ts'
import type { Decision, Moment, Placement } from './decide.ts'
import {
  factsAlone,
  factsOf,
  inboundRow,
  moveTo,
  newAttempt,
  onSession,
  sentBehind,
  type Value,
  waitingRows,
  wasRequeued,
} from './inbound-rows.ts'
import type {
  AdapterAnswer,
  ClassifyRequest,
  Draft,
  Inbound,
  InboundContext,
  InboundState,
  Reason,
  Spawn,
  WaitFor,
} from './model.ts'
import type { Parts } from './parts.ts'
import { bindNew, resumeOnce, startSpawn } from './spawn.ts'
import { armWait, barrierWaitDue } from './waits.ts'
import type { Withdrawal } from './withdrawals.ts'

/**
 * Routes the message of `key` once (ticket 53): while a route of `key` is in flight, a second one waits for it to end
 * and then reads the row afresh, which the first has moved on from `received`, so that it routes nothing; this is how
 * the start (`Core.recover`, the one caller that meets a route in flight) meets a message a plugin's claim is routing
 * right then. Resolves to where the message ends, or stands when it was not `received`.
 */
export async function route(parts: Parts, key: string): Promise<InboundState> {
  const before = parts.routing.get(key)
  if (before !== undefined) await before
  parts.withdrawals.begin(key)
  const routing = routeAlone(parts, key)
  parts.routing.set(key, routing.then(nothing, nothing))
  try {
    return await routing
  } finally {
    parts.routing.delete(key)
    parts.withdrawals.end(key)
  }
}

function nothing(): void {
  // A route in flight is waited for, whatever it ended in.
}

/**
 * Routes a message that stands `received` (spec §4.4, "话题里的话"); one that stands otherwise was routed already, and
 * stays as it is. The decision first sees it before interception, so that an offline one is discarded (with the
 * session its topic is bound to, if any) and one for a session not taken over is rejected without asking the
 * interception hooks. A live message on no session, of the main chat or of a topic no session is bound to, goes to
 * `routeLoose`. Otherwise it goes through `inbound.rewrite` (from the text as it came, so a message routed again is not
 * rewritten twice) and `inbound.veto`, a slash command then through its classification (`classify`), and then the
 * decision, on the facts as they are once interception is done. A form's first message goes to the session it opened, once that registered; before, it opens one (`routeNew`); a
 * picked one goes to the session picked. Each outcome is written only while the row still stands as this route read it
 * (`ifStillReceived`), and a topic's message on the session its topic is bound to then (`sessionOf` again, M6 ticket
 * 21): a move from Feishu that landed meanwhile rebound it (spec §4.3 "写结果前再查"); bound to none by then, on the
 * session it was routed for. What follows the commit goes by the session written: that one's adapter is told. Resolves
 * to where it ends.
 */
async function routeAlone(parts: Parts, key: string): Promise<InboundState> {
  const row = currentRow(parts, key)
  if (row.state !== 'received') return row.state
  if (row.spawn !== null && row.sessionId === null) return routeNew(parts, row, row.spawn)
  const sessionId = sessionOf(parts, row)
  const early = beforeInterception(parts, row, sessionId)
  if (early !== undefined) return early
  if (sessionId === undefined) return routeLoose(parts, row)
  const asked = await intercept(parts, row, sessionId)
  if (!('draft' in asked)) return asked.state
  const sorted = await classify(parts, row, agentOf(parts, sessionId), sessionId, asked.draft)
  if ('state' in sorted) return sorted.state
  const placed = ifStillReceived(parts, row, () => decideRoute(parts, row, sessionId, asked.draft, sorted.set))
  if (placed.state === 'sent') await tellListable(parts, onSession(placed))
  return placed.state
}

/** The row of `key`; throws when there is none. */
function currentRow(parts: Parts, key: string): Inbound {
  const row = inboundRow(parts, key)
  if (row === undefined) throw new Error(`inbound row ${key} is gone`)
  return row
}

/**
 * Writes where routing `row` ends, with `write`, in a transaction of its own; but only while the row still stands
 * `received` at the attempt the route read, since a route waits between two transactions (for interception, or for a
 * text command's handler). Otherwise something moved the message meanwhile, and nothing is written, nor is what
 * `write` would start after the commit (telling the adapter, launching a session) started. Returns the row as it
 * stands then. Throws when the row is gone.
 */
function ifStillReceived(parts: Parts, row: Inbound, write: () => Inbound): Inbound {
  return parts.commits.run(() => {
    const now = currentRow(parts, row.key)
    return now.state === 'received' && now.attempt === row.attempt ? write() : now
  })
}

/**
 * A form's first message whose session never registered (spec §4.4 "开会话路径"): interception, with no session yet; a
 * slash command's classification by the adapter of the agent to open; and then its session is opened (`startSpawn`). A
 * veto or a refusal turns it away, and nothing is started.
 */
async function routeNew(parts: Parts, row: Inbound, spawn: Spawn): Promise<InboundState> {
  const asked = await intercept(parts, row, null)
  if (!('draft' in asked)) return asked.state
  const sorted = await classify(parts, row, spawn.agent, null, asked.draft)
  if ('state' in sorted) return sorted.state
  return ifStillReceived(parts, row, () => startSpawn(parts, row, spawn, asked.draft.text, sorted.set)).state
}

/** The agent of `sessionId` as registered; undefined when it is not. */
function agentOf(parts: Parts, sessionId: string): string | undefined {
  const agent = parts.db.prepare('SELECT agent FROM sessions WHERE session_id = ?').get(sessionId)?.['agent']
  return typeof agent === 'string' ? agent : undefined
}

/** What classifying left: the columns to write with where the message goes, or where it stands, turned away. */
type Classified = { readonly set: Record<string, Value> } | { readonly state: InboundState }

/**
 * Classifies `row` on its way into `sessionId` (null before its session opened), as `draft` is to be sent, when it is a
 * slash command (spec §4.4 "路由（消息）", the paragraph after the table, M6 ticket 18): the adapter of `agent` is asked
 * once (`askClassify`), and whether it moves the session is written with where it goes (`inbound.move`: `pending`, or
 * none, so that "重新发送" writes it again). A refusal, or a classification that failed or found no adapter, turns it
 * away, its move cleared. A prompt is not asked about.
 */
async function classify(
  parts: Parts,
  row: Inbound,
  agent: string | undefined,
  sessionId: string | null,
  draft: Draft,
): Promise<Classified> {
  if (row.kind !== 'slash') return { set: {} }
  const sorted = await askClassify(parts, row, agent, { op: 'classify', sessionId, text: draft.text })
  if ('movesSession' in sorted) return { set: { move: sorted.movesSession ? 'pending' : null } }
  const set = { session_id: sessionId, move: null }
  return { state: settleAs(parts, row, { state: 'rejected', reason: sorted.refused }, set) }
}

/** What a classification came to: whether the command moves its session, or why it is turned away. */
type Sorted = { readonly movesSession: boolean } | { readonly refused: Reason }

/**
 * Asks the adapter of `agent` how to classify `row` through `agent.adapter`, bounded as interception is
 * (src/core/calls.ts); a call that rejects (throws, past its limit, aborted) is logged, and turns the command away as a
 * failed interception would, since letting it through would bypass a refusal.
 */
async function askClassify(
  parts: Parts,
  row: Inbound,
  agent: string | undefined,
  request: ClassifyRequest,
): Promise<Sorted> {
  const hook = agentAdapter.id
  try {
    if (agent === undefined) return sortedBy(undefined)
    const call = async (signal: AbortSignal) => parts.hooks.call(agentAdapter.with({ signal }), agent, request)
    return sortedBy(await bounded(parts.clock, hook, call))
  } catch (error) {
    parts.log.write('warn', 'inbound.classify-failed', { error, detail: { key: row.key, agent } })
    return { refused: { code: 'intercept-failed', hook: 'agent.adapter', text: failureText(hook, error) } }
  }
}

/**
 * What an adapter's answer to `classify` comes to: no handler answering, `agent-absent`; a refusal, `agent-refused`
 * with its words; whether it moves the session; any other answer, a failed classification saying what it was.
 */
function sortedBy(answer: AdapterAnswer | undefined): Sorted {
  if (answer === undefined) return { refused: { code: 'agent-absent' } }
  if (answer !== true && 'refuse' in answer) return { refused: { code: 'agent-refused', text: answer.refuse } }
  if (answer !== true && 'movesSession' in answer) return { movesSession: answer.movesSession }
  const text = `agent.adapter 的 classify 答的不是 refuse 或 movesSession：${JSON.stringify(answer)}`
  return { refused: { code: 'intercept-failed', hook: 'agent.adapter', text } }
}

/**
 * The session `row` is for: the one its form opened or it was picked for, or the one its topic is bound to; undefined
 * for none.
 */
export function sessionOf(parts: Parts, row: Inbound): string | undefined {
  if (row.spawn !== null || row.path === 'pick') return row.sessionId ?? undefined
  return row.threadId === null ? undefined : boundSession(parts, row.threadId)
}

/**
 * A live message on no session (spec §4.4, the routing table's first two rows): in the main chat, a text command of the
 * bridge runs at once (`runCommand`); anything else, a reply in a topic no session is bound to and a `/` word no plugin
 * handles included, waits for the person to pick its session (`awaiting_pick`), 24 hours at most.
 */
async function routeLoose(parts: Parts, row: Inbound): Promise<InboundState> {
  const ran = row.kind === 'chat_command' ? await runCommand(parts, row) : undefined
  return ran ?? ifStillReceived(parts, row, () => awaitPick(parts, row)).state
}

/**
 * Runs the main chat's text command `row` through `command.chat` by its first word, by the core's keyed dispatch
 * (src/core/calls.ts), and resolves to where that leaves it: handled, `handled`; failed, `failed`, the handler's error
 * in words (`command-failed`), so that the person is told and "重新发送" runs it again; unhandled, undefined, since a
 * `/` word no plugin handles is no text command. The command runs before its outcome is written: a crash in between
 * runs it again at the start (a bridge's text command only shows something).
 */
async function runCommand(parts: Parts, row: Inbound): Promise<InboundState | undefined> {
  const word = commandWord(row.text)
  const command = { key: row.key, text: row.text }
  const call = async (): Promise<unknown> => parts.hooks.call(commandChat, word, command)
  const ran = await dispatchKeyed(parts.log, commandChat.id, word, call)
  if (ran.outcome === 'unhandled') return undefined
  if (ran.outcome === 'handled')
    return ifStillReceived(parts, row, () => moveTo(parts, row.key, 'handled', { session_id: null })).state
  const reason: Reason = { code: 'command-failed', text: failureText(commandChat.id, ran.error) }
  return settleAs(parts, row, { state: 'failed', reason }, { session_id: null })
}

/**
 * Moves `row` to `awaiting_pick` on no session, waiting for a pick from now, and once that commits arms the timer of
 * its 24 hours. A `/` word of the main chat that no plugin handles was no text command: it is a slash command for the
 * session picked. Call it inside a transaction.
 */
function awaitPick(parts: Parts, row: Inbound): Inbound {
  const since = parts.clock.now()
  const kind = row.kind === 'chat_command' ? { kind: 'slash' } : {}
  const set = { ...kind, session_id: null, waiting_since: since, waiting_for: 'pick' }
  const now = moveTo(parts, row.key, 'awaiting_pick', set)
  parts.commits.after(() => {
    armWait(parts, { key: row.key, waitingFor: 'pick', waitingSince: since })
  })
  return now
}

/**
 * Whether `text` is a slash command of Claude Code (spec §11.3): its first word is `/` and a name, a letter first and
 * then letters, digits, `-`, `_` and `:`. So a path (`/Users/a/b.txt`) and `//` are words of a prompt.
 */
export function isSlash(text: string): boolean {
  return /^\/[A-Za-z][\w:-]*(?!\S)/.test(text)
}

/** The first word of `text`, which a text command or a `/feishu` subcommand is dispatched by; empty for none. */
export function commandWord(text: string): string {
  return text.trim().split(/\s+/, 1)[0] ?? ''
}

/**
 * Asks `inbound.rewrite` (from the text as it came, so a message routed again is not rewritten twice) and
 * `inbound.veto` about `row` on its way into `sessionId`, null before its session opened. Resolves to the draft to send;
 * or to where the message stands once it is `rejected`, saying why: vetoed, or one of the two calls threw, ran past its
 * limit or was aborted (spec §5.5 item 12), since letting the message through then would bypass a veto.
 */
async function intercept(parts: Parts, row: Inbound, sessionId: string | null): Promise<Intercepted> {
  const asked = await askInterception(parts, row, { key: row.key, sessionId, kind: row.kind })
  if ('draft' in asked) return asked
  return { state: settleAs(parts, row, { state: 'rejected', reason: asked.refused }, { session_id: sessionId }) }
}

/** What interception came to: the draft to send, or why the message is turned away. */
type Asked = { readonly draft: Draft } | { readonly refused: Reason }

/** What interception left: the draft to send, or where the message stands, turned away. */
type Intercepted = { readonly draft: Draft } | { readonly state: InboundState }

/**
 * Calls `inbound.rewrite`, then `inbound.veto`, each bounded (src/core/calls.ts): the draft, unless a plugin vetoed it
 * or a call rejected, which is logged.
 */
async function askInterception(parts: Parts, row: Inbound, context: InboundContext): Promise<Asked> {
  let hook: 'inbound.rewrite' | 'inbound.veto' = 'inbound.rewrite'
  try {
    const draft = await bounded(parts.clock, hook, async (signal) =>
      parts.hooks.call(inboundRewrite.with({ signal }), { text: row.text }, context),
    )
    hook = 'inbound.veto'
    const veto = await bounded(parts.clock, hook, async (signal) =>
      parts.hooks.call(inboundVeto.with({ signal }), draft, context),
    )
    return veto === undefined ? { draft } : { refused: { code: 'vetoed', text: veto } }
  } catch (error) {
    parts.log.write('warn', 'inbound.intercept-failed', { error, detail: { key: row.key, hook } })
    return { refused: { code: 'intercept-failed', hook, text: failureText(hook, error) } }
  }
}

/**
 * Why a call of a hook the core waits for failed (an interception hook, or `command.chat`), in words the notice shows:
 * which hook, which plugin, and what came of it.
 */
export function failureText(hook: string, error: unknown): string {
  if (!(error instanceof KernelError)) return `${hook} 出错：${String(error)}`
  const by = error.culprit.plugin === undefined ? '' : `插件 ${error.culprit.plugin} 处理 `
  // What the call came to, by the kernel's code, where it is not an error of the handler's.
  const outcomes: Partial<Record<KernelError['code'], string>> = {
    TIMEOUT: `超过 ${String(limitOf(hook) / 1000)} 秒没有答复`,
    ABORTED: '被中止',
  }
  return `${by}${hook} 时${outcomes[error.code] ?? '出错'}（${error.code}）：${error.message}`
}

/**
 * The decision's rows that apply before interception (spec §4.4 "话题里的话"): an offline message is discarded, with
 * the session its topic is bound to, if any; one for a session forgotten fails, and one for a session not taken over
 * is rejected, neither asking the interception hooks about a message that will not run. Resolves to where it ends
 * then; undefined when it goes on.
 */
function beforeInterception(parts: Parts, row: Inbound, sessionId: string | undefined): InboundState | undefined {
  const gate = parts.decide(
    sessionId === undefined ? factsAlone(row, parts.clock.now()) : factsOf(parts, row, sessionId),
    'arrival',
  )
  if (gate.state === 'discarded') return settleAs(parts, row, gate, { session_id: sessionId ?? null })
  if (sessionId !== undefined && 'reason' in gate && EARLY.includes(gate.reason.code))
    return settleAs(parts, row, gate, { session_id: sessionId })
  return undefined
}

/** The reasons a message of a bound topic is settled for before interception. */
const EARLY: readonly Reason['code'][] = ['forgotten', 'not-taken-over']

/**
 * Applies the decision to the facts as they are now, in this transaction, and writes where it goes: on the session
 * `row` is for now (`sessionOf`, M6 ticket 21), which for a topic's message is the one its topic is bound to now, a move
 * from Feishu having landed and rebound it while it was routed (spec §4.3 "写结果前再查"); `routed`, the session it was
 * routed for, when that is none. A form's message whose session registered and has no topic yet is not turned away for
 * want of a topic (spec §4.4 "开会话路径"): it waits for its session again, 2 minutes from now, while the topic is made.
 * `more` holds what classifying wrote. Taken back on that session since its route began (`withdrawAll`), it is taken
 * back as the rest were (src/core/withdrawals.ts).
 */
function decideRoute(parts: Parts, row: Inbound, routed: string, draft: Draft, more: Record<string, Value>): Inbound {
  const sessionId = sessionOf(parts, row) ?? routed
  const back = parts.withdrawals.since(row.key, sessionId)
  if (back !== undefined)
    return moveTo(parts, row.key, back.state, takenBack(back, { session_id: sessionId, move: null }))
  const decision = parts.decide(factsOf(parts, row, sessionId), 'arrival')
  const set = { ...more, session_id: sessionId, send_text: draft.text }
  if (decision.rule === 'unbound' && inboundRow(parts, row.key)?.spawn?.progress === 'arrived')
    return queueFor(parts, row.key, sessionId, 'spawn', set)
  return place(parts, row, sessionId, decision, set)
}

/** A placement that waits for nothing: turned away, failed, or not run. */
type Final = Extract<Placement, { readonly state: 'rejected' | 'failed' | 'discarded' }>

/**
 * Writes `placement` for `row` in a transaction of its own, while it still stands as the route read it
 * (`ifStillReceived`); resolves to where it stands then. A session written is the one `row` is for then, as
 * `decideRoute` takes it (`sessionNow`): a move that landed while it was intercepted or classified rebound its topic.
 * One a plugin turned away keeps the plugin's reason, though the session's messages were taken back meanwhile: the
 * plugin may have had that done for this very message ("停" said in the topic, spec §11.1), which is no message to send
 * again.
 */
function settleAs(parts: Parts, row: Inbound, placement: Final, set: Record<string, Value>): InboundState {
  return ifStillReceived(parts, row, () => {
    const now = sessionNow(parts, row, set)
    const sessionId = now['session_id']
    const isVetoed = placement.state === 'rejected' && placement.reason.code === 'vetoed'
    const back = typeof sessionId === 'string' && !isVetoed ? parts.withdrawals.since(row.key, sessionId) : undefined
    if (back !== undefined) return moveTo(parts, row.key, back.state, takenBack(back, now))
    return moveTo(parts, row.key, placement.state, withReason(placement, now))
  }).state
}

/** `set`, and the reason the messages of the session were taken back with (src/core/withdrawals.ts). */
function takenBack(back: Withdrawal, set: Record<string, Value>): Record<string, Value> {
  return { ...set, reason: JSON.stringify(back.reason) }
}

/**
 * `set`, its session, when it names one, the one `row` is for now (`sessionOf`, M6 ticket 21; spec §4.3 "写结果前再查"),
 * or the one it was routed for when that is none. Call it inside the transaction that writes.
 */
function sessionNow(parts: Parts, row: Inbound, set: Record<string, Value>): Record<string, Value> {
  const routed = set['session_id']
  if (typeof routed !== 'string') return set
  return { ...set, session_id: sessionOf(parts, row) ?? routed }
}

/** `set`, and the reason when `placement` turns the message away or fails it. */
function withReason(placement: Placement, set: Record<string, Value>): Record<string, Value> {
  return 'reason' in placement ? { ...set, reason: JSON.stringify(placement.reason) } : set
}

/**
 * Writes where `row` of `sessionId` goes, with the other columns in `set`: a reason when it is turned away; when it is
 * to wait, since when (the placement's, or now) and for what, and once that commits, the timer of its limit and, waiting for a resume, the
 * session's resume unless one is in flight. A barrier that is to run yet, `queued` or `sent`, takes back what was handed
 * out behind it (`takeBehind`). Call it inside a transaction. Telling the adapter about a `sent` one is the caller's.
 */
function place(
  parts: Parts,
  row: Inbound,
  sessionId: string,
  placement: Placement,
  set: Record<string, Value>,
): Inbound {
  const placed =
    placement.state === 'queued'
      ? queueFor(parts, row.key, sessionId, placement.wait, set, placement.since)
      : moveTo(parts, row.key, placement.state, withReason(placement, set))
  if (placed.state === 'queued' || placed.state === 'sent') takeBehind(parts, placed)
  return placed
}

/**
 * When `row`, which is to run yet, is a barrier, what was handed out behind it and nobody confirmed goes back to
 * `queued`, waiting for the barrier to run (spec §4.4 "排在换会话后面"): "重新发送" of a `/clear`, or one queued again,
 * keeps its place ahead of messages handed out since, which would else be turned away as it lands and the takeover
 * leaves their session. Their attempts and places are kept, and they are marked as queued again, as when the session
 * detaches (`livenessReported`). Call it inside a transaction.
 */
function takeBehind(parts: Parts, row: Inbound): void {
  for (const { key } of sentBehind(parts, row)) queueFor(parts, key, onSession(row), 'move', { requeued: 1 })
}

/**
 * Moves the row of `key` on `sessionId` to `queued`, waiting for `wait` from `since` (now, when not given), with the
 * other columns in `set`; once that commits, arms the timer of its limit and, waiting for a resume, starts the
 * session's resume unless one is in flight, or, waiting for the session it opened, makes that session's topic. Call it
 * inside a transaction.
 */
export function queueFor(
  parts: Parts,
  key: string,
  sessionId: string,
  wait: WaitFor,
  set: Record<string, Value> = {},
  since = parts.clock.now(),
): Inbound {
  const now = moveTo(parts, key, 'queued', { ...set, waiting_since: since, waiting_for: wait })
  parts.commits.after(() => {
    armWait(parts, { key, waitingFor: wait, waitingSince: since })
    if (wait === 'resume') resumeOnce(parts, sessionId)
    if (wait === 'spawn') void bindNew(parts, key, sessionId)
  })
  return now
}

function boundSession(parts: Parts, threadId: string): string | undefined {
  const row = parts.db.prepare('SELECT session_id FROM bindings WHERE thread_id = ?').get(threadId)
  return typeof row?.['session_id'] === 'string' ? row['session_id'] : undefined
}

/**
 * Decides `row` again in this transaction, as of `moment`, with the other columns in `set`, and writes where it goes;
 * when that is `sent`, the adapter is told once the transaction commits.
 */
function decideAgain(parts: Parts, row: Inbound, moment: Moment, set: Record<string, Value>): Inbound {
  return placeDecided(parts, row, parts.decide(factsOf(parts, row, onSession(row)), moment), set)
}

/**
 * Writes where `row` goes by `decision`, with the other columns in `set`; when that is `sent`, the adapter is told once
 * the transaction commits.
 */
function placeDecided(parts: Parts, row: Inbound, decision: Decision, set: Record<string, Value>): Inbound {
  const sessionId = onSession(row)
  const now = place(parts, row, sessionId, decision, set)
  if (now.state === 'sent')
    parts.commits.after(() => {
      void tellListable(parts, sessionId)
    })
  return now
}

/**
 * Queues `row` again where it stood (spec §4.4 "在原来的位置重新排队"): a new attempt (`newAttempt`), its place kept,
 * marked as queued again (`inbound.requeued`, spec §4.2), and then the decision as of a message queued again, reading
 * the facts in this transaction: turned away when the session is blocked, not taken over or not bound; waiting for a
 * resume, its limit counted from now, when it is detached; waiting for the handover or the holder not answering when
 * it does that; handed to the holder otherwise. Call it inside a transaction. Returns the row as it stands then. Only a
 * message on a session is queued again: one in `sent`, `submitting` or `unknown` always is.
 */
export function requeue(parts: Parts, row: Inbound): Inbound {
  return decideAgain(parts, row, 'requeue', { ...newAttempt(row), requeued: 1 })
}

/**
 * What the `queued` messages of `sessionId` waiting for one of `ended` waited for settled (spec §4.4 `queued`: the
 * session attached, the adapter reported the session, the session a form opened got its topic, the holder answers):
 * each is decided again, in queue order, so it is turned away or handed to the holder by the table, which also checks
 * that the session is still taken over and bound. One marked as queued again (`inbound.requeued`) was handed to a
 * holder before, and is decided as queued again, so that a session waiting for the person does not turn it away (spec
 * §4.4 "M6 加的行", "交接中"); the others as arriving now. Call it inside a transaction.
 */
export function settleWaits(parts: Parts, sessionId: string, ended: readonly WaitFor[]): void {
  for (const row of waitingRows(parts, sessionId, ended)) decideAgain(parts, row, momentOf(parts, row), {})
}

/** As of when a `queued` row is decided again: as queued again when it was handed out before, else as arriving. */
function momentOf(parts: Parts, row: Inbound): Moment {
  return wasRequeued(parts, row.key) ? 'requeue' : 'arrival'
}

/**
 * What a message waits for behind a barrier, a move from Feishu, or behind a slash command still being classified (spec
 * §4.4 "排在换会话后面").
 */
const BEHIND_WAITS: readonly WaitFor[] = ['move', 'landing', 'move-unknown', 'classify']

/**
 * A barrier of `sessionId` moved, or a slash command of it left `received` (`moveTo`, spec §4.4 "排在换会话后面"):
 * each `queued` message of the session that waits behind a barrier or a classification, but those of `spared`, is
 * decided again as `settleWaits` does, in queue order. One still held back waits for what holds it back now (`rewait`):
 * the move to run, to land from when it ran, 30 seconds from when it became unknown whether it ran, or a slash command
 * ahead still being classified (a barrier sent again, "重新发送", back in `received`); its state does not change and no
 * event is raised. Any other goes where the decision says: the barrier surely did not run (withdrawn, `unsupported`,
 * `dropped`, failed, turned away) or is past its 30 seconds, or the slash command was classified as no move or turned
 * away, so it is decided as the session is now. One whose wait for a barrier to land, or for 30 seconds from when it
 * became unknown whether it ran, is due by the clock but whose timer has not fired yet (`barrierWaitDue`: a timer late
 * after a sleep) is skipped: decided now, its barrier holds nothing any more and it would be sent into the session the
 * barrier moves away from (spec §9.7); its timer judges it at the moment it fell due (`expire`). Each row is read afresh,
 * since deciding one barrier behind another moves what waits behind that one first. Call it inside a transaction.
 */
export function barrierMoved(parts: Parts, sessionId: string, spared: readonly string[]): void {
  for (const { key } of waitingRows(parts, sessionId, BEHIND_WAITS)) {
    const row = spared.includes(key) ? undefined : inboundRow(parts, key)
    if (row?.state !== 'queued' || row.waitingFor === null || !BEHIND_WAITS.includes(row.waitingFor)) continue
    const now = parts.clock.now()
    if (barrierWaitDue(row.waitingFor, row.waitingSince, now)) continue
    const decision = decideNow(parts, row, now)
    if (isBehind(decision)) rewait(parts, row, decision)
    else placeDecided(parts, row, decision, {})
  }
}

/** The decision for `row`, `queued`, on its session as the facts are now, at `now`, as of `momentOf`. */
function decideNow(parts: Parts, row: Inbound, now: number): Decision {
  return parts.decide(factsOf(parts, row, onSession(row), now), momentOf(parts, row))
}

/** Whether `decision` holds its message back behind a barrier, or a slash command ahead still being classified. */
function isBehind(decision: Decision): decision is Extract<Decision, { readonly state: 'queued' }> {
  return decision.state === 'queued' && BEHIND_WAITS.includes(decision.wait)
}

/**
 * Whether `row`, `queued`, whose wait for the nearer barrier to land, or for 30 seconds from when it became unknown
 * whether it ran, ran out at `due` (spec §4.4 "排在换会话后面"), is still held back then: by an earlier barrier (one not
 * run yet, or within its own 30 seconds), or a slash command ahead still being classified, as `barrierMoved` decides
 * it. When it is, it waits for that instead (`rewait`), and true is returned; else false, and the caller fails it. The
 * barriers are judged at `due`, not by the clock: a real timer can fire a millisecond before its time, when by the clock
 * the barrier that ran out still holds, and rewaiting for that same wait would arm no timer and leave the message
 * `queued` for good; the one that ran out, and any that settled in the same millisecond, hold nothing at `due`. Call it
 * inside a transaction.
 */
export function heldStill(parts: Parts, row: Inbound, due: number): boolean {
  const decision = decideNow(parts, row, due)
  if (!isBehind(decision)) return false
  rewait(parts, row, decision)
  return true
}

/**
 * Makes `row`, `queued`, wait for what `placement` names from its `since` (now when not given, or since it began when it
 * waits for that already), with no event: its state does not change. Once that commits, arms the timer of its limit.
 * Call it inside a transaction.
 */
function rewait(parts: Parts, row: Inbound, placement: Extract<Placement, { readonly state: 'queued' }>): void {
  const { wait } = placement
  const kept = row.waitingFor === wait ? row.waitingSince : null
  const since = placement.since ?? kept ?? parts.clock.now()
  if (row.waitingFor === wait && row.waitingSince === since) return
  parts.db.prepare('UPDATE inbound SET waiting_since = ?, waiting_for = ? WHERE key = ?').run(since, wait, row.key)
  parts.commits.after(() => {
    armWait(parts, { key: row.key, waitingFor: wait, waitingSince: since })
  })
}

/**
 * Tells the adapter of the session's agent, through `agent.adapter`, that the commands it may list changed, so that it
 * answers the holder's held poll now; the session's scope is opened first (spec §5.3 "开": opened when the core first
 * hands a message to the session). What the call ends in is logged, never thrown: the change is committed.
 */
export async function tellListable(parts: Parts, sessionId: string): Promise<void> {
  let agent: unknown
  try {
    agent = parts.db.prepare('SELECT agent FROM sessions WHERE session_id = ?').get(sessionId)?.['agent']
    if (typeof agent !== 'string') return
    await parts.scopes.open(sessionId)
    const answer = await parts.hooks.call(agentAdapter, agent, { op: 'listableChanged', sessionId })
    if (answer === undefined) parts.log.write('warn', 'delivery.no-adapter', { session: sessionId, detail: { agent } })
  } catch (error) {
    parts.log.write('error', 'delivery.adapter-failed', { session: sessionId, error, detail: { agent } })
  }
}
