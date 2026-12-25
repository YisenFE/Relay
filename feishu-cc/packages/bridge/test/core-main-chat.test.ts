// The core seam for what comes in on no session (ticket 38, spec §4.4 the routing table's first two rows, §4.3
// `inbound.menu`, `inbound.terminalCommand`): a main chat's text command runs through `command.chat` and is handled; any
// other message of the main chat, or of a topic no session is bound to, waits for a pick, 24 hours at most, counted
// across a restart; offline ones are discarded; a menu click is checked against the allowlist before `menu.click`;
// `/feishu` reaches `command.terminal` from the fake adapter. Each call goes through the kernel tokens, and each change
// of state is asserted on the core's event outlet. The three hooks are called by the core's keyed dispatch (ticket 40,
// test/core-wiring.test.ts holds its own outcomes): here, what each entry does with handled, unhandled and failed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { commandWord } from '../src/core/routing.ts'
import {
  type ChatCommand,
  type Claimed,
  host,
  type Inbound,
  type MenuClick,
  type TerminalCommand,
} from '../src/host/contract.ts'
import { CONNECTED_AT, coreWorld, message, readySession, SENDER, type World } from './core-world.ts'

const DAY_MS = 86_400_000

/** What the dispatch plugin was called with, by hook. */
interface Calls {
  readonly chat: ChatCommand[]
  readonly terminal: TerminalCommand[]
  readonly menu: MenuClick[]
  /** Whether the `/list` handler throws, after recording its call. */
  breaks: boolean
}

/**
 * A plugin that handles the text command `/list`, the `/feishu` subcommand `status` and the menu item `new_session`,
 * recording each call; `/list` answers handled (or throws, while `calls.breaks`), `status` a line, `new_session` what
 * it was given. The subcommand and the menu item `broken` always throw.
 */
function dispatcher(calls: Calls) {
  return host.plugin({
    name: 'dispatcher',
    version: '1.0.0',
    'command.chat': {
      '/list': (command: ChatCommand): true => {
        calls.chat.push(command)
        if (calls.breaks) throw new Error('the list broke')
        return true
      },
    },
    'command.terminal': {
      status: (command: TerminalCommand) => {
        calls.terminal.push(command)
        return `taken over: no (${command.args})`
      },
      broken: breaks,
    },
    'menu.click': {
      new_session: (click: MenuClick) => {
        calls.menu.push(click)
        return { opened: click.eventKey }
      },
      broken: breaks,
    },
  })
}

function breaks(): never {
  throw new Error('the handler broke')
}

/** The message of `key`, which a text command that failed left with its reason. */
function failedRow(w: World, key: string): Inbound & { readonly reason: { readonly text: string } } {
  const row = w.via.inbound.get(key)
  assert.ok(row?.reason?.code === 'command-failed', JSON.stringify(row))
  return { ...row, reason: row.reason }
}

/** The `core.dispatch-failed` lines of the log, as [hook, key]. */
function dispatchFailures(w: World): unknown[] {
  return w.logs.filter((line) => line.event === 'core.dispatch-failed').map((line) => line.extra?.detail)
}

async function dispatchWorld(t: Parameters<typeof coreWorld>[0]): Promise<{ w: World; calls: Calls }> {
  const calls: Calls = { chat: [], terminal: [], menu: [], breaks: false }
  return { w: await coreWorld(t, { plugins: [dispatcher(calls)] }), calls }
}

/** The inbound.state events of `key`, as they reached the outlet: [state, sessionId, replay]. */
function changes(w: World, key: string): [string, string | null, boolean][] {
  return w.commits
    .flat()
    .flatMap((event) =>
      event.hook === 'inbound.state' && event.key === key ? [[event.state, event.sessionId, event.replay]] : [],
    )
}

/** Where a claim left its message; its outcome for one that has no state: `refused`, the allowlist turned it away. */
function stateAfter(claimed: Claimed): string {
  return 'state' in claimed ? claimed.state : claimed.outcome
}

test('received, a text command of the main chat, live: command.chat runs it by its first word, and it is handled', async (t) => {
  const { w, calls } = await dispatchWorld(t)
  const claimed = await w.via.inbound.claim(message(w, 'om_list', null, { text: '/list  all' }))
  assert.deepEqual(claimed, { outcome: 'first', state: 'handled' })
  assert.deepEqual(calls.chat, [{ key: 'om_list', text: '/list  all' }])
  const row = w.via.inbound.get('om_list')
  assert.deepEqual([row?.state, row?.kind, row?.sessionId], ['handled', 'chat_command', null])
  assert.deepEqual(changes(w, 'om_list'), [
    ['received', null, false],
    ['handled', null, false],
  ])
  assert.deepEqual(w.asked, [])
})

test('a text command of the main chat sent while offline is discarded and does not run', async (t) => {
  const { w, calls } = await dispatchWorld(t)
  const offline = message(w, 'om_list', null, { text: '/list', createTime: CONNECTED_AT - 1 })
  assert.deepEqual(await w.via.inbound.claim(offline), { outcome: 'first', state: 'discarded' })
  assert.deepEqual(calls.chat, [])
  assert.deepEqual(changes(w, 'om_list').at(-1), ['discarded', null, false])
})

test('received, another message of the main chat, live: awaiting_pick on no session, waiting for a pick since now', async (t) => {
  const { w, calls } = await dispatchWorld(t)
  await readySession(w)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_hi', null, { text: 'hello' })), {
    outcome: 'first',
    state: 'awaiting_pick',
  })
  const row = w.via.inbound.get('om_hi')
  assert.deepEqual(
    [row?.state, row?.sessionId, row?.waitingFor, row?.waitingSince, row?.kind],
    ['awaiting_pick', null, 'pick', w.clock.now(), 'prompt'],
  )
  assert.deepEqual(changes(w, 'om_hi'), [
    ['received', null, false],
    ['awaiting_pick', null, false],
  ])
  assert.deepEqual([calls.chat, w.asked], [[], []])
})

test('a reply in a topic no session is bound to waits for a pick too, and so does a slash command there', async (t) => {
  const { w } = await dispatchWorld(t)
  await readySession(w)
  assert.equal(stateAfter(await w.via.inbound.claim(message(w, 'om_reply', 'omt_card'))), 'awaiting_pick')
  assert.equal(
    stateAfter(await w.via.inbound.claim(message(w, 'om_slash', 'omt_card', { text: '/list' }))),
    'awaiting_pick',
  )
  assert.deepEqual(
    ['om_reply', 'om_slash'].map((key) => [w.via.inbound.get(key)?.kind, w.via.inbound.get(key)?.sessionId]),
    [
      ['prompt', null],
      ['slash', null],
    ],
  )
})

test('a / word of the main chat that no plugin handles is no text command: it waits for a pick, as a slash command', async (t) => {
  const { w, calls } = await dispatchWorld(t)
  assert.equal(
    stateAfter(await w.via.inbound.claim(message(w, 'om_compact', null, { text: '/compact' }))),
    'awaiting_pick',
  )
  assert.equal(w.via.inbound.get('om_compact')?.kind, 'slash')
  assert.deepEqual(calls.chat, [])
})

test('another message of the main chat sent while offline is discarded', async (t) => {
  const { w } = await dispatchWorld(t)
  const offline = message(w, 'om_hi', null, { createTime: CONNECTED_AT - 1 })
  assert.deepEqual(await w.via.inbound.claim(offline), { outcome: 'first', state: 'discarded' })
  assert.equal(w.via.inbound.get('om_hi')?.waitingFor, null)
  assert.deepEqual(changes(w, 'om_hi'), [
    ['received', null, false],
    ['discarded', null, false],
  ])
})

test('awaiting_pick, 24 hours with no pick: discarded, timed out waiting for a pick, broadcast on no session', async (t) => {
  const { w } = await dispatchWorld(t)
  await w.via.inbound.claim(message(w, 'om_hi', null))
  w.via.inbound.setNotice({ key: 'om_hi', state: 'awaiting_pick', attempt: 1 }, 'om_selector')
  w.clock.advance(DAY_MS - 1)
  assert.equal(w.via.inbound.get('om_hi')?.state, 'awaiting_pick')
  w.clock.advance(1)
  const row = w.via.inbound.get('om_hi')
  assert.deepEqual(
    [row?.state, row?.reason, row?.noticeCard, row?.originCard],
    ['discarded', { code: 'timed-out', waitingFor: 'pick' }, null, 'om_selector'],
  )
  assert.deepEqual(changes(w, 'om_hi').at(-1), ['discarded', null, false])
})

test('a restart goes on counting the 24 hours of a message the main chat left awaiting_pick, from its stored start', async (t) => {
  const { w } = await dispatchWorld(t)
  await w.via.inbound.claim(message(w, 'om_hi', null))
  w.clock.advance(20 * 60 * 60 * 1000)
  const again = await w.reopen()
  await again.core.recover()
  again.clock.advance(4 * 60 * 60 * 1000 - 1)
  assert.equal(again.via.inbound.get('om_hi')?.state, 'awaiting_pick')
  again.clock.advance(1)
  assert.equal(again.via.inbound.get('om_hi')?.state, 'discarded')
})

test('a main chat text command left received by a crash runs at the start, and a message left so waits for a pick', async (t) => {
  const { w } = await dispatchWorld(t)
  const insert = w.db.prepare(
    `INSERT INTO inbound (key, kind, path, state, attempt, create_time, text) VALUES (?, ?, 'live', 'received', 1, ?, ?)`,
  )
  insert.run('om_list', 'chat_command', w.clock.now(), '/list')
  insert.run('om_hi', 'prompt', w.clock.now(), 'hello')
  const calls: Calls = { chat: [], terminal: [], menu: [], breaks: false }
  const again = await w.reopen({ plugins: [dispatcher(calls)] })
  await again.core.recover()
  assert.deepEqual(
    ['om_list', 'om_hi'].map((key) => again.via.inbound.get(key)?.state),
    ['handled', 'awaiting_pick'],
  )
  assert.deepEqual(calls.chat, [{ key: 'om_list', text: '/list' }])
})

test('a text command whose handler throws: failed, why in words, logged; not run again at the start; "重新发送" runs it again', async (t) => {
  const { w, calls } = await dispatchWorld(t)
  calls.breaks = true
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_list', null, { text: '/list' })), {
    outcome: 'first',
    state: 'failed',
  })
  const { state, kind, sessionId, waitingFor, reason } = failedRow(w, 'om_list')
  assert.deepEqual([state, kind, sessionId, waitingFor], ['failed', 'chat_command', null, null])
  assert.match(reason.text, /^插件 dispatcher 处理 command\.chat 时出错（HANDLER）：.*the list broke/)
  assert.deepEqual(changes(w, 'om_list'), [
    ['received', null, false],
    ['failed', null, false],
  ])
  assert.deepEqual(dispatchFailures(w), [{ hook: 'command.chat', key: '/list' }])
  const again = await w.reopen({ plugins: [dispatcher(calls)] })
  await again.core.recover()
  assert.equal(again.via.inbound.get('om_list')?.state, 'failed')
  assert.equal(calls.chat.length, 1, 'the start does not run it again')
  calls.breaks = false
  assert.deepEqual(await again.via.delivery.resend('om_list', 1), { outcome: 'done', state: 'handled' })
  assert.deepEqual(calls.chat.length, 2)
  assert.equal(again.via.inbound.get('om_list')?.attempt, 2)
})

test('a menu click by an operator not on the allowlist does not call menu.click; one on it does, and gets its answer', async (t) => {
  const { w, calls } = await dispatchWorld(t)
  const times = { createTime: w.clock.now(), connectedAt: CONNECTED_AT }
  const stranger = { operator: 'ou_stranger', eventKey: 'new_session', ...times }
  assert.deepEqual(await w.via.inbound.menu(stranger), { outcome: 'unauthorized' })
  assert.deepEqual(calls.menu, [])
  assert.deepEqual(
    w.logs.filter((line) => line.event === 'inbound.menu-refused').map((line) => line.extra?.detail),
    [{ operator: 'ou_stranger', eventKey: 'new_session' }],
  )
  const click = { operator: SENDER, eventKey: 'new_session', ...times }
  assert.deepEqual(await w.via.inbound.menu(click), { outcome: 'handled', result: { opened: 'new_session' } })
  assert.deepEqual(await w.via.inbound.menu(click), { outcome: 'handled', result: { opened: 'new_session' } })
  assert.deepEqual(calls.menu, [click, click])
  assert.deepEqual(await w.via.inbound.menu({ operator: SENDER, eventKey: 'settings', ...times }), {
    outcome: 'unhandled',
  })
  const failed = await w.via.inbound.menu({ operator: SENDER, eventKey: 'broken', ...times })
  assert.ok(failed.outcome === 'failed' && failed.error instanceof KernelError, JSON.stringify(failed))
  assert.deepEqual(dispatchFailures(w), [{ hook: 'menu.click', key: 'broken' }])
})

test('a menu click made while the computer was offline is ignored: before the connection came up, or more than 10 seconds ago', async (t) => {
  const { w, calls } = await dispatchWorld(t)
  const now = w.clock.now()
  const click = { operator: SENDER, eventKey: 'new_session', createTime: now, connectedAt: CONNECTED_AT }
  assert.deepEqual(await w.via.inbound.menu({ ...click, connectedAt: now }), { outcome: 'offline' })
  assert.deepEqual(await w.via.inbound.menu({ ...click, createTime: now - 10_001 }), { outcome: 'offline' })
  assert.deepEqual(calls.menu, [])
  assert.equal((await w.via.inbound.menu({ ...click, createTime: Number.NaN })).outcome, 'handled', 'no time is now')
})

test('/feishu from the adapter reaches command.terminal by its subcommand and answers the line its handler gives', async (t) => {
  const { w, calls } = await dispatchWorld(t)
  const command = { sessionId: 's1', args: ' status  verbose' }
  assert.deepEqual(await w.via.inbound.terminalCommand(command), {
    outcome: 'handled',
    result: 'taken over: no ( status  verbose)',
  })
  assert.deepEqual(calls.terminal, [command])
  assert.deepEqual(await w.via.inbound.terminalCommand({ sessionId: 's1', args: 'on' }), { outcome: 'unhandled' })
  const failed = await w.via.inbound.terminalCommand({ sessionId: 's1', args: 'broken now' })
  assert.ok(failed.outcome === 'failed' && failed.error instanceof KernelError, JSON.stringify(failed))
  assert.deepEqual(dispatchFailures(w), [{ hook: 'command.terminal', key: 'broken' }])
})

test('a command is dispatched by its first word: surrounding blanks dropped, empty for none', () => {
  assert.deepEqual(['/list', '  /list   all ', 'status\tnow', '', '   '].map(commandWord), [
    '/list',
    '/list',
    'status',
    '',
    '',
  ])
})
