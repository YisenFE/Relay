// The command line in-process: runCli with temporary directories, fake process events and a fake exit. The
// end-to-end runs of the entry script, as a process of its own, with HOME pointed at a temporary directory, are in
// feishu-cc.test.ts. The sockets here are at `<dir>/s/run/bridge.sock`, short enough to stay under the TMPDIR of its
// own that mutator's worker runs these tests in, nested in the system's (helpers.ts, scratch).

import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import manifest from '../package.json' with { type: 'json' }
import { NOT_RUNNING, NOT_RUNNING_STATUS } from '../src/cli/admin.ts'
import { ALREADY_RUNNING, type CliPorts, parseStatus, runCli, STALLED, statusLines, USAGE } from '../src/cli/cli.ts'
import { codeOf, Follower, POLL_MS, TAIL_LINES } from '../src/cli/follow.ts'
import { MIGRATIONS } from '../src/core/migrations.ts'
import { INBOUND_STATES } from '../src/core/model.ts'
import { NO_DIRS } from '../src/cli/settings.ts'
import { systemClock } from '../src/host/clock.ts'
import { homeDirs, runFiles, storeFile } from '../src/host/paths.ts'
import {
  atEnd,
  Exits,
  FakeClock,
  FEISHU_SECTION,
  fakeEvents,
  scratch,
  sleep,
  stopAtEnd,
  until,
  writeConfig,
  NO_MACHINE,
} from './helpers.ts'

/** A configuration that does not validate, at its line 2; like the one that does, it turns the `feishu` plugin off. */
const INVALID = `takeover:\n  default_new: maybe\n${FEISHU_SECTION}plugins:\n  feishu: false\n`

function setup(t: TestContext) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const dirs = { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') }
  writeConfig(dirs.config)
  const events = fakeEvents()
  const exits = new Exits()
  const printed: string[] = []
  const stderr: string[] = []
  const ports: CliPorts = {
    dirs,
    events,
    clock: systemClock,
    machine: NO_MACHINE,
    exit: exits.exit,
    print: (line) => {
      printed.push(line)
    },
    writeSync: (fd, text) => {
      if (fd === 2) stderr.push(text)
    },
  }
  stopAtEnd(t, events, runFiles(dirs.state).lock)
  return { dirs, events, exits, printed, stderr, ports, files: runFiles(dirs.state) }
}

test('a command there is not, or run, pair, status or logs with something after it, prints the usage and exits 2', async (t) => {
  const world = setup(t)
  for (const args of [[], ['help'], ['run', 'now'], ['pair', '123456'], ['status', '--json'], ['logs', '-f']]) {
    world.printed.length = 0
    assert.equal(await runCli(args, world.ports), 2, args.join(' '))
    assert.deepEqual(world.printed, [USAGE])
  }
})

test('status without an admin token file says the bridge is not running', async (t) => {
  const world = setup(t)
  assert.equal(await runCli(['status'], world.ports), NOT_RUNNING_STATUS)
  assert.deepEqual(world.printed, [NOT_RUNNING])
})

test('status with a token file but no socket says the bridge is not running', async (t) => {
  const world = setup(t)
  mkdirSync(world.files.dir, { recursive: true })
  writeFileSync(world.files.token, 'left behind')
  assert.equal(await runCli(['status'], world.ports), NOT_RUNNING_STATUS)
  assert.deepEqual(world.printed, [NOT_RUNNING])
})

test('status fails on what it cannot read, rather than calling it not running', async (t) => {
  const world = setup(t)
  mkdirSync(world.files.token, { recursive: true })
  await assert.rejects(runCli(['status'], world.ports), { code: 'EISDIR' })
  const other = setup(t)
  mkdirSync(other.files.dir, { recursive: true })
  writeFileSync(other.files.token, 'token')
  writeFileSync(other.files.socket, 'not a socket')
  await assert.rejects(runCli(['status'], other.ports), { code: 'ENOTSOCK' })
})

test('run starts the bridge on the clock it is given; status shows its version, process ID and start time; a second run exits 0', async (t) => {
  const world = setup(t)
  const ports = { ...world.ports, clock: new FakeClock(Date.UTC(2026, 11, 9, 8, 0, 0)) }
  assert.equal(await runCli(['run'], ports), 0)
  assert.deepEqual(world.printed, [`桥接程序已启动，进程号 ${String(process.pid)}`])
  world.printed.length = 0
  assert.equal(await runCli(['status'], world.ports), 0)
  assert.deepEqual(world.printed.slice(0, 4), [
    '桥接程序在运行',
    `版本：${manifest.version}`,
    `进程号：${String(process.pid)}`,
    '启动时间：2026-12-09T08:00:00.000Z',
  ])
  world.printed.length = 0
  assert.equal(await runCli(['run'], world.ports), 0)
  assert.deepEqual(world.printed, [ALREADY_RUNNING])
  const exit = world.exits.next()
  world.events.emit('SIGTERM')
  assert.equal(await exit, 0)
  world.printed.length = 0
  assert.equal(await runCli(['status'], world.ports), NOT_RUNNING_STATUS)
  assert.deepEqual(world.printed, [NOT_RUNNING])
})

test('run: a fault of the host exits 1, writing why to stderr first', async (t) => {
  const world = setup(t)
  assert.equal(await runCli(['run'], world.ports), 0)
  assert.deepEqual(world.stderr, [])
  const exit = world.exits.next()
  world.events.emit('uncaughtException', new Error('a bug of the host'))
  assert.equal(await exit, 1)
  assert.deepEqual(world.stderr, ['feishu-cc: fault.unattributed: Error: a bug of the host\n'])
})

test('status reports an answer other than 200 and exits 1', async (t) => {
  const world = setup(t)
  await runCli(['run'], world.ports)
  writeFileSync(world.files.token, 'not the token')
  world.printed.length = 0
  assert.equal(await runCli(['status'], world.ports), 1)
  assert.deepEqual(world.printed, ['桥接程序回答了 401：{"error":"UNAUTHORIZED"}'])
  const exit = world.exits.next()
  world.events.emit('SIGINT')
  assert.equal(await exit, 0)
})

test('the directories of spec §3.3 are under the home directory', () => {
  assert.deepEqual(homeDirs('/Users/someone'), {
    state: '/Users/someone/.local/state/feishu-cc',
    config: '/Users/someone/.config/feishu-cc',
    logs: '/Users/someone/Library/Logs/feishu-cc',
    cache: '/Users/someone/Library/Caches/feishu-cc',
  })
  assert.deepEqual(runFiles('/Users/someone/.local/state/feishu-cc'), {
    dir: '/Users/someone/.local/state/feishu-cc/run',
    lock: '/Users/someone/.local/state/feishu-cc/run/lock.db',
    pid: '/Users/someone/.local/state/feishu-cc/run/bridge.pid',
    socket: '/Users/someone/.local/state/feishu-cc/run/bridge.sock',
    token: '/Users/someone/.local/state/feishu-cc/run/admin.token',
  })
})

test('with a state store newer than the code, run says the bridge stalled and why, and status shows the stall', async (t) => {
  const world = setup(t)
  mkdirSync(world.dirs.state, { recursive: true })
  const db = new DatabaseSync(storeFile(world.dirs.state))
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA user_version = ${String(MIGRATIONS.length + 1000)}`)
  db.close()
  assert.equal(await runCli(['run'], world.ports), 0)
  const [started, stalled] = world.printed
  assert.equal(started, `桥接程序已启动，进程号 ${String(process.pid)}`)
  assert.ok(stalled?.startsWith(`${STALLED}。原因：状态库是更新的版本写的：`), stalled)
  world.printed.length = 0
  assert.equal(await runCli(['status'], world.ports), 0)
  const [head, reason, version] = world.printed
  assert.deepEqual([head, version], [STALLED, `版本：${manifest.version}`])
  assert.match(String(reason), /^原因：状态库是更新的版本写的：/)
  const exit = world.exits.next()
  world.events.emit('SIGTERM')
  assert.equal(await exit, 0)
})

test('with a configuration that does not validate, run says the bridge stalled and why, and status shows the stall', async (t) => {
  const world = setup(t)
  writeConfig(world.dirs.config, INVALID)
  const reason = '原因：配置文件无效：takeover.default_new（第 2 行）：应是 true 或 false'
  assert.equal(await runCli(['run'], world.ports), 0)
  assert.deepEqual(world.printed, [`桥接程序已启动，进程号 ${String(process.pid)}`, `${STALLED}。${reason}`])
  world.printed.length = 0
  assert.equal(await runCli(['status'], world.ports), 0)
  assert.deepEqual(world.printed.slice(0, 3), [STALLED, reason, `版本：${manifest.version}`])
  assert.equal(world.printed[5], '会话：没有；开着 0 个会话作用域', 'the store is open, so the sessions are counted')
  assert.equal(
    world.printed.some((line) => line.startsWith('配置')),
    false,
    'one reason, not a second line for it',
  )
  const exit = world.exits.next()
  world.events.emit('SIGTERM')
  assert.equal(await exit, 0)
})

test('status prints the sessions, the messages, the plugins and then the recent problems after the bridge itself', () => {
  const view = {
    version: '1.2.3',
    pid: 42,
    startedAt: '2026-12-09T08:00:00.000Z',
    stalled: null,
    rejected: null,
    unstarted: null,
    loadedAt: '2026-12-09T07:59:00.000Z',
    pending: null,
    sessions: '会话：没有；开着 0 个会话作用域',
    queue: '入站消息：没有',
    scope: [],
    plugins: ['core：active', 'example：failed（setup failed）'],
    problems: ['2026-12-09T08:00:00.000Z 状态库损坏'],
  }
  assert.deepEqual(statusLines({ ...view, rejected: '配置没有生效：why', unstarted: '插件 x 没有启动' }).slice(0, 4), [
    '桥接程序在运行',
    '配置没有生效：why',
    '插件 x 没有启动',
    '版本：1.2.3',
  ])
  assert.deepEqual(statusLines(view), [
    '桥接程序在运行',
    '版本：1.2.3',
    '进程号：42',
    '启动时间：2026-12-09T08:00:00.000Z',
    '配置：生效的那份读于 2026-12-09T07:59:00.000Z',
    '会话：没有；开着 0 个会话作用域',
    '入站消息：没有',
    '插件：',
    '  core：active',
    '  example：failed（setup failed）',
    '最近的问题：',
    '  2026-12-09T08:00:00.000Z 状态库损坏',
  ])
  assert.deepEqual(statusLines({ ...view, pending: '配置文件里有一份更新的没有生效' }).slice(0, 2), [
    '桥接程序在运行',
    '配置文件里有一份更新的没有生效',
  ])
  const stalled = statusLines({ ...view, stalled: 'why', pending: '配置文件里有一份更新的没有生效' })
  assert.deepEqual(stalled.slice(0, 3), [STALLED, '原因：why', '版本：1.2.3'], 'a stall says one reason')
  assert.equal(
    stalled.some((line) => line.startsWith('配置')),
    false,
  )
  assert.equal(statusLines({ ...view, plugins: [] }).includes('插件：'), false, 'no plugins, no heading')
  assert.deepEqual(statusLines({ ...view, plugins: ['core：active'], problems: [] }).slice(-2), [
    '插件：',
    '  core：active',
  ])
  assert.deepEqual(
    statusLines({
      ...view,
      plugins: ['core：active', 'feishu：active', '  飞书：连着', 'other：active'],
      problems: [],
    }),
    [
      ...statusLines({ ...view, plugins: [], problems: [] }),
      '插件：',
      '  core：active',
      '  feishu：active',
      '    飞书：连着',
      '  other：active',
    ],
    'the line a plugin reported goes under it, indented once more',
  )
})

test('status says which field of the answer is not an object, a list and null included', () => {
  for (const [answer, what] of [
    [[], 'the answer'],
    [{ bridge: null }, 'bridge'],
    [{ bridge: 3 }, 'bridge'],
    [{ bridge: [] }, 'bridge'],
  ] as const)
    assert.throws(() => parseStatus(JSON.stringify(answer)), { name: 'TypeError', message: `${what} is not an object` })
})

test('status reads the answer field by field, and fails on a field that is missing or of the wrong type; a report goes under its plugin', () => {
  const bridge = { version: '1.2.3', pid: 42, startedAt: 'then', stalled: { reason: 'store-newer', message: 'why' } }
  const problems = [{ time: 'now', event: 'store.rebuilt', message: 'lost' }]
  const config = {
    loadedAt: null,
    pending: null,
    rejected: { readAt: 'then', message: '配置没有生效：why' },
    unstarted: { plugins: ['x'], message: '插件 x 没有启动' },
  }
  const sessions = { known: 3, liveness: { attached: 1, blocked: 0, detached: 0, unknown: 2 }, scopes: 1 }
  const queue = { ...Object.fromEntries(INBOUND_STATES.map((state) => [state, 0])), sent: 2, awaiting_pick: 1 }
  const plugins = [
    { name: 'core', version: '1.2.3', state: 'active', reason: null, held: null, report: null },
    { name: 'f', version: '1', state: 'active', reason: null, held: null, report: { message: '连着', up: true } },
    { name: 'x', version: '1', state: 'inactive', reason: 'missing plugin y', held: null, report: null },
    { name: 'p', version: '1', state: 'disabled', reason: null, held: { kind: 'paused', message: 'a' }, report: null },
    { name: 's', version: '1', state: 'disabled', reason: 'r', held: { kind: 'stopped', message: 'b' }, report: null },
    { name: 'k', version: '1', state: 'disabled', reason: null, held: { kind: 'clash', message: 'c' }, report: null },
  ]
  const scope = { dirs: ['~/work'], outside: ['/home/u/own'] }
  const parts = { config, sessions, queue, scope, plugins, problems }
  assert.deepEqual(parseStatus(JSON.stringify({ bridge, ...parts })), {
    version: '1.2.3',
    pid: 42,
    startedAt: 'then',
    stalled: 'why',
    rejected: '配置没有生效：why',
    unstarted: '插件 x 没有启动',
    loadedAt: null,
    pending: null,
    sessions: '会话：3 个（attached 1、还没报过 2）；开着 1 个会话作用域',
    queue: '入站消息：awaiting_pick 1、sent 2',
    scope: ['进飞书的目录：~/work', '开着会话、但不进飞书的目录：', '  /home/u/own'],
    plugins: [
      'core：active',
      'f：active',
      '  连着',
      'x：inactive（missing plugin y）',
      'p：disabled（被故障边界暂停，等重试：a）',
      's：disabled（r；被故障边界一直停用：b）',
      'k：disabled（因为抢键被停用：c）',
    ],
    problems: ['now lost'],
  })
  const quiet = parseStatus(
    JSON.stringify({ ...parts, bridge, config: { ...config, rejected: null, unstarted: null } }),
  )
  assert.deepEqual([quiet.rejected, quiet.unstarted], [null, null])
  const read = { loadedAt: 'then', pending: { readAt: 'now', problems: ['a（第 1 行）：x', 'b'] } }
  const pending = parseStatus(JSON.stringify({ ...parts, bridge, config: { ...config, ...read } }))
  assert.deepEqual(
    [pending.loadedAt, pending.pending],
    ['then', '配置文件里有一份更新的没有生效（读于 now），校验不过：a（第 1 行）：x；b；生效的仍是上一份'],
  )
  const stalled = parseStatus(JSON.stringify({ ...parts, bridge, sessions: null, queue: null }))
  assert.deepEqual([stalled.sessions, stalled.queue], [null, null], 'a store that stalls the bridge counts nothing')
  const none = { known: 0, liveness: { attached: 0, blocked: 0, detached: 0, unknown: 0 }, scopes: 0 }
  const idle = parseStatus(
    JSON.stringify({ ...parts, bridge, sessions: none, queue: { ...queue, sent: 0, awaiting_pick: 0 } }),
  )
  assert.deepEqual([idle.sessions, idle.queue], ['会话：没有；开着 0 个会话作用域', '入站消息：没有'])
  const held = (value: unknown) => [
    { name: 'x', version: '1', state: 'disabled', reason: null, held: value, report: null },
  ]
  const reported = (value: unknown) => [
    { name: 'x', version: '1', state: 'active', reason: null, held: null, report: value },
  ]
  for (const answer of [
    [],
    { config, sessions, queue, plugins, problems },
    { bridge: null, config, sessions, queue, plugins, problems },
    { bridge, config, sessions, queue, plugins, problems: {} },
    { bridge, config, sessions, queue, plugins, problems: ['text'] },
    { bridge, config, sessions, queue, plugins, problems: [{ time: 'now' }] },
    { bridge: { ...bridge, pid: '42' }, config, sessions, queue, plugins, problems },
    { bridge: { ...bridge, version: 1 }, config, sessions, queue, plugins, problems },
    { bridge: { ...bridge, stalled: 'why' }, config, sessions, queue, plugins, problems },
    { bridge, config, sessions, queue, problems },
    { bridge, sessions, queue, plugins, problems },
    { ...parts, bridge, config: { ...config, rejected: 'why' } },
    { ...parts, bridge, config: { ...config, rejected: { readAt: 'then' } } },
    { ...parts, bridge, config: { ...config, unstarted: 'why' } },
    { ...parts, bridge, config: { ...config, unstarted: { plugins: [] } } },
    { ...parts, bridge, config: { ...config, loadedAt: 3 } },
    { ...parts, bridge, config: { ...config, pending: 'bad' } },
    { ...parts, bridge, config: { ...config, pending: { problems: [] } } },
    { ...parts, bridge, config: { ...config, pending: { readAt: 'now', problems: 'x' } } },
    { ...parts, bridge, config: { ...config, pending: { readAt: 'now', problems: [1] } } },
    { ...parts, bridge, plugins: [{ name: 'x', state: 'active', held: null }] },
    { ...parts, bridge, plugins: [{ name: 'x', state: 'failed', reason: 3, held: null }] },
    { ...parts, bridge, plugins: held('clash') },
    { ...parts, bridge, plugins: held({ kind: 'gone', message: 'm' }) },
    { ...parts, bridge, plugins: held({ kind: 'clash' }) },
    { ...parts, bridge, plugins: [{ name: 'x', version: '1', state: 'active', reason: null, held: null }] },
    { ...parts, bridge, plugins: reported('连着') },
    { ...parts, bridge, plugins: reported([]) },
    { ...parts, bridge, plugins: reported({ up: true }) },
    { ...parts, bridge, plugins: reported({ message: 1 }) },
    { bridge, config, queue, plugins, problems },
    { bridge, config, sessions, plugins, problems },
    { ...parts, bridge, sessions: 3 },
    { ...parts, bridge, sessions: { ...sessions, known: '3' } },
    { ...parts, bridge, sessions: { ...sessions, scopes: -1 } },
    { ...parts, bridge, sessions: { ...sessions, liveness: null } },
    { ...parts, bridge, sessions: { ...sessions, liveness: { attached: 1 } } },
    { ...parts, bridge, sessions: { ...sessions, liveness: { ...sessions.liveness, blocked: 0.5 } } },
    { ...parts, bridge, queue: [] },
    { ...parts, bridge, queue: { sent: 1 } },
  ])
    assert.throws(() => parseStatus(JSON.stringify(answer)), TypeError, JSON.stringify(answer))
})

test('with a state store that cannot be opened, status says the bridge is stalled and why, and counts nothing', async (t) => {
  const world = setup(t)
  mkdirSync(world.dirs.state, { recursive: true })
  const store = storeFile(world.dirs.state)
  new DatabaseSync(store).close()
  chmodSync(store, 0o000)
  atEnd(t, () => {
    chmodSync(store, 0o600)
  })
  assert.equal(await runCli(['run'], world.ports), 0)
  world.printed.length = 0
  assert.equal(await runCli(['status'], world.ports), 0)
  assert.deepEqual(world.printed.slice(0, 3), [
    STALLED,
    `原因：状态库打不开：${store}：unable to open database file`,
    `版本：${manifest.version}`,
  ])
  assert.equal(
    world.printed.some((line) => line.startsWith('会话：') || line.startsWith('入站消息：')),
    false,
  )
  const exit = world.exits.next()
  world.events.emit('SIGTERM')
  assert.equal(await exit, 0)
})

test('status of a running bridge shows when its configuration was read, its sessions and its messages; then a newer file that does not validate', async (t) => {
  const world = setup(t)
  await runCli(['run'], world.ports)
  world.printed.length = 0
  assert.equal(await runCli(['status'], world.ports), 0)
  assert.match(world.printed[4] ?? '', /^配置：生效的那份读于 \d{4}-\d\d-\d\dT/)
  assert.deepEqual(world.printed.slice(5, 8), [NO_DIRS, '会话：没有；开着 0 个会话作用域', '入站消息：没有'])
  // Written moments after the watch was attached, which under load often goes unreported: the poll reads it within
  // POLL_MS and DEBOUNCE_MS (spec §16.1 "监听", ticket 46).
  writeConfig(world.dirs.config, INVALID)
  const pending = '，校验不过：takeover.default_new（第 2 行）：应是 true 或 false；生效的仍是上一份'
  let lines: string[] = []
  const end = Date.now() + 10_000
  while (Date.now() < end) {
    world.printed.length = 0
    await runCli(['status'], world.ports)
    lines = [...world.printed]
    if (lines[1]?.endsWith(pending) === true) break
    await sleep(50)
  }
  assert.match(lines[1] ?? '', /^配置文件里有一份更新的没有生效（读于 \d{4}-/, lines.join('\n'))
  assert.ok(lines[1]?.endsWith(pending), lines.join('\n'))
  const exit = world.exits.next()
  world.events.emit('SIGTERM')
  assert.equal(await exit, 0)
})

/** `feishu-cc logs` started in-process, with what it printed and what stops it. */
function following(world: ReturnType<typeof setup>) {
  const ended = runCli(['logs'], world.ports)
  return {
    ended,
    /** Waits until `line` is printed. */
    shows: async (line: string): Promise<void> => {
      await until(() => world.printed.includes(line), 5000)
    },
  }
}

test('logs prints the last lines of bridge.log, then each line written after, until SIGTERM ends it with 0', async (t) => {
  const world = setup(t)
  const file = join(world.dirs.logs, 'bridge.log')
  mkdirSync(world.dirs.logs, { recursive: true })
  const old = Array.from({ length: TAIL_LINES + 20 }, (_, i) => `{"n":${String(i)}}`)
  writeFileSync(file, `${old.join('\n')}\n{"partial"`)
  const logs = following(world)
  await logs.shows(old.at(-1) ?? '')
  assert.deepEqual(world.printed, old.slice(-TAIL_LINES), 'the last lines, and not the line not ended yet')
  appendFileSync(file, ':1}\n{"next":"文字"}\n')
  await logs.shows('{"next":"文字"}')
  assert.deepEqual(world.printed.slice(TAIL_LINES), ['{"partial":1}', '{"next":"文字"}'])
  appendFileSync(file, '{"last of the day":1}\n')
  renameSync(file, `${file}.2026-12-09`)
  writeFileSync(file, '{"new day":1}\n')
  await logs.shows('{"new day":1}')
  assert.deepEqual(world.printed.slice(TAIL_LINES + 2), ['{"last of the day":1}', '{"new day":1}'])
  world.events.emit('SIGTERM')
  assert.equal(await logs.ended, 0)
  const printed = world.printed.length
  appendFileSync(file, '{"after":1}\n')
  await sleep(3 * POLL_MS)
  assert.equal(world.printed.length, printed, 'nothing is read once it stopped')
})

test('logs with no log yet says so, then follows the file once it appears; SIGINT ends it with 0', async (t) => {
  const world = setup(t)
  const file = join(world.dirs.logs, 'bridge.log')
  const logs = following(world)
  await logs.shows(`还没有日志：${file}，等它写出来`)
  await sleep(2 * POLL_MS)
  mkdirSync(world.dirs.logs, { recursive: true })
  writeFileSync(file, '{"first":1}\n')
  await logs.shows('{"first":1}')
  world.events.emit('SIGINT')
  assert.equal(await logs.ended, 0)
  assert.deepEqual(world.printed, [`还没有日志：${file}，等它写出来`, '{"first":1}'])
})

test('one look after the day turned prints what is left of the old log and the new one, without waiting for the next', (t) => {
  const file = join(scratch(t, ''), 'bridge.log')
  writeFileSync(file, '{"old":1}\n')
  const printed: string[] = []
  const follower = new Follower(file, (line) => {
    printed.push(line)
  })
  follower.start()
  atEnd(t, () => {
    follower.stop()
  })
  appendFileSync(file, '{"last of the day":1}\n')
  renameSync(file, `${file}.2026-12-09`)
  writeFileSync(file, '{"new day":1}\n')
  follower.poll()
  assert.deepEqual(printed, ['{"old":1}', '{"last of the day":1}', '{"new day":1}'])
})

test('a follower stopped while it prints reads nothing more', async (t) => {
  const file = join(scratch(t, ''), 'bridge.log')
  writeFileSync(file, '{"only":1}\n')
  const printed: string[] = []
  const follower: Follower = new Follower(file, (line) => {
    printed.push(line)
    follower.stop()
  })
  follower.start()
  atEnd(t, () => {
    follower.stop()
  })
  await sleep(3 * POLL_MS)
  assert.deepEqual(printed, ['{"only":1}'])
})

test('codeOf reads the code of an Error only', () => {
  assert.equal(codeOf(Object.assign(new Error('gone'), { code: 'ENOENT' })), 'ENOENT')
  assert.equal(codeOf(Object.assign(new Error('odd'), { code: 3 })), undefined)
  assert.equal(codeOf(new Error('plain')), undefined)
  assert.equal(codeOf({ code: 'ENOENT' }), undefined)
  assert.equal(codeOf('ENOENT'), undefined)
})

test('logs fails on a log it cannot read, rather than waiting for it', async (t) => {
  const world = setup(t)
  mkdirSync(join(world.dirs.logs, 'bridge.log'), { recursive: true })
  await assert.rejects(runCli(['logs'], world.ports), { code: 'EISDIR' })
})
