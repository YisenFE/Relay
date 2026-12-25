// The admin endpoint POST /admin/pair at the host seam (M5 ticket 21; spec §7.2, §16.3 "配对", §3.4 "停工状态"): the
// bridge started through its one entry on a real config.yaml in a temporary directory, its plugin root pointed at
// test/fixtures/pair-plugins/, whose `claimer` hands the test the core's `inbound` service, so that a message goes into
// claim as the Feishu plugin hands one in (test/pair-world.ts, test/fixtures/claimer.ts). The endpoint is asked over
// the socket. The command that asks it, `feishu-cc pair`, is tested in cli-pair.test.ts and feishu-cc-pair.test.ts.

import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { MIGRATIONS } from '../src/core/migrations.ts'
import { PAIR_CODE_MS, PAIR_TRIES } from '../src/core/pairing.ts'
import {
  Bridge,
  type BridgeOptions,
  PAIR_CONFIG_INVALID,
  PAIR_NO_FEISHU,
  PAIR_STALLED,
  startBridge,
} from '../src/host/bridge.ts'
import { CURRENT_INVALID } from '../src/host/config-file.ts'
import { RETRY_MS } from '../src/host/fault.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import { claimer } from './fixtures/claimer.ts'
import { BROKE, CONNECTED, pairFeishu } from './fixtures/pair-feishu.ts'
import { Exits, FakeClock, fakeEvents, logLines, post, scratch, stopAtEnd } from './helpers.ts'
import {
  DROPPED,
  FEISHU_OFF,
  inbound,
  message,
  NEW,
  notCode,
  OLD,
  PAIR_ROOT,
  PAIR_START as START,
  pairConfig as yaml,
  UNPAIRABLE as INVALID,
} from './pair-world.ts'

const ADMIN = 'admin-token'
const MOD = 'mod-token'

function world(t: TestContext, text = yaml([OLD])) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock(START)
  const events = fakeEvents()
  const exits = new Exits()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [PAIR_ROOT],
    clock,
    tokens: { mod: MOD, admin: () => ADMIN },
    events,
    exit: exits.exit,
  }
  const file = join(options.dirs.config, 'config.yaml')
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(file, text)
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const socket = runFiles(options.dirs.state).socket
  const logFile = join(options.dirs.logs, 'bridge.log')
  claimer.inbound = undefined
  pairFeishu.reset()
  return {
    clock,
    file,
    /**
     * Has the stand-in for `feishu` throw from its timer, and hands that to the bridge as an uncaught exception; then,
     * unless `bridge` is left out, waits for the bridge to be idle.
     */
    broken: async (bridge?: Bridge): Promise<void> => {
      pairFeishu.breaker?.()
      let thrown: unknown
      try {
        clock.advance(0)
      } catch (error) {
        thrown = error
      }
      assert.ok(thrown instanceof Error && thrown.message === BROKE, String(thrown))
      events.emit('uncaughtException', thrown)
      await bridge?.idle()
    },
    store: storeFile(options.dirs.state),
    /** The log's lines of `event`. */
    lines: (event: string) => logLines(logFile).filter((line) => line['event'] === event),
    logText: () => readFileSync(logFile, 'utf8'),
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      await made.idle()
      return made
    },
    stop: async (): Promise<void> => {
      const exit = exits.next()
      events.emit('SIGTERM')
      assert.equal(await exit, 0)
    },
    /** POST /admin/pair with `body`; the answer, parsed once it is 200. */
    pair: async (body: unknown): Promise<unknown> => {
      const reply = await post(socket, '/admin/pair', ADMIN, 'POST', JSON.stringify(body))
      assert.equal(reply.status, 200, reply.body)
      const parsed: unknown = JSON.parse(reply.body)
      return parsed
    },
    /** POST (or `method`) /admin/pair with `body` as it is, and `token` (null: none): the status and body. */
    raw: async (body: string, token: string | null = ADMIN, method = 'POST') => {
      const reply = await post(socket, '/admin/pair', token ?? undefined, method, body)
      return [reply.status, reply.body]
    },
  }
}

/** A new code, asserting it was issued; its six digits. */
async function issued(w: ReturnType<typeof world>): Promise<string> {
  const answer = await w.pair({ op: 'issue' })
  assert.ok(typeof answer === 'object' && answer !== null && 'code' in answer && typeof answer.code === 'string')
  return answer.code
}

test('POST /admin/pair issues a code: six digits, expiring in 10 minutes, logged without the code; another makes it gone', async (t) => {
  const w = world(t)
  await w.start()
  const answer = await w.pair({ op: 'issue' })
  assert.ok(typeof answer === 'object' && answer !== null && 'code' in answer && typeof answer.code === 'string')
  const { code } = answer
  assert.match(code, /^[0-9]{6}$/)
  assert.deepEqual(answer, {
    outcome: 'issued',
    code,
    expiresAt: new Date(START + PAIR_CODE_MS).toISOString(),
    connection: null,
  })
  assert.deepEqual(
    w.lines('pair.issued').map((line) => [line['level'], line['detail']]),
    [['info', { expiresAt: new Date(START + PAIR_CODE_MS).toISOString() }]],
  )
  assert.ok(!w.logText().includes(`"${code}"`), 'the code is in no line of the log')
  assert.deepEqual(await w.pair({ op: 'ask', code }), { state: 'waiting' })
  let next = await issued(w)
  while (next === code) next = await issued(w)
  assert.deepEqual(await w.pair({ op: 'ask', code }), { state: 'gone' })
  assert.deepEqual(await inbound().claim(message(w.clock, 'om_old_code', NEW, code)), { outcome: 'refused' })
  assert.deepEqual(await w.pair({ op: 'ask', code: next }), { state: 'waiting' })
})

test('the code from a stranger pairs: config.yaml holds that open_id alone, its comments and other sections as they were; the configuration in effect follows', async (t) => {
  const w = world(t)
  const bridge = await w.start()
  assert.equal(bridge.status().config.loadedAt, new Date(START).toISOString())
  assert.deepEqual(bridge.builtWith('claimer'), { security: { allowlist: [OLD], dirs: [] } })
  const code = await issued(w)
  w.clock.advance(1000)
  const sent = message(w.clock, 'om_code', NEW, code)
  assert.deepEqual(await inbound().claim(sent), { outcome: 'paired' })
  assert.equal(readFileSync(w.file, 'utf8'), yaml([NEW]))
  assert.deepEqual(await w.pair({ op: 'ask', code }), { state: 'paired', openId: NEW })
  assert.deepEqual(
    w.lines('pair.paired').map((line) => line['detail']),
    [{ key: 'om_code', sender: NEW }],
  )
  await bridge.idle()
  assert.deepEqual(
    bridge.builtWith('claimer'),
    { security: { allowlist: [NEW], dirs: [] } },
    'a new object for the new allowlist',
  )
  assert.equal(bridge.status().config.loadedAt, new Date(START + 1000).toISOString(), 'the one written then')
  assert.deepEqual(await inbound().claim(sent), { outcome: 'seen', state: 'handled' }, 'Feishu sending it again')
  const next = message(w.clock, 'om_next', NEW, 'hello')
  assert.deepEqual(await inbound().claim(next), { outcome: 'first', state: 'awaiting_pick' })
  assert.deepEqual(await inbound().claim(message(w.clock, 'om_gone', OLD, 'hi')), { outcome: 'refused' })
})

test('config.yaml broken as the code comes: pair-failed, why logged; the file as it was; asked, failed and why; the message again refused', async (t) => {
  const w = world(t)
  const bridge = await w.start()
  const code = await issued(w)
  writeFileSync(w.file, INVALID)
  const sent = message(w.clock, 'om_code', NEW, code)
  assert.deepEqual(await inbound().claim(sent), { outcome: 'pair-failed', reason: CURRENT_INVALID })
  assert.deepEqual(
    w.lines('pair.failed').map((line) => [line['level'], line['detail']]),
    [['error', { key: 'om_code', sender: NEW, reason: CURRENT_INVALID }]],
  )
  assert.equal(readFileSync(w.file, 'utf8'), INVALID)
  assert.deepEqual(await w.pair({ op: 'ask', code }), { state: 'failed', reason: CURRENT_INVALID })
  await bridge.idle()
  assert.deepEqual(bridge.builtWith('claimer'), { security: { allowlist: [OLD], dirs: [] } })
  assert.deepEqual(await inbound().claim(sent), { outcome: 'refused' })
  assert.deepEqual(bridge.status().queue?.handled, 1, 'the one row, handled')
})

test('a code asked about: exhausted after five tries, expired after 10 minutes, gone when it is not the code or after a restart', async (t) => {
  const w = world(t)
  await w.start()
  const tried = await issued(w)
  for (let n = 1; n <= PAIR_TRIES; n++) {
    const sent = message(w.clock, `om_try_${String(n)}`, NEW, notCode(tried, n))
    assert.deepEqual(await inbound().claim(sent), { outcome: 'refused' })
  }
  assert.deepEqual(await w.pair({ op: 'ask', code: tried }), { state: 'exhausted' })
  const expiring = await issued(w)
  w.clock.advance(PAIR_CODE_MS - 1)
  assert.deepEqual(await w.pair({ op: 'ask', code: expiring }), { state: 'waiting' })
  w.clock.advance(1)
  assert.deepEqual(await w.pair({ op: 'ask', code: expiring }), { state: 'expired', connection: null })
  assert.deepEqual(await w.pair({ op: 'ask', code: notCode(expiring, 1) }), { state: 'gone' })
  assert.deepEqual(await w.pair({ op: 'ask', code: 'not a code' }), { state: 'gone' })
  const lost = await issued(w)
  await w.stop()
  await w.start()
  assert.deepEqual(await w.pair({ op: 'ask', code: lost }), { state: 'gone' })
  assert.deepEqual(await inbound().claim(message(w.clock, 'om_lost', NEW, lost)), { outcome: 'refused' })
})

/** What the real plugin reports once Feishu refused its credentials (spec §8.1 "连接状态"). */
const REFUSED = {
  message:
    '飞书连接：凭据被拒（错误码 10014），09:00:00 起不再连；重启桥接程序、把 plugins.feishu 关了再开或改 feishu.app_id 才再连',
  state: 'disconnected',
  at: '2026-12-09T08:00:00.000Z',
  reason: 'credentials',
  code: 10014,
}

/** The `connection` of an answer that issued a code. */
function connectionOf(answer: unknown): unknown {
  assert.ok(typeof answer === 'object' && answer !== null && 'connection' in answer, JSON.stringify(answer))
  return answer.connection
}

/** Asks for a code, which must not be issued: the answer's message, nothing logged as issued. */
async function noFeishu(w: ReturnType<typeof world>): Promise<string> {
  const answer = await w.pair({ op: 'issue' })
  assert.ok(typeof answer === 'object' && answer !== null && 'message' in answer, JSON.stringify(answer))
  assert.deepEqual(Object.keys(answer), ['outcome', 'message'])
  assert.ok('outcome' in answer && answer.outcome === 'feishu-down', JSON.stringify(answer))
  assert.deepEqual(w.lines('pair.issued'), [])
  return String(answer.message)
}

test('no code while the feishu plugin does not run, a code sent to it reaching nobody: turned off, not built, failed to start, paused by the fault boundary, or stopped by Feishu refusing its credentials; the answer says which', async (t) => {
  const off = world(t, FEISHU_OFF)
  await off.start()
  assert.equal(await noFeishu(off), `${PAIR_NO_FEISHU}config.yaml 里 plugins.feishu 是 false`)
  await off.stop()
  const unbuilt = world(t)
  pairFeishu.unbuildable = true
  await unbuilt.start()
  assert.equal(await noFeishu(unbuilt), `${PAIR_NO_FEISHU}它没有装上，feishu-cc status 的最近的问题里有原因`)
  await unbuilt.stop()
  const failed = world(t)
  pairFeishu.fails = '钥匙串里读不到密钥'
  await failed.start()
  assert.equal(
    await noFeishu(failed),
    `${PAIR_NO_FEISHU}它此刻是 failed（activation of feishu@1.0.0 failed and was rolled back: feishu failed in setup @ root: 钥匙串里读不到密钥）`,
  )
  await failed.stop()
  const paused = world(t)
  await paused.broken(await paused.start())
  assert.equal(await noFeishu(paused), `${PAIR_NO_FEISHU}它此刻是 disabled（${BROKE}）`)
  await paused.stop()
  const refused = world(t)
  pairFeishu.report = REFUSED
  await refused.start()
  assert.equal(await noFeishu(refused), `${PAIR_NO_FEISHU}${REFUSED.message}`)
})

test('a code asked for while the feishu plugin, paused by the fault boundary, is being enabled again a minute later: its pause is over and it is not running yet, so disabled, with no reason; running again, a code', async (t) => {
  const w = world(t)
  const bridge = await w.start()
  const disposing = Promise.withResolvers<undefined>()
  pairFeishu.disposing = disposing.promise
  await w.broken()
  assert.equal(await noFeishu(w), `${PAIR_NO_FEISHU}它此刻是 disabled（${BROKE}）`, 'paused, and why')
  // The retry ends the pause, then waits for the kernel to settle the disable, which waits for the dispose().
  w.clock.advance(RETRY_MS)
  assert.equal(await noFeishu(w), `${PAIR_NO_FEISHU}它此刻是 disabled`)
  disposing.resolve(undefined)
  await bridge.idle()
  assert.equal(connectionOf(await w.pair({ op: 'issue' })), null, 'running again')
})

test('a code while the feishu plugin runs, its connection up or not: not up, the answer carries the line of the connection, and so does an ask about the code once it expired; up, or nothing reported, neither does; degraded, running with something it would use missing, it runs', async (t) => {
  const w = world(t)
  await w.start()
  assert.equal(connectionOf(await w.pair({ op: 'issue' })), null)
  pairFeishu.tell?.(DROPPED)
  const answer = await w.pair({ op: 'issue' })
  assert.ok(typeof answer === 'object' && answer !== null && 'code' in answer && typeof answer.code === 'string')
  const { code } = answer
  assert.deepEqual(answer, {
    outcome: 'issued',
    code,
    expiresAt: new Date(START + PAIR_CODE_MS).toISOString(),
    connection: DROPPED.message,
  })
  w.clock.advance(PAIR_CODE_MS)
  assert.deepEqual(await w.pair({ op: 'ask', code }), { state: 'expired', connection: DROPPED.message })
  pairFeishu.tell?.(REFUSED)
  assert.deepEqual(await w.pair({ op: 'ask', code }), {
    state: 'expired',
    connection: `${PAIR_NO_FEISHU}${REFUSED.message}`,
  })
  assert.deepEqual(await w.pair({ op: 'ask', code: notCode(code, 1) }), { state: 'gone' })
  await w.stop()
  pairFeishu.report = undefined
  await w.start()
  assert.equal(connectionOf(await w.pair({ op: 'issue' })), null, 'nor when the plugin has reported nothing')
  await w.stop()
  pairFeishu.report = CONNECTED
  pairFeishu.degraded = true
  const bridge = await w.start()
  assert.deepEqual(
    bridge.kernel?.explain().plugins.find(({ name }) => name === 'feishu')?.state,
    'degraded',
    'running, with power.event unpublished',
  )
  assert.equal(connectionOf(await w.pair({ op: 'issue' })), null, 'degraded is running: a code is issued')
})

/** Asks a stalled bridge for a code, and about one: no code, the stall's words; gone. */
async function stalledAnswers(w: ReturnType<typeof world>, bridge: Bridge): Promise<void> {
  assert.ok(bridge.stalled, 'stalled')
  const message = `${PAIR_STALLED}${bridge.stalled.message}`
  assert.deepEqual(await w.pair({ op: 'issue' }), { outcome: 'stalled', message })
  assert.deepEqual(await w.pair({ op: 'ask', code: '123456' }), { state: 'gone' })
  assert.deepEqual(w.lines('pair.issued'), [])
}

test('a bridge stalled by a state store newer than the code issues no code: 桥接程序停工了, and why', async (t) => {
  const w = world(t)
  mkdirSync(dirname(w.store), { recursive: true })
  const db = new DatabaseSync(w.store)
  db.exec(`PRAGMA user_version = ${String(MIGRATIONS.length + 1000)}`)
  db.close()
  const bridge = await w.start()
  assert.equal(bridge.stalled?.reason, 'store-newer')
  await stalledAnswers(w, bridge)
})

test('a bridge stalled by a state store it cannot open issues no code: 桥接程序停工了, and why', async (t) => {
  const w = world(t)
  mkdirSync(dirname(w.store), { recursive: true })
  new DatabaseSync(w.store).close()
  chmodSync(w.store, 0o000)
  const bridge = await w.start()
  chmodSync(w.store, 0o600)
  assert.equal(bridge.stalled?.reason, 'store-unopenable')
  await stalledAnswers(w, bridge)
})

test('a bridge stalled by a configuration that does not validate issues no code: 桥接程序停工了, and why', async (t) => {
  const w = world(t, INVALID)
  const bridge = await w.start()
  assert.equal(bridge.stalled?.reason, 'config-invalid')
  await stalledAnswers(w, bridge)
})

test('config.yaml that does not validate now, the bridge running: no code, 先修好配置文件 and why; put right, a code', async (t) => {
  const w = world(t)
  const bridge = await w.start()
  writeFileSync(w.file, INVALID)
  const answer = await w.pair({ op: 'issue' })
  assert.deepEqual(answer, {
    outcome: 'config-invalid',
    message: `${PAIR_CONFIG_INVALID}feishu.app_id：没有写，这一项必填`,
  })
  assert.equal(bridge.stalled, null, 'not stalled: the configuration in effect is the start’s')
  assert.deepEqual(w.lines('pair.issued'), [])
  writeFileSync(w.file, yaml([OLD]))
  assert.match(await issued(w), /^[0-9]{6}$/, 'the file as it is now is what counts, read or not')
})

test('POST /admin/pair takes the admin token alone: none, another or the mod token is 401, and issues nothing', async (t) => {
  const w = world(t)
  await w.start()
  const body = JSON.stringify({ op: 'issue' })
  for (const token of [null, 'wrong', MOD]) {
    assert.deepEqual(await w.raw(body, token), [401, '{"error":"UNAUTHORIZED"}'], String(token))
  }
  assert.deepEqual(w.lines('pair.issued'), [])
})

test('POST /admin/pair: a body that is no request is 400, past 4 MiB 413; another method 404', async (t) => {
  const w = world(t)
  await w.start()
  for (const body of ['not json', '[]', 'null', '{}', '{"op":"what"}', '{"op":"ask"}', '{"op":"ask","code":123456}']) {
    assert.deepEqual(await w.raw(body), [400, '{"error":"BAD_REQUEST"}'], body)
  }
  assert.deepEqual(await w.raw('x'.repeat(4 * 1024 * 1024 + 1)), [413, '{"error":"TOO_LARGE"}'])
  assert.deepEqual(await w.raw('{"op":"issue"}', ADMIN, 'PUT'), [404, '{"error":"NOT_FOUND"}'])
  assert.deepEqual(w.lines('pair.issued'), [])
  assert.deepEqual(await w.pair({ op: 'ask', code: '123456', more: true }), { state: 'gone' }, 'other keys ignored')
})
