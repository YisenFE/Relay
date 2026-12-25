// The config service at the host seam (ticket 39; spec §4.3 `config`, §16.1 "写回"): the bridge started through its one
// entry on a real config.yaml in a temporary directory, its plugin root pointed at test/fixtures/config-plugins/. The
// `updater` fixture calls config.update and config.get through ctx.use inside its `local.endpoint` handlers, which the
// test reaches over the socket; `reader` reads `security`, so a reload that changes it gives it a new object; `early`
// calls config.update from its setup(). The clock is fake: the watch's debounce runs out only when a test moves it, so
// a reload that happens without that is the one config.update queued itself.

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { CHANGE_INVALID, CURRENT_INVALID } from '../src/host/config-file.ts'
import { UPDATE_IN_TRANSACTION } from '../src/core/config-service.ts'
import { runFiles } from '../src/host/paths.ts'
import { APP_ID, Exits, FakeClock, fakeEvents, logLines, post, reread, scratch, stopAtEnd } from './helpers.ts'

const ROOT = fileURLToPath(new URL('fixtures/config-plugins/', import.meta.url))
const ALL = ['early', 'reader', 'updater']
const MOD = 'mod-token'
const START = Date.UTC(2026, 11, 9, 8, 0, 0)

/** config.yaml with comments, the plugins of `on` on and the others off, and `allowlist`. */
function yaml(on: readonly string[], allowlist: readonly string[] = ['ou_old']): string {
  const off = ALL.filter((name) => !on.includes(name))
  return [
    '# feishu-cc, written by hand',
    'takeover:',
    '  default_new: false # new sessions are not taken over',
    'security:',
    '  # who may talk to the bridge',
    '  allowlist:',
    ...allowlist.map((sender) => `    - ${sender}`),
    ...(off.length === 0 ? [] : ['plugins:', ...off.map((name) => `  ${name}: false`)]),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

function world(t: TestContext, text: string) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock(START)
  const events = fakeEvents()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [ROOT],
    clock,
    tokens: { mod: MOD, admin: () => 'admin' },
    events,
    exit: new Exits().exit,
  }
  const file = join(options.dirs.config, 'config.yaml')
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(file, text)
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const socket = runFiles(options.dirs.state).socket
  const logFile = join(options.dirs.logs, 'bridge.log')
  const count = (event: string): number => logLines(logFile).filter((line) => line['event'] === event).length
  let bridge: Bridge | undefined
  const started = (): Bridge => {
    assert.ok(bridge, 'started')
    return bridge
  }
  /** Asks the updater at `path` with `body`; the answer's body, parsed. */
  const ask = async (path: string, body: unknown = {}): Promise<unknown> => {
    const reply = await post(socket, path, MOD, 'POST', JSON.stringify(body))
    assert.equal(reply.status, 200, reply.body)
    const parsed: unknown = JSON.parse(reply.body)
    return parsed
  }
  return {
    clock,
    file,
    logFile,
    count,
    ask,
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      await made.idle()
      return made
    },
    /** What `plugin` wrote to its store, by key; through the bridge's own connection. */
    rows: (plugin: string): Map<string, unknown> => {
      const found = started().store?.prepare('SELECT key, value FROM plugin_kv WHERE plugin = ?').all(plugin) ?? []
      return new Map(found.map((row) => [String(row['key']), parsedValue(String(row['value']))]))
    },
  }
}

function parsedValue(text: string): unknown {
  return JSON.parse(text)
}

test('config.update writes the file keeping comments and order, queues a reload itself and returns before it; the echo queues none', async (t) => {
  const w = world(t, yaml(['updater', 'reader']))
  const bridge = await w.start()
  assert.equal(w.rows('reader').get('setups'), 1)
  assert.equal(w.count('config.loaded'), 1)
  w.clock.advance(1000)
  // A directory event of the file written before the watch, should one come, has run out by now.
  const unchanged = w.count('config.unchanged')
  const answer = await w.ask('/config/update', { path: ['security', 'allowlist'], value: ['ou_new'] })
  assert.deepEqual(answer, {
    result: { ok: true },
    inEffect: { allowlist: ['ou_old'], defaultNew: false },
  })
  const written = readFileSync(w.file, 'utf8')
  assert.equal(written, yaml(['updater', 'reader'], ['ou_new']))
  await bridge.idle()
  assert.equal(w.count('config.unchanged'), unchanged, 'the debounce never ran out: the watch read nothing')
  assert.deepEqual(await w.ask('/config/get'), { allowlist: ['ou_new'], defaultNew: false })
  assert.equal(w.rows('reader').get('setups'), 2, 'the reader of security got a new object')
  assert.deepEqual(w.rows('reader').get('allowlist'), ['ou_new'])
  assert.equal(bridge.status().config.loadedAt, new Date(START + 1000).toISOString())
  assert.equal(w.count('config.loaded'), 2, 'the start and the write-back')
  // The watch sees the rename; its read hashes the same as what was written, and queues no second reload. That read is
  // made here through the poll (helpers.ts, reread): the watch's events come late or not at all under load (ticket 50).
  reread(w.clock, w.file, w.logFile)
  await bridge.idle()
  assert.equal(w.count('config.unchanged'), unchanged + 1, 'read once, and found as written')
  assert.equal(w.count('config.loaded'), 2)
  assert.equal(w.rows('reader').get('setups'), 2)
  assert.equal(bridge.status().config.loadedAt, new Date(START + 1000).toISOString())
})

test('config.update refuses while config.yaml does not validate, and leaves it as the user left it', async (t) => {
  const w = world(t, yaml(['updater']))
  await w.start()
  const unfinished = 'security:\n  allowlist: 5\n'
  writeFileSync(w.file, unfinished)
  const answer = await w.ask('/config/update', { path: ['takeover', 'default_new'], value: true })
  assert.deepEqual(answer, {
    result: { ok: false, reason: CURRENT_INVALID },
    inEffect: { allowlist: ['ou_old'], defaultNew: false },
  })
  assert.equal(readFileSync(w.file, 'utf8'), unfinished)
  assert.equal(w.count('config.written'), 0)
})

test('config.update refuses a change the configuration does not take, or that cannot be made, and leaves the file', async (t) => {
  const w = world(t, yaml(['updater']))
  const bridge = await w.start()
  const original = readFileSync(w.file, 'utf8')
  const refused = async (body: unknown, reason: RegExp): Promise<void> => {
    const answer = await w.ask('/config/update', body)
    assert.ok(typeof answer === 'object' && answer !== null)
    const result: unknown = Reflect.get(answer, 'result')
    assert.ok(typeof result === 'object' && result !== null)
    assert.equal(Reflect.get(result, 'ok'), false)
    assert.match(String(Reflect.get(result, 'reason')), reason)
    assert.equal(readFileSync(w.file, 'utf8'), original)
  }
  await refused({ path: ['security', 'allowlist'], value: 42 }, new RegExp(`^${CHANGE_INVALID}：security.allowlist`))
  await refused({ path: ['takeover', 'default_new'], value: 'yes' }, new RegExp(`^${CHANGE_INVALID}：takeover`))
  await refused(
    { path: ['takeover', 'default_new', 'deeper'], value: true },
    new RegExp(`^${CHANGE_INVALID}：takeover.default_new.deeper 写不进去`),
  )
  await refused({ path: [], value: true }, new RegExp(`^${CHANGE_INVALID}：改动没有指明键`))
  assert.equal(w.count('config.written'), 0)
  await bridge.idle()
  assert.equal(w.count('config.loaded'), 1, 'no reload')
  assert.deepEqual(await w.ask('/config/get'), { allowlist: ['ou_old'], defaultNew: false })
})

test('config.update removes a key given no value, and removing one that is not there changes nothing', async (t) => {
  const w = world(t, yaml(['updater']))
  const bridge = await w.start()
  const original = readFileSync(w.file, 'utf8')
  assert.deepEqual(await w.ask('/config/update', { path: ['log', 'include_content'] }), {
    result: { ok: true },
    inEffect: { allowlist: ['ou_old'], defaultNew: false },
  })
  assert.equal(readFileSync(w.file, 'utf8'), original, 'nothing to remove')
  assert.deepEqual(await w.ask('/config/update', { path: ['security', 'allowlist'] }), {
    result: { ok: true },
    inEffect: { allowlist: ['ou_old'], defaultNew: false },
  })
  assert.doesNotMatch(readFileSync(w.file, 'utf8'), /allowlist/)
  await bridge.idle()
  assert.deepEqual(await w.ask('/config/get'), { allowlist: [], defaultNew: false }, 'the default once reloaded')
})

test('config.update inside the core transaction is refused, and the file stays', async (t) => {
  const w = world(t, yaml(['updater']))
  await w.start()
  const original = readFileSync(w.file, 'utf8')
  const answer = await w.ask('/config/update-in-transaction', { path: ['takeover', 'default_new'], value: true })
  assert.deepEqual(answer, { result: { ok: false, reason: UPDATE_IN_TRANSACTION } })
  assert.equal(readFileSync(w.file, 'utf8'), original)
})

test('config.update from a setup() writes the file and its reload runs after the operation that activated the plugin', async (t) => {
  const w = world(t, yaml(['updater', 'early']))
  const bridge = await w.start()
  assert.deepEqual(w.rows('early').get('result'), { ok: true })
  assert.match(readFileSync(w.file, 'utf8'), /default_new: true # new sessions are not taken over/)
  await bridge.idle()
  assert.deepEqual(await w.ask('/config/get'), { allowlist: ['ou_old'], defaultNew: true })
  assert.equal(w.count('config.loaded'), 2)
  assert.equal(w.count('host.fault'), 0)
})
