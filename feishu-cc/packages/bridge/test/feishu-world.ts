// The `feishu` plugin's world at the host seam (brief seam 1; spec §8.9 "测试"): the bridge started through its one
// entry with plugin roots of the test's choosing, usually with test/fixtures/feishu-plugins/ among them, whose `feishu`
// fixture is the plugin's constructor on fake ports (test/fixtures/keychain.ts, open-api.ts, connections.ts,
// intake.ts); driven by saving config.yaml, by the fake clock and by the admin endpoints, and watched through POST
// /admin/status, the log, the state store and the kernel's explain(). Each world resets the fakes and the fixtures'
// records, which are one per test file, as a module is.

import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseStatus, statusLines } from '../src/cli/cli.ts'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import type { AdminStatus, PluginView } from '../src/host/server.ts'
import { fakeService } from './fake-feishu-service.ts'
import { buttons } from './fixtures/buttons.ts'
import { connections } from './fixtures/connections.ts'
import { watch } from './fixtures/feishu-watch.ts'
import { bound, user } from './fixtures/feishu-user.ts'
import { probe } from './fixtures/intake.ts'
import { keychain } from './fixtures/keychain.ts'
import { openApi } from './fixtures/open-api.ts'
import { power } from './fixtures/power.ts'
import { APP_ID, Exits, FakeClock, fakeEvents, polled, post, scratch, stopAtEnd } from './helpers.ts'

/** The root of the `feishu` fixture. */
export const ROOT = fileURLToPath(new URL('fixtures/feishu-plugins/', import.meta.url))
/** Another fake App ID in the form the configuration takes. */
export const OTHER_APP = 'cli_00000000000000ff'
/** Secrets the tests can look for in the log and the status, where they must never be. */
export const SECRET = 'fake-secret-8e41b7d2'
export const OTHER_SECRET = 'fake-secret-0c93a5f1'

/** The installation's mod token the bridge takes. */
export const MOD_TOKEN = 'mod-token'

/** What a test sets in config.yaml; the rest is as the defaults. */
export interface Settings {
  readonly appId?: string
  /** Whether `plugins.feishu` leaves the plugin on; it does by default. */
  readonly on?: boolean
  /** What `plugins.power` says, when the file has it; by default it does not. */
  readonly power?: boolean
  readonly defaultNew?: boolean
  /** `security.allowlist`, when the file has it; by default it does not, and the list is empty. */
  readonly allowlist?: readonly string[]
  /** `security.dirs`: every directory by default. */
  readonly dirs?: readonly string[]
  /** The lines of the `reminder` section, when the file has it. */
  readonly reminder?: readonly string[]
  /** `new_session.dirs`, when the file has it. */
  readonly newDirs?: readonly string[]
}

function securityLines({ allowlist, dirs = ['/'] }: Settings): string[] {
  const allowed = allowlist === undefined ? [] : [`  allowlist: ${JSON.stringify(allowlist)}`]
  return ['security:', `  dirs: ${JSON.stringify(dirs)}`, ...allowed]
}

function yaml(settings: Settings): string {
  const plugins = [
    ...(settings.on === false ? ['  feishu: false'] : []),
    ...(settings.power === undefined ? [] : [`  power: ${String(settings.power)}`]),
  ]
  const dirs = settings.newDirs === undefined ? [] : ['new_session:', `  dirs: ${JSON.stringify(settings.newDirs)}`]
  return [
    ...securityLines(settings),
    ...(settings.reminder === undefined ? [] : ['reminder:', ...settings.reminder.map((line) => `  ${line}`)]),
    ...dirs,
    'takeover:',
    `  default_new: ${String(settings.defaultNew ?? false)}`,
    ...(plugins.length > 0 ? ['plugins:', ...plugins] : []),
    'feishu:',
    `  app_id: ${settings.appId ?? APP_ID}`,
    '',
  ].join('\n')
}

/**
 * A bridge on the `feishu` fixture, started with `settings`, from the plugin roots `roots`; the fake keychain emptied,
 * and the fake open API, long connections, intake, the fake `feishu` service and the fixtures' records reset for it.
 */
export function world(t: TestContext, settings: Settings, roots = [ROOT]) {
  keychain.empty()
  openApi.reset()
  connections.reset()
  probe.reset()
  watch.reset()
  power.reset()
  buttons.reset()
  user.feishu = undefined
  bound.feishu = undefined
  fakeService.reset()
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const events = fakeEvents()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: roots,
    clock,
    tokens: { mod: MOD_TOKEN, admin: () => 'admin' },
    events,
    exit: new Exits().exit,
  }
  const configFile = join(options.dirs.config, 'config.yaml')
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(configFile, yaml(settings))
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const logFile = join(options.dirs.logs, 'bridge.log')
  let bridge: Bridge | undefined
  const started = (): Bridge => {
    assert.ok(bridge, 'started')
    return bridge
  }
  const status = async (): Promise<AdminStatus> => {
    const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
    assert.equal(reply.status, 200)
    const parsed: unknown = JSON.parse(reply.body)
    assert.ok(isStatus(parsed), reply.body)
    return parsed
  }
  const view = async (): Promise<PluginView | undefined> => (await status()).plugins.find((p) => p.name === 'feishu')
  const store = storeFile(options.dirs.state)
  return {
    logFile,
    configFile,
    /** The state store's file, which a test may open beside the bridge. */
    store,
    clock,
    /** The bridge's socket. */
    socket: runFiles(options.dirs.state).socket,
    /** The `feishu` plugin's cache directory, as the host names it: `<cache root>/feishu`. */
    cacheDir: join(options.dirs.cache, 'feishu'),
    status,
    view,
    /** POST `path` of the admin endpoints with `body` as JSON; the answer, parsed once it is 200. */
    admin: async (path: string, body: unknown): Promise<unknown> => {
      const reply = await post(runFiles(options.dirs.state).socket, path, 'admin', 'POST', JSON.stringify(body))
      assert.equal(reply.status, 200, reply.body)
      const parsed: unknown = JSON.parse(reply.body)
      return parsed
    },
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      await made.idle()
      return made
    },
    /** Saves `next`, has the poll find it (helpers.ts, polled), lets the debounce run out, and waits for the reload. */
    reload: async (next: Settings): Promise<void> => {
      writeFileSync(configFile, yaml(next))
      polled(clock, logFile)
      clock.advance(DEBOUNCE_MS)
      await started().idle()
    },
    /** Moves the clock `ms` on and waits until what that queued has run. */
    walk: async (ms: number): Promise<void> => {
      clock.advance(ms)
      await started().idle()
    },
    explain: () => {
      const { kernel } = started()
      assert.ok(kernel, 'the bridge has a kernel')
      return kernel.explain()
    },
    /** What the `feishu` plugin's store holds, by key, the values parsed; read through a connection of the test's own. */
    stored: (): Map<string, unknown> => {
      const db = new DatabaseSync(store, { readOnly: true })
      try {
        const rows = db.prepare("SELECT key, value FROM plugin_kv WHERE plugin = 'feishu'").all()
        return new Map(rows.map((row) => [String(row['key']), JSON.parse(String(row['value'])) as unknown]))
      } finally {
        db.close()
      }
    },
    /** The state of the `feishu` plugin in the kernel; undefined while the kernel has no record of it. */
    state: (): string | undefined =>
      started()
        .kernel?.explain()
        .plugins.find((p) => p.name === 'feishu')?.state,
    /** The events and messages of the recent problems. */
    notices: async (): Promise<string[][]> =>
      (await status()).problems.map((problem) => [problem.event, problem.message]),
    statusText: async (): Promise<string[]> => {
      const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
      return statusLines(parseStatus(reply.body))
    },
  }
}

function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'plugins', 'problems'].every((key) => key in value)
}
