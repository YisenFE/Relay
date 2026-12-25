import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, type Facts, shouldActivate } from '../src/boot.ts'
import type { InstallConfig } from '../src/install.ts'
import { STATUS } from '../src/status.ts'
import { MOD_VERSION } from '../src/version.ts'
import { FakeBridge, FakeClock, FakeHost } from './fakes.ts'

const CONFIG: InstallConfig = {
  socketPath: '/u/.local/state/feishu-cc/run/bridge.sock',
  token: 'tok',
  configDir: '/u/.claude',
}

const FACTS: Facts = {
  instanceId: 'i-1',
  loadedAt: 1_700_000_000_000,
  sessionId: 's-1',
  transcriptPath: '/u/.claude/projects/-w/s-1.jsonl',
  cwd: '/w',
  pid: '99',
  startedAt: 1_699_999_999_000,
  enteredNow: true,
  jobDir: '/u/.claude/jobs/abcd1234',
  configDirEnv: undefined,
  claudeVersion: '2.1.337',
}

test('the mod works in an interactive terminal session, background sessions included, and nowhere else', () => {
  assert.equal(shouldActivate({ surface: 'terminal', isInteractive: true }), true)
  assert.equal(shouldActivate({ surface: 'terminal', isInteractive: false }), false)
  assert.equal(shouldActivate({ surface: null, isInteractive: false }), false, 'claude -p')
  assert.equal(shouldActivate({ surface: null, isInteractive: true }), false)
  assert.equal(shouldActivate({ surface: 'vscode', isInteractive: true }), false)
  assert.equal(shouldActivate({ surface: 'desktop', isInteractive: true }), false)
})

test('an installed mod registers the session over the configured socket', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  const sockets: string[] = []
  const instance = boot(host, CONFIG, (socketPath) => (sockets.push(socketPath), bridge.transport), FACTS)
  assert.ok(instance)
  assert.equal(instance.sessionId, 's-1')
  await clock.advance(0)
  assert.deepEqual(bridge.seen, [], 'nothing goes until the hooks module starts it')
  instance.start()
  await clock.advance(0)
  assert.deepEqual(sockets, [CONFIG.socketPath])
  const registered = bridge.of('register')[0]?.body
  assert.ok(registered)
  assert.deepEqual(registered.launch, { kind: 'background', jobId: 'abcd1234' })
  assert.equal(registered.configDir, '/u/.claude')
  assert.equal(registered.configDirEnv, null)
  assert.equal(registered.pid, 99)
  assert.equal(registered.modVersion, MOD_VERSION)
  assert.equal(bridge.headers[0]?.['authorization'], 'Bearer tok')
})

test('the CLAUDE_CONFIG_DIR the process has is passed on as it is', async () => {
  const clock = new FakeClock()
  const bridge = new FakeBridge()
  boot(new FakeHost(clock), CONFIG, () => bridge.transport, { ...FACTS, configDirEnv: '/u/.claude' })?.start()
  boot(new FakeHost(clock), CONFIG, () => bridge.transport, { ...FACTS, configDirEnv: '' })?.start()
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('register').map((seen) => seen.body.configDirEnv),
    ['/u/.claude', ''],
    'set but empty is not unset',
  )
})

test('without an installation the mod only says so', () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  assert.equal(
    boot(host, undefined, () => assert.fail('no transport'), FACTS),
    undefined,
  )
  assert.deepEqual(host.statuses, [STATUS.notInstalled])
  assert.deepEqual(clock.timers, [])
})

test('a mod installed for another configuration directory stays out of the session', () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const facts = { ...FACTS, transcriptPath: '/u/.claude-work/projects/-w/s-1.jsonl' }
  assert.equal(
    boot(host, CONFIG, () => assert.fail('no transport'), facts),
    undefined,
  )
  assert.deepEqual(host.statuses, [STATUS.wrongConfigDir])
})

test('without a readable process id the mod stays out of the session', () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  assert.equal(
    boot(host, CONFIG, () => assert.fail('no transport'), { ...FACTS, pid: undefined }),
    undefined,
  )
  assert.deepEqual(host.statuses, [STATUS.noProcessId])
})
