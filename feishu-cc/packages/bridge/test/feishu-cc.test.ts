// The command line end to end: the entry script run as a process of its own, executed directly so that its first line
// is what gives node the dreamux-source condition (test/entry.ts). HOME points at a temporary directory, so the paths
// of spec §3.3 all fall inside it: under /tmp when the system's is too long for the socket path there (helpers.ts,
// scratch). `pair` against a bridge is in feishu-cc-pair.test.ts.

import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import manifest from '../package.json' with { type: 'json' }
import { NOT_RUNNING, NOT_RUNNING_STATUS } from '../src/cli/admin.ts'
import { ALREADY_RUNNING, STALLED } from '../src/cli/cli.ts'
import { MIGRATIONS } from '../src/core/migrations.ts'
import { LOG_FILE } from '../src/host/log.ts'
import { homeDirs, runFiles, storeFile } from '../src/host/paths.ts'
import { type Child, ENTRY, feishuCc, start } from './entry.ts'
import { logLines, scratch, until, VALID_CONFIG, writeConfig } from './helpers.ts'
import { PRINTED } from './pair-world.ts'

/** `feishu-cc run`, once it says it started, with `config` as its configuration: by default one that validates. */
async function running(t: TestContext, home: string, config = VALID_CONFIG): Promise<Child> {
  writeConfig(homeDirs(home).config, config)
  const child = start(t, home, ENTRY, ['run'])
  await until(() => child.output().includes('桥接程序已启动') || child.process.exitCode !== null, 15_000)
  assert.match(child.output(), /桥接程序已启动，进程号 \d+/)
  return child
}

function mode(path: string): number {
  return statSync(path).mode & 0o777
}

test('feishu-cc run starts from its entry script, with socket, admin token and bridge.pid in a 0700 run/', async (t) => {
  const home = scratch(t)
  const files = runFiles(homeDirs(home).state)
  const bridge = await running(t, home)
  assert.equal(mode(files.dir), 0o700)
  assert.ok(statSync(files.socket).isSocket())
  assert.equal(mode(files.socket), 0o600)
  assert.equal(mode(files.token), 0o600)
  assert.equal(readFileSync(files.pid, 'utf8'), `${String(bridge.process.pid)}\n`)
  const status = await feishuCc(t, home, 'status')
  assert.equal(status.code, 0)
  const lines = status.output.trimEnd().split('\n')
  assert.deepEqual(lines.slice(0, 3), [
    '桥接程序在运行',
    `版本：${manifest.version}`,
    `进程号：${String(bridge.process.pid)}`,
  ])
  assert.match(lines[3] ?? '', /^启动时间：\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  assert.deepEqual(
    lines.slice(-4),
    ['插件：', '  core：active', '  claude-code：active', '    连着 0 个 Claude Code 进程'],
    'src/plugins/feishu is there, and turned off',
  )
  const log = logLines(join(homeDirs(home).logs, 'bridge.log'))
  assert.deepEqual(
    log.filter((l) => l['level'] !== 'debug').map((l) => [l['level'], l['plugin'], l['event']]),
    [
      ['info', null, 'config.loaded'],
      ['info', null, 'core.adapter-changed'],
      ['info', null, 'bridge.started'],
    ],
  )
  bridge.process.kill('SIGTERM')
  assert.deepEqual(await bridge.ended, { code: 0, signal: null })
  for (const file of [files.socket, files.token, files.pid]) assert.equal(existsSync(file), false, file)
  assert.deepEqual(await feishuCc(t, home, 'status'), { code: NOT_RUNNING_STATUS, output: `${NOT_RUNNING}\n` })
})

test('a second feishu-cc run exits 0 saying one is running, and the first keeps answering', async (t) => {
  const home = scratch(t)
  const bridge = await running(t, home)
  assert.deepEqual(await feishuCc(t, home, 'run'), { code: 0, output: `${ALREADY_RUNNING}\n` })
  const status = await feishuCc(t, home, 'status')
  assert.equal(status.code, 0)
  assert.ok(status.output.includes(`进程号：${String(bridge.process.pid)}`))
  bridge.process.kill('SIGINT')
  assert.deepEqual(await bridge.ended, { code: 0, signal: null })
})

test('after the bridge is killed with SIGKILL, status says it is not running, and a new run takes the lock', async (t) => {
  const home = scratch(t)
  const files = runFiles(homeDirs(home).state)
  const first = await running(t, home)
  first.process.kill('SIGKILL')
  assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' })
  assert.ok(statSync(files.socket).isSocket(), 'the killed bridge left its socket file')
  assert.ok(existsSync(files.token), 'and its admin token')
  assert.deepEqual(await feishuCc(t, home, 'status'), { code: NOT_RUNNING_STATUS, output: `${NOT_RUNNING}\n` })
  const second = await running(t, home)
  const status = await feishuCc(t, home, 'status')
  assert.equal(status.code, 0)
  assert.ok(status.output.includes(`进程号：${String(second.process.pid)}`), 'the new bridge made the socket anew')
  second.process.kill('SIGTERM')
  assert.deepEqual(await second.ended, { code: 0, signal: null })
})

test('feishu-cc hook permission-request with nothing it can read, and no bridge, says nothing and ends with 0; another hook ends with 1', async (t) => {
  const home = scratch(t)
  assert.deepEqual(await feishuCc(t, home, 'hook', 'permission-request'), { code: 0, output: '' })
  assert.deepEqual(await feishuCc(t, home, 'hook', 'other'), { code: 1, output: '' })
})

test('only run imports the kernel: without the dreamux-source condition status, pair and logs work and run cannot start', async (t) => {
  const home = scratch(t)
  const status = start(t, home, process.execPath, [ENTRY, 'status'])
  assert.deepEqual(await status.ended, { code: NOT_RUNNING_STATUS, signal: null })
  assert.equal(status.output(), `${NOT_RUNNING}\n`)
  const pair = start(t, home, process.execPath, [ENTRY, 'pair'])
  assert.deepEqual(await pair.ended, { code: 3, signal: null })
  assert.equal(pair.output(), `${PRINTED.notRunning.join('\n')}\n`)
  const logs = start(t, home, process.execPath, [ENTRY, 'logs'])
  await until(() => logs.output().includes('还没有日志') || logs.process.exitCode !== null, 15_000)
  logs.process.kill('SIGTERM')
  assert.deepEqual(await logs.ended, { code: 0, signal: null })
  assert.equal(logs.output(), `还没有日志：${join(homeDirs(home).logs, LOG_FILE)}，等它写出来\n`)
  const run = start(t, home, process.execPath, [ENTRY, 'run'])
  // Bounded: with a packages/kernel/dist built (the kernel's tarball test leaves one), the kernel resolves without the
  // condition and run starts for real; it would then never end. atEnd kills it.
  await until(() => run.process.exitCode !== null || run.output().includes('桥接程序已启动'), 15_000)
  assert.notEqual(
    run.process.exitCode,
    null,
    `run started without the condition, so the kernel resolved without it: is there a packages/kernel/dist? ${run.output()}`,
  )
  assert.notEqual(run.process.exitCode, 0)
  assert.match(run.output(), /ERR_MODULE_NOT_FOUND/)
  assert.match(run.output(), /@excitedjs\/dreamux-kernel/)
})

test('with a state store newer than the code, feishu-cc status says the bridge is stalled and why', async (t) => {
  const home = scratch(t)
  const { state } = homeDirs(home)
  mkdirSync(state, { recursive: true })
  const db = new DatabaseSync(storeFile(state))
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA user_version = ${String(MIGRATIONS.length + 1000)}`)
  db.close()
  const bridge = await running(t, home)
  const status = await feishuCc(t, home, 'status')
  assert.equal(status.code, 0)
  const [head, reason] = status.output.split('\n')
  assert.equal(head, STALLED)
  assert.ok(
    reason?.startsWith(
      `原因：状态库是更新的版本写的：${storeFile(state)} 的结构版本是 ${String(MIGRATIONS.length + 1000)}`,
    ),
    reason,
  )
  bridge.process.kill('SIGTERM')
  assert.deepEqual(await bridge.ended, { code: 0, signal: null })
})

test('with a configuration that does not validate, feishu-cc status says the bridge is stalled and why', async (t) => {
  const home = scratch(t)
  const bridge = await running(t, home, '{}\n')
  const status = await feishuCc(t, home, 'status')
  assert.equal(status.code, 0)
  assert.deepEqual(status.output.split('\n').slice(0, 2), [STALLED, '原因：配置文件无效：配置文件是空的，没有任何键'])
  bridge.process.kill('SIGTERM')
  assert.deepEqual(await bridge.ended, { code: 0, signal: null })
})

test('feishu-cc logs, with no bridge running, prints the log there is and follows what is written after; SIGTERM ends it', async (t) => {
  const home = scratch(t)
  const { logs } = homeDirs(home)
  const file = join(logs, LOG_FILE)
  mkdirSync(logs, { recursive: true })
  writeFileSync(file, '{"event":"one"}\n{"event":"two"}\n')
  const follower = start(t, home, ENTRY, ['logs'])
  await until(() => follower.output().includes('"two"'), 15_000)
  appendFileSync(file, '{"event":"three"}\n')
  await until(() => follower.output().includes('"three"'), 15_000)
  follower.process.kill('SIGTERM')
  assert.deepEqual(await follower.ended, { code: 0, signal: null })
  assert.equal(follower.output(), '{"event":"one"}\n{"event":"two"}\n{"event":"three"}\n')
})
