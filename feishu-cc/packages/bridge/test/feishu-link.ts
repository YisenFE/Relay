// What the tests of the `feishu` plugin's long connection share (feishu-connection.test.ts, ticket 24; feishu-wake.test.ts,
// ticket 25): the world of feishu-world.ts with the plugins of test/fixtures/feishu-link-plugins/, the watcher of
// feishu.connection and the sidecar, and the ways the tests look at the connection: what the SDK says, the status line
// under the plugin, the events the probe intake was handed, and the lines of the connection's changes in the log.

import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import type { FeishuEvent } from '../src/plugins/feishu/plugin.ts'
import { ROOT, SECRET, world } from './feishu-world.ts'
import type { FakeConnection } from './fixtures/connections.ts'
import { PROBE, probe } from './fixtures/intake.ts'
import { keychain } from './fixtures/keychain.ts'
import { APP_ID, logLines } from './helpers.ts'

/** The root of the watcher, which subscribes to feishu.connection, and of the sidecar, which reads the feishu section. */
export const LINK_ROOT = fileURLToPath(new URL('fixtures/feishu-link-plugins/', import.meta.url))

/** What the long connection says the SDK gave up with: the reconnects ran out. */
export const EXHAUSTED = { message: 'WebSocket reconnect exhausted after 1 attempts' }
/** What it says when the endpoint answers system busy, an error code that is no refusal of the credentials. */
export const BUSY = { message: 'pullConnectConfig failed: code=1, msg=system busy', code: 1 }

/** The world of feishu-world.ts. */
export type World = ReturnType<typeof world>

/**
 * A bridge on the `feishu` fixture, the watcher, the sidecar and the plugins of the roots `more`, with the secret of
 * APP_ID in the keychain.
 */
export function linked(
  t: Parameters<typeof world>[0],
  settings: Parameters<typeof world>[1] = {},
  more: readonly string[] = [],
): World {
  const w = world(t, settings, [ROOT, LINK_ROOT, ...more])
  keychain.put(APP_ID, SECRET)
  return w
}

/** Lets what the fakes set going run: the calls of feishu.connection and what they settle. */
export function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
}

/** The status line under the `feishu` plugin's line in feishu-cc status, or undefined when there is none. */
export async function reportLine(w: World): Promise<string | undefined> {
  const text = await w.statusText()
  const at = text.findIndex((line) => line.startsWith('  feishu：'))
  assert.ok(at >= 0, text.join('\n'))
  const next = text[at + 1]
  return next?.startsWith('    ') === true ? next.trim() : undefined
}

export function iso(at: number): string {
  return new Date(at).toISOString()
}

// The status line gives its moments as the time of day in the machine's time zone (spec §8.1 "连接状态"): the tests that
// import this module run on Paris time, UTC+1 in December (the fake clock starts on 2026-12-09), whatever zone the
// machine is in, as the tests of `feishu-cc pair` do.
process.env['TZ'] = 'Europe/Paris'

/** `at` as the status line gives a moment: the time of day on Paris time, worked out apart from the code under test. */
export function paris(at: number): string {
  return new Date(at + 3_600_000).toISOString().slice(11, 19)
}

/** Hands over an event of the probe's type, carrying `id`, and resolves with what came of it: 'handed', or the error. */
export function handOver(connection: FakeConnection, id: string): Promise<unknown> {
  return connection.deliver(PROBE, { event_id: id }).then(
    () => 'handed',
    (error: unknown) => error,
  )
}

/** The events the probe was handed: through which generation, with which moment. */
export function handed(): [string, number, FeishuEvent][] {
  return probe.handed.map(({ appId, connectedAt, event }) => [appId, connectedAt, event])
}

/** The lines of the `feishu` plugin's connection changes in the log: level, then the facts. */
export function changeLines(logFile: string): [unknown, unknown][] {
  return logLines(logFile)
    .filter((line) => line['plugin'] === 'feishu' && line['event'] === 'connection.changed')
    .map((line) => [line['level'], line['detail']])
}
