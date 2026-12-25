// Permissions of the `questions` plugin (spec §7.6), as the person in Feishu sees them and as the permission hook's
// process hears them: `feishu-cc hook permission-request` run in this process (src/cli/hook.ts) against a real bridge
// with the fake Feishu (test/chat-world.ts), its input what Claude Code gives it.

import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { type Asked, askPath, POLL_HOLD_MS, settledPath } from '@feishu-cc/mod/protocol'
import { USAGE } from '../src/cli/cli.ts'
import { dispatch } from '../src/cli/dispatch.ts'
import { AWAY_MS, hookCommand } from '../src/cli/hook.ts'
import { CLICK_REPEAT_MS } from '../src/core/inbound.ts'
import type { Activity, ActivityUpdate } from '../src/host/contract.ts'
import { homeDirs } from '../src/host/paths.ts'
import { REFUSAL_MS } from '../src/plugins/questions/permissions.ts'
import { QUESTIONS, chatWorld, quiet } from './chat-world.ts'
import { MOD_TOKEN } from './feishu-world.ts'
import { FakeClock, fakeEvents, scratch, until } from './helpers.ts'

const PROMPT = 'permission prompt'

/** The end of a turn. */
const ENDED: ActivityUpdate = {
  state: 'idle',
  waitingFor: null,
  promptId: 'p-1',
  ended: { interrupted: false, reason: 'answer' },
}

/** What Claude Code gives the hook, as far as it is read. */
const BASH = {
  session_id: 's1',
  hook_event_name: 'PermissionRequest',
  permission_mode: 'default',
  cwd: '/work/project',
  tool_name: 'Bash',
  tool_input: { command: 'rm -r build', description: 'Clean' },
}

/** A run of the hook: how it ends, what it prints by then, and Claude Code's end of it. */
function hookOn(dirs: Parameters<typeof hookCommand>[1]['dirs'], clock: FakeClock, input: string) {
  const events = fakeEvents()
  const printed: string[] = []
  const print = (line: string): void => {
    printed.push(line)
  }
  const ports = { dirs, clock, events, input: () => Promise.resolve(input), print }
  const ended = hookCommand(['permission-request'], ports).then((code) => {
    assert.equal(code, 0)
    return printed.map(
      (line) => (JSON.parse(line) as { hookSpecificOutput: { decision: unknown } }).hookSpecificOutput.decision,
    )
  })
  return { ended, terminate: () => events.emit('SIGTERM') }
}

/** The world with the `questions` plugin and the session `s1`, waiting at a permission prompt. */
async function permissionWorld(t: TestContext, takenOver = true) {
  const w = await chatWorld(t, { beside: [QUESTIONS] })
  await w.session('s1', { takenOver })
  const dirs = {
    ...homeDirs('/nowhere'),
    config: dirname(w.configFile),
    state: dirname(dirname(w.socket)),
  }
  writeFileSync(join(dirs.config, 'install.json'), JSON.stringify({ token: MOD_TOKEN, configDirs: [] }))
  const clock = new FakeClock()
  const does = async (state: Activity, waitingFor: string | null = null): Promise<void> => {
    w.does('s1', state, waitingFor)
    await quiet()
  }
  await does('waiting', PROMPT)
  return {
    ...w,
    /** The session does `state`, and the plugins have heard of it. */
    does,
    hookClock: clock,
    hook: (input: object) => hookOn(dirs, clock, JSON.stringify(input)),
    /** The `n`-th card, once the core has its question. */
    card: async (n: number) => {
      const card = await w.posted(n)
      await quiet()
      return card
    },
  }
}

test('a permission shows the tool, what it does and where; allowed in Feishu, the hook says so to Claude Code', async (t) => {
  const w = await permissionWorld(t)
  const hook = w.hook(BASH)
  const card = await w.card(1)
  assert.equal(w.shows(card).title, '等你授权')
  assert.equal(w.shows(card).text, '**Bash**\nrm -r build\n目录：/work/project')
  const { card: allowed } = await w.presses(card, '允许')
  assert.equal(allowed?.text, '**Bash**\nrm -r build\n目录：/work/project\n已在飞书允许')
  assert.equal(allowed.title, '授权：已在飞书允许')
  assert.deepEqual(await hook.ended, [{ behavior: 'allow' }])
})

test('refused in Feishu, with why or without, Claude is told; what a file is to hold is shown, a long one cut', async (t) => {
  const w = await permissionWorld(t)
  const write = {
    ...BASH,
    tool_name: 'Write',
    tool_input: { file_path: '/work/a.txt', content: '行'.repeat(5000) },
  }
  const first = w.hook(write)
  const card = await w.card(1)
  assert.match(w.shows(card).text, /\/work\/a.txt\n行+…\n（共 5000 个字符，全文请到终端里看）/)
  const refused = await w.presses(card, '拒绝', { note: '先别写' })
  assert.equal(refused.card?.title, '授权：已在飞书拒绝', 'why stands below')
  assert.deepEqual(await first.ended, [{ behavior: 'deny', message: '用户拒绝了这次操作：先别写' }])
  const second = w.hook({
    ...BASH,
    tool_name: 'mcp__x__y',
    tool_input: { url: 'u', a: 1 },
    agent_id: 'a1',
    agent_type: 'Explore',
  })
  const other = await w.card(2)
  assert.match(w.shows(other).text, /子代理 Explore 要用 \*\*mcp__x__y\*\*\n{\n {2}"url": "u",\n {2}"a": 1\n}/)
  await w.presses(other, '拒绝')
  assert.deepEqual(await second.ended, [{ behavior: 'deny', message: '用户拒绝了这次操作' }])
})

test('allowed in the terminal, the session goes on: the card says so and the hook ends without a word', async (t) => {
  const w = await permissionWorld(t)
  const hook = w.hook(BASH)
  const card = await w.card(1)
  await w.does('busy')
  await w.walk(REFUSAL_MS)
  assert.deepEqual(await hook.ended, [])
  await w.cardSays(card, '已在终端允许')
})

test('refused in the terminal, the turn ends, or Claude Code ends the hook: the card says refused, and never allowed', async (t) => {
  const w = await permissionWorld(t)
  const first = w.hook(BASH)
  const card = await w.card(1)
  await w.does('idle')
  assert.deepEqual(await first.ended, [])
  await w.cardSays(card, '已在终端拒绝或取消')
  await w.does('waiting', PROMPT)
  const second = w.hook(BASH)
  const other = await w.card(2)
  await w.does('busy')
  second.terminate()
  assert.deepEqual(await second.ended, [])
  await w.cardSays(other, '已在终端拒绝或取消')
  await w.walk(REFUSAL_MS)
  assert.match(w.shows(other).text, /已在终端拒绝或取消/)
})

test('a hook ended while the terminal still asks leaves a card that says to answer there', async (t) => {
  const w = await permissionWorld(t)
  const hook = w.hook(BASH)
  const card = await w.card(1)
  await w.walk(POLL_HOLD_MS)
  await until(() => w.hookClock.pending(1000) === 1)
  hook.terminate()
  assert.deepEqual(await hook.ended, [])
  await w.cardSays(card, '已失效，请在终端处理')
})

test('the next permission of the main loop closes the one before; a subagent’s in the background stays while the terminal goes on', async (t) => {
  const w = await permissionWorld(t)
  await w.does('busy')
  const background = w.hook({ ...BASH, agent_id: 'a1', agent_type: 'Explore' })
  const theirs = await w.card(1)
  await w.does('waiting', 'input needed')
  await w.does('busy')
  await w.walk(REFUSAL_MS)
  await w.does('waiting', PROMPT)
  // The main loop's own comes a moment after the state: until then the subagent's looks like what the terminal shows.
  const first = w.hook(BASH)
  const mine = await w.card(2)
  const second = w.hook({ ...BASH, tool_input: { command: 'ls' } })
  await w.card(3)
  assert.deepEqual(await first.ended, [])
  await w.cardSays(mine, '已在终端处理')
  await w.does('busy')
  await w.walk(REFUSAL_MS)
  assert.deepEqual(await second.ended, [])
  await w.presses(theirs, '允许')
  assert.deepEqual(await background.ended, [{ behavior: 'allow' }])
})

test('a subagent’s prompt in the terminal, answered there, closes its card', async (t) => {
  const w = await permissionWorld(t)
  const hook = w.hook({ ...BASH, agent_id: 'a1', agent_type: 'Explore' })
  const card = await w.card(1)
  await w.does('busy')
  await w.walk(REFUSAL_MS)
  assert.deepEqual(await hook.ended, [])
  await w.cardSays(card, '已在终端允许')
})

test('with no takeover a subagent’s is left to the terminal at once, as one of a session unknown is; the main loop’s is shown after a takeover', async (t) => {
  const w = await permissionWorld(t, false)
  assert.deepEqual(await w.hook({ ...BASH, agent_id: 'a1', agent_type: 'Explore' }).ended, [])
  assert.deepEqual(await w.hook({ ...BASH, session_id: 'unknown' }).ended, [])
  const main = w.hook(BASH)
  await quiet()
  assert.equal(w.side().posted.length, 0)
  w.via().takeover.set('s1', true, 'test')
  await w.presses(await w.card(1), '允许')
  assert.deepEqual(await main.ended, [{ behavior: 'allow' }])
  const theirs = w.hook({ ...BASH, agent_id: 'a1', agent_type: 'Explore' })
  const card = await w.card(2)
  w.via().takeover.set('s1', false, 'test')
  assert.deepEqual(await theirs.ended, [])
  await w.cardSays(card, '已停止接管')
})

/** The session's plan `questionId` approved in Feishu on the `n`-th card. */
async function approves(w: Awaited<ReturnType<typeof permissionWorld>>, questionId: string, n: number): Promise<void> {
  const asked: Asked = { kind: 'plan', plan: 'p' }
  const answer = w.asks(askPath('s1', questionId), { asked })
  await w.presses(await w.card(n), '批准')
  assert.deepEqual(await answer, { kind: 'approve' })
}

const PLANNED = { ...BASH, permission_mode: 'plan' }
const EDIT = { ...PLANNED, tool_name: 'Write', tool_input: { file_path: '/work/a.txt', content: 'x' } }

test('after a plan approved in Feishu a command allowed is that command alone; the first edit is asked, says what it does, and takes the session out of plan mode', async (t) => {
  const w = await permissionWorld(t)
  await approves(w, 'p1', 1)
  const command = w.hook(PLANNED)
  await w.presses(await w.card(2), '允许')
  assert.deepEqual(await command.ended, [{ behavior: 'allow' }])
  const first = w.hook(EDIT)
  const card = await w.card(3)
  assert.match(w.shows(card).text, /改文件、删文件（包括 touch、rm 这类命令）不再逐个问，其他要授权的命令照样问/)
  await w.presses(card, '允许')
  const updatedPermissions = [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]
  assert.deepEqual(await first.ended, [{ behavior: 'allow', updatedPermissions }])
  const theirs = w.hook({ ...EDIT, agent_id: 'a1', agent_type: 'Explore' })
  await w.presses(await w.card(4), '允许')
  assert.deepEqual(await theirs.ended, [{ behavior: 'allow' }], 'a subagent’s edit is no part of it')
  w.via().sessions.setState('s1', ENDED)
  const later = w.hook(EDIT)
  await w.presses(await w.card(5), '允许')
  assert.deepEqual(await later.ended, [{ behavior: 'allow' }], 'in a later turn the plan is no approval any more')
})

test('a plan approved no longer counts once another is asked about, or the terminal refused it', async (t) => {
  const w = await permissionWorld(t)
  await approves(w, 'p1', 1)
  const again = w.asks(askPath('s1', 'p2'), { asked: { kind: 'plan', plan: 'q' } })
  await w.presses(await w.card(2), '提修改意见', { note: '再想想' })
  await again
  const first = w.hook(EDIT)
  await w.presses(await w.card(3), '允许')
  assert.deepEqual(await first.ended, [{ behavior: 'allow' }])
  await approves(w, 'p3', 4)
  await w.asks(settledPath('s1', 'p3'), { outcome: { kind: 'cancelled' } })
  const second = w.hook(EDIT)
  await w.presses(await w.card(5), '允许')
  assert.deepEqual(await second.ended, [{ behavior: 'allow' }])
})

test('a plan approved takes only a card that says so out of plan mode, and is forgotten with the terminal', async (t) => {
  const w = await permissionWorld(t)
  const before = w.hook(EDIT)
  const early = await w.card(1)
  await approves(w, 'p1', 2)
  await w.presses(early, '允许')
  assert.deepEqual(await before.ended, [{ behavior: 'allow' }])
  w.via().sessions.setLiveness('s1', 'detached')
  w.via().sessions.setLiveness('s1', 'attached')
  const after = w.hook(EDIT)
  const card = await w.card(3)
  assert.doesNotMatch(w.shows(card).text, /你刚批准了计划/)
  await w.presses(card, '允许')
  assert.deepEqual(await after.ended, [{ behavior: 'allow' }])
})

test('the takeover ended, a card answers no more, until it is taken over again', async (t) => {
  const w = await permissionWorld(t)
  const hook = w.hook(BASH)
  const card = await w.card(1)
  w.via().takeover.set('s1', false, 'test')
  assert.equal((await w.presses(card, '允许')).toast, '已停止接管，请在终端处理')
  w.via().takeover.set('s1', true, 'test')
  await w.walk(CLICK_REPEAT_MS)
  await w.presses(card, '允许')
  assert.deepEqual(await hook.ended, [{ behavior: 'allow' }])
})

test('an edit names what goes and what comes; what a command was given besides is shown too', async (t) => {
  const w = await permissionWorld(t)
  void w.hook({
    ...BASH,
    tool_name: 'Edit',
    tool_input: { file_path: '/a.ts', old_string: 'x'.repeat(2000), new_string: '', replace_all: true },
  })
  assert.match(
    w.shows(await w.card(1)).text,
    /\/a.ts\n原文：\nx{1500}…\n（共 2000 个字符，全文请到终端里看）\n改成：\n（空）\nreplace_all: true\n/,
  )
  void w.hook({ ...BASH, tool_input: { ...BASH.tool_input, timeout: 9, dangerouslyDisableSandbox: true } })
  assert.match(w.shows(await w.card(2)).text, /rm -r build\ndangerouslyDisableSandbox: true\n目录/)
})

test('an ask of one settled meanwhile, sent before its hook heard, ends that hook alone, not the one asked since', async (t) => {
  const w = await permissionWorld(t, false)
  const first = w.hook(BASH)
  await quiet()
  await w.walk(POLL_HOLD_MS)
  await until(() => w.hookClock.pending(1000) === 1)
  await w.does('busy')
  await w.walk(REFUSAL_MS)
  await w.does('waiting', PROMPT)
  const second = w.hook({ ...BASH, tool_input: { command: 'ls' } })
  await quiet()
  w.hookClock.advance(1000)
  assert.deepEqual(await first.ended, [])
  w.via().takeover.set('s1', true, 'test')
  const card = await w.card(1)
  assert.match(w.shows(card).text, /ls/)
  await w.presses(card, '允许')
  assert.deepEqual(await second.ended, [{ behavior: 'allow' }])
})

test('two subagents ask at once: an answer in the terminal closes neither card, since whose it was is not known', async (t) => {
  const w = await permissionWorld(t)
  const hooks = ['a1', 'a2'].map((agent) => w.hook({ ...BASH, agent_id: agent, agent_type: 'Explore' }))
  const cards = [await w.card(1), await w.card(2)]
  await w.does('busy')
  await w.walk(REFUSAL_MS)
  for (const card of cards) await w.presses(card, '允许')
  for (const { ended } of hooks) assert.deepEqual(await ended, [{ behavior: 'allow' }])
})

test('a card whose hook gave up while the bridge was away is closed when the turn ends', async (t) => {
  const w = await permissionWorld(t)
  void w.hook(BASH)
  const card = await w.card(1)
  await w.restart()
  w.via().sessions.setState('s1', ENDED)
  await w.cardSays(card, '已在终端处理')
})

test('the hook asks again through a hold and a restart of the bridge, and its card still answers it', async (t) => {
  const w = await permissionWorld(t)
  const hook = w.hook(BASH)
  const card = await w.card(1)
  await w.walk(POLL_HOLD_MS)
  await until(() => w.hookClock.pending(1000) === 1)
  await w.restart()
  w.hookClock.advance(1000)
  await quiet()
  await w.presses(card, '允许')
  assert.deepEqual(await hook.ended, [{ behavior: 'allow' }])
})

test('with no bridge, no installation, a tool the mod asks for, or an input it cannot read, the hook ends at once and says nothing', async (t) => {
  const home = scratch(t)
  const dirs = { ...homeDirs(home), config: home }
  const ends = (input: string) => hookOn(dirs, new FakeClock(), input).ended
  assert.deepEqual(await ends(JSON.stringify(BASH)), [])
  writeFileSync(join(home, 'install.json'), JSON.stringify({ token: MOD_TOKEN }))
  assert.deepEqual(await ends(JSON.stringify(BASH)), [])
  assert.deepEqual(await ends(JSON.stringify({ ...BASH, tool_name: 'ExitPlanMode' })), [])
  assert.deepEqual(await ends('{'), [])
  const none = {
    dirs,
    clock: new FakeClock(),
    events: fakeEvents(),
    input: () => Promise.resolve(''),
    print: assert.fail,
  }
  assert.equal(await hookCommand(['other'], none), 1)
  const printed: string[] = []
  const print = (line: string): void => {
    printed.push(line)
  }
  const refuse = (): never => assert.fail('neither ends the process nor writes to a descriptor')
  const command = { ...none, print, exit: refuse, writeSync: refuse }
  assert.deepEqual([await dispatch(['hook', 'other'], command), await dispatch(['no-such'], command)], [1, 2])
  assert.deepEqual(printed, [USAGE])
})

test('a bridge that answered once and is gone since is asked again for a minute; then the hook ends and says nothing', async (t) => {
  const home = scratch(t, '/run/bridge.sock')
  const dirs = { ...homeDirs(home), config: home, state: home }
  mkdirSync(join(home, 'run'))
  writeFileSync(join(home, 'install.json'), JSON.stringify({ token: MOD_TOKEN }))
  const server = createServer((_request, response) => {
    response.end('{"kind":"waiting"}')
    server.close()
  })
  await new Promise<void>((resolve) => server.listen(join(home, 'run', 'bridge.sock'), resolve))
  const clock = new FakeClock()
  const hook = hookOn(dirs, clock, JSON.stringify(BASH))
  const over = new AbortController()
  void hook.ended.then(() => {
    over.abort()
  })
  const started = clock.now()
  await until(() => {
    clock.advance(1000)
    return over.signal.aborted
  })
  assert.ok(clock.now() - started >= AWAY_MS)
  assert.deepEqual(await hook.ended, [])
})

test('one of the main loop still asked when the turn ends is done with, though the bridge did not see its end', async (t) => {
  const w = await permissionWorld(t)
  await w.does('busy')
  const hook = w.hook(BASH)
  const card = await w.card(1)
  w.via().sessions.setState('s1', ENDED)
  assert.deepEqual(await hook.ended, [])
  await w.cardSays(card, '已在终端处理')
})

test('a background subagent’s permission stays open when the main loop’s, heard of after its prompt showed, is allowed in Feishu', async (t) => {
  const w = await permissionWorld(t)
  await w.does('busy')
  const background = w.hook({ ...BASH, agent_id: 'a1', agent_type: 'Explore' })
  const theirs = await w.card(1)
  await w.does('waiting', PROMPT)
  const main = w.hook(BASH)
  await w.presses(await w.card(2), '允许')
  assert.deepEqual(await main.ended, [{ behavior: 'allow' }])
  await w.does('busy')
  await w.walk(REFUSAL_MS)
  await w.does('waiting', PROMPT)
  const asked: Asked = { kind: 'plan', plan: 'p' }
  void w.asks(askPath('s1', 'p1'), { asked })
  await w.presses(await w.card(3), '批准')
  await w.does('busy')
  await w.walk(REFUSAL_MS)
  await w.presses(theirs, '允许')
  assert.deepEqual(await background.ended, [{ behavior: 'allow' }])
})
