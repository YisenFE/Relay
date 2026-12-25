// `/feishu` typed in a terminal, POST /terminal-command (M6 ticket 27; brief seam 1; protocol rules 13 and 14; spec §4.3
// "票 38 的实现" "终端里的 `/feishu`", §9.5): the bridge started through its one entry on the plugin's fixture
// (test/claude-code-world.ts), with or without the `heard` fixture, which taps `command.terminal` on `on` and `off` as
// M7's `takeover` will (test/fixtures/session-heard.ts); the mod's requests sent over the socket, and the line each is
// answered read from the answer.

import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CALL_TIMEOUT_MS, startPath, TERMINAL_COMMAND_PATH } from '@feishu-cc/mod/protocol'
import { STILL_WORKING_MS } from '../src/plugins/claude-code/terminal.ts'
import { registrationOf, ROOT, type World, world } from './claude-code-world.ts'
import { sessionHeard } from './fixtures/session-heard.ts'
import { until } from './helpers.ts'

/** The plugin root of the `heard` fixture. */
const HEARD = fileURLToPath(new URL('fixtures/claude-code-heard-plugins/', import.meta.url))

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** A bridge on the `claude-code` fixture, with the `heard` fixture beside it when `taps`; what `heard` heard cleared. */
async function started(t: TestContext, taps: boolean): Promise<World> {
  sessionHeard.reset()
  const w = world(t, {}, taps ? [ROOT, HEARD] : [ROOT])
  await w.start()
  return w
}

/** `/feishu <args>` typed in the terminal of `i-1` on `s-1`: the line it is answered. */
async function typed(w: World, args: string): Promise<unknown> {
  const answer = (await w.call(TERMINAL_COMMAND_PATH, { sessionId: 's-1', instanceId: 'i-1', args })) as {
    text: unknown
  }
  return answer.text
}

test('/feishu handled: the line the handler gave, as it is; the command handed on as it came, without the instance, whether the instance is a member or not', async (t) => {
  const w = await started(t, true)
  assert.equal(await typed(w, '  on   now '), '飞书：做了   on   now ')
  await w.register(registrationOf('i-1', 101, T))
  assert.equal(await typed(w, 'off'), '飞书：做了 off')
  assert.deepEqual(sessionHeard.terminal, [
    { sessionId: 's-1', args: '  on   now ' },
    { sessionId: 's-1', args: 'off' },
  ])
})

test('/feishu not handled, with no subcommand in this bridge: one line saying so, whatever follows', async (t) => {
  const w = await started(t, false)
  const none = '飞书：接管功能没有在运行，/feishu 现在用不了；运行 feishu-cc doctor 看原因'
  assert.deepEqual([await typed(w, ''), await typed(w, 'on'), await typed(w, 'status now')], [none, none, none])
})

test('/feishu not handled, with subcommands: nothing after /feishu, or a first word none taps, is answered with the subcommands the root has now', async (t) => {
  const w = await started(t, true)
  assert.equal(await typed(w, '  '), '飞书：用法是 /feishu on|off')
  assert.equal(await typed(w, '  onn off'), '飞书：没有 /feishu onn，用法是 /feishu on|off')
  sessionHeard.answer = () => undefined
  assert.equal(await typed(w, 'on'), '飞书：没有 /feishu on，用法是 /feishu on|off', 'its handler answered nothing')
})

test('/feishu whose handler throws: a line saying it failed and that the reason is in the bridge’s log, which the core wrote once', async (t) => {
  const w = await started(t, true)
  sessionHeard.answer = () => {
    throw new Error('the handler broke')
  }
  assert.equal(await typed(w, 'on now'), '飞书：/feishu on 出错了，原因记在桥接程序的日志里')
  assert.equal(w.lines('core.dispatch-failed').length, 1)
  assert.deepEqual(w.lines('claude-code.terminal-command-late'), [])
})

test('/feishu whose handler has not settled in 8 s: “still working” then, the handler’s line in the log once it comes; meanwhile the same instance’s start is answered at once', async (t) => {
  assert.equal(STILL_WORKING_MS, CALL_TIMEOUT_MS - 2000, 'ahead of the mod giving up')
  const w = await started(t, true)
  await w.register(registrationOf('i-1', 101, T))
  const { promise: handled, resolve } = Promise.withResolvers<string>()
  sessionHeard.answer = () => handled
  let answered: unknown
  const line = typed(w, 'on').then((text) => {
    answered = text
    return text
  })
  await until(() => sessionHeard.terminal.length === 1)
  assert.deepEqual(await w.call(startPath('s-1', 'om_9~1'), { instanceId: 'i-1' }), { decision: 'void' })
  w.clock.advance(STILL_WORKING_MS - 1)
  await w.idle()
  assert.equal(answered, undefined, 'not yet')
  w.clock.advance(1)
  assert.equal(await line, '飞书：/feishu on 还在处理，结果会在飞书里显示')
  resolve('飞书：开了')
  await until(() => w.lines('claude-code.terminal-command-late').length === 1)
  assert.deepEqual(
    w.lines('claude-code.terminal-command-late').map((entry) => entry['detail']),
    [{ sessionId: 's-1', subcommand: 'on', text: '飞书：开了' }],
  )
})

test('/feishu whose handler settles within 8 s is answered its line at once, and leaves no timer behind', async (t) => {
  const w = await started(t, true)
  const before = w.clock.pending(STILL_WORKING_MS)
  assert.equal(await typed(w, 'on'), '飞书：做了 on')
  assert.equal(w.clock.pending(STILL_WORKING_MS), before)
  w.clock.advance(STILL_WORKING_MS)
  assert.deepEqual(w.lines('claude-code.terminal-command-late'), [])
})
