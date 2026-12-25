// `feishu-cc pair` in-process (M5 ticket 22; spec §3.5, §16.3 "配对"): runCli(['pair']) with temporary directories,
// fake process events and a fake clock of its own, which times its asks, against a bridge the test starts in-process
// on the same directories, on another fake clock, with the pairing fixture (test/pair-world.ts): the test reads the
// code the command printed, sends it as a message through the core's `inbound` service, and moves the command's clock
// a second to have it ask. The entry script run as a process of its own is in feishu-cc-pair.test.ts. The socket is at
// `<dir>/s/run/bridge.sock`, short enough for the TMPDIR of mutator's worker (helpers.ts, scratch).

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { type CliPorts, runCli } from '../src/cli/cli.ts'
import { PAIR_POLL_MS, parseIssue, parseState } from '../src/cli/pair.ts'
import { PAIR_CODE_MS, PAIR_TRIES } from '../src/core/pairing.ts'
import { CURRENT_INVALID } from '../src/host/config-file.ts'
import { runFiles } from '../src/host/paths.ts'
import { pairFeishu } from './fixtures/pair-feishu.ts'
import { FakeClock, fakeEvents, logLines, post, scratch, until, writeConfig, NO_MACHINE } from './helpers.ts'
import {
  DROPPED,
  FEISHU_OFF,
  inbound,
  message,
  NEW,
  notCode,
  OLD,
  PAIR_START,
  pairBridge,
  pairConfig,
  PRINTED,
  UNPAIRABLE,
  WAITING,
} from './pair-world.ts'

// `pair` prints the time of day in the machine's time zone: this file's process runs on Paris time, UTC+1 in December,
// as feishu-cc-pair.test.ts's processes do, so that a code issued at PAIR_START, which expires at 08:10:00 UTC, expires
// at 09:10:00 here, whatever zone the machine is in.
process.env['TZ'] = 'Europe/Paris'

/** When a code issued at PAIR_START expires, on Paris time. */
const UNTIL = '09:10:00'

function world(t: TestContext, config = pairConfig([OLD])) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const dirs = { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') }
  writeConfig(dirs.config, config)
  const bridgeClock = new FakeClock(PAIR_START)
  const clock = new FakeClock(PAIR_START)
  const events = fakeEvents()
  const printed: string[] = []
  const ports: CliPorts = {
    dirs,
    events,
    clock,
    machine: NO_MACHINE,
    exit: () => {
      throw new Error('pair does not end the process itself')
    },
    print: (line) => {
      printed.push(line)
    },
    writeSync: () => {
      throw new Error('pair writes to no descriptor')
    },
  }
  return {
    ...pairBridge(t, dirs, bridgeClock),
    bridgeClock,
    clock,
    events,
    printed,
    files: runFiles(dirs.state),
    file: join(dirs.config, 'config.yaml'),
    /** The log's lines of `event`. */
    lines: (event: string) => logLines(join(dirs.logs, 'bridge.log')).filter((line) => line['event'] === event),
    /** `feishu-cc pair`, started; resolves to its exit status. */
    pair: () => runCli(['pair'], ports),
    /** Waits until the command printed its code and that it waits; the code. */
    code: async (): Promise<string> => {
      await until(() => printed.length >= 3)
      const code = /^配对码：([0-9]{6})$/.exec(printed[0] ?? '')?.[1]
      assert.ok(code !== undefined, printed.join('\n'))
      return code
    },
    /** Moves the command's clock through its pause, and waits until it asked and, told the code waits, paused again. */
    waits: async (): Promise<void> => {
      clock.advance(PAIR_POLL_MS)
      assert.equal(clock.pending(PAIR_POLL_MS), 0, 'its pause is over')
      await until(() => clock.pending(PAIR_POLL_MS) === 1)
    },
  }
}

test('pair prints the code, where to send it and until when, and asks once a second; once its message pairs, with whom, 0, and config.yaml holds that open_id alone', async (t) => {
  const w = world(t)
  await w.start()
  const ended = w.pair()
  const code = await w.code()
  assert.deepEqual(w.printed, PRINTED.issued(code, UNTIL))
  assert.equal(w.clock.pending(PAIR_POLL_MS), 1, 'its first ask is a second after the code')
  await w.waits()
  await w.waits()
  assert.deepEqual(await inbound().claim(message(w.bridgeClock, 'om_code', NEW, code)), { outcome: 'paired' })
  w.clock.advance(PAIR_POLL_MS - 1)
  assert.equal(w.clock.pending(PAIR_POLL_MS), 1, 'no ask before the second is up')
  w.clock.advance(1)
  assert.equal(await ended, 0)
  assert.deepEqual(w.printed.slice(3), PRINTED.paired(NEW))
  assert.equal(readFileSync(w.file, 'utf8'), pairConfig([NEW]))
})

test('five wrong tries use the code up: pair says so and ends 6', async (t) => {
  const w = world(t)
  await w.start()
  const ended = w.pair()
  const code = await w.code()
  for (let n = 1; n <= PAIR_TRIES; n++) {
    const tried = message(w.bridgeClock, `om_try_${String(n)}`, NEW, notCode(code, n))
    assert.deepEqual(await inbound().claim(tried), { outcome: 'refused' })
  }
  w.clock.advance(PAIR_POLL_MS)
  assert.equal(await ended, 6)
  assert.deepEqual(w.printed.slice(3), PRINTED.exhausted)
})

test('the code expires unsent: pair says so and ends 7', async (t) => {
  const w = world(t)
  await w.start()
  const ended = w.pair()
  await w.code()
  await w.waits()
  w.bridgeClock.advance(PAIR_CODE_MS)
  w.clock.advance(PAIR_POLL_MS)
  assert.equal(await ended, 7)
  assert.deepEqual(w.printed.slice(3), PRINTED.expired)
})

test('the feishu plugin not connected: pair prints the line of its connection with the code; the code expiring unsent, it prints that line again as what may be why, and ends 7', async (t) => {
  const w = world(t)
  pairFeishu.report = DROPPED
  await w.start()
  const ended = w.pair()
  await until(() => w.printed.includes(WAITING))
  const code = /^配对码：([0-9]{6})$/.exec(w.printed[0] ?? '')?.[1] ?? ''
  assert.deepEqual(w.printed, PRINTED.issued(code, UNTIL, DROPPED.message))
  await until(() => w.clock.pending(PAIR_POLL_MS) === 1)
  w.bridgeClock.advance(PAIR_CODE_MS)
  w.clock.advance(PAIR_POLL_MS)
  assert.equal(await ended, 7)
  assert.deepEqual(w.printed.slice(4), PRINTED.expiredWith(DROPPED.message))
})

test('config.yaml broken as the code comes: pair prints the reason the log has and where the file is, and ends 8', async (t) => {
  const w = world(t)
  await w.start()
  const ended = w.pair()
  const code = await w.code()
  writeFileSync(w.file, UNPAIRABLE)
  const sent = message(w.bridgeClock, 'om_code', NEW, code)
  assert.deepEqual(await inbound().claim(sent), { outcome: 'pair-failed', reason: CURRENT_INVALID })
  w.clock.advance(PAIR_POLL_MS)
  assert.equal(await ended, 8)
  const logged = w.lines('pair.failed').map((line) => line['detail'])
  assert.deepEqual(logged, [{ key: 'om_code', sender: NEW, reason: CURRENT_INVALID }])
  assert.deepEqual(w.printed.slice(3), PRINTED.failed(CURRENT_INVALID, w.file))
  assert.equal(readFileSync(w.file, 'utf8'), UNPAIRABLE)
})

test('the bridge started again while pair waits: asked with its new admin token, the code is gone, 9; and so it is once another code is issued', async (t) => {
  const w = world(t)
  await w.start()
  const restarted = w.pair()
  await w.code()
  await w.stop()
  await w.start()
  w.clock.advance(PAIR_POLL_MS)
  assert.equal(await restarted, 9)
  assert.deepEqual(w.printed.slice(3), PRINTED.gone)
  w.printed.length = 0
  const replaced = w.pair()
  await w.code()
  const another = await post(
    w.files.socket,
    '/admin/pair',
    readFileSync(w.files.token, 'utf8'),
    'POST',
    '{"op":"issue"}',
  )
  assert.equal(another.status, 200, another.body)
  w.clock.advance(PAIR_POLL_MS)
  assert.equal(await replaced, 9)
  assert.deepEqual(w.printed.slice(3), PRINTED.gone)
})

test('the bridge stopped while pair waits: the code went with it, 9, and pair says to start the bridge again first', async (t) => {
  const w = world(t)
  await w.start()
  const ended = w.pair()
  await w.code()
  await w.stop()
  w.clock.advance(PAIR_POLL_MS)
  assert.equal(await ended, 9)
  assert.deepEqual(w.printed.slice(3), PRINTED.stopped)
})

/** How a stand-in for the bridge dies under an ask (`dying`). */
type Death = 'reset' | 'closed' | 'cut'

/**
 * A stand-in for a bridge on `w`'s socket and token file, closed when the test ends: it issues a code expiring at
 * 08:10:00 UTC, and dies under every ask after: `reset`, the connection destroyed once the ask came; `closed`, destroyed
 * as it is accepted, before the ask is written; `cut`, an answer begun and the connection destroyed before its end.
 */
async function dying(t: TestContext, w: ReturnType<typeof world>, death: Death): Promise<void> {
  mkdirSync(w.files.dir, { recursive: true })
  writeFileSync(w.files.token, 'stand-in')
  let issued = false
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      if (issued) {
        die(death, request, response)
        return
      }
      issued = true
      const expiresAt = '2026-12-09T08:10:00.000Z'
      response.end(JSON.stringify({ outcome: 'issued', code: '042517', expiresAt, connection: null }))
    })
  })
  server.on('connection', (socket) => {
    if (issued && death === 'closed') socket.destroy()
  })
  await new Promise<void>((resolve) => {
    server.listen(w.files.socket, resolve)
  })
  t.after(() => {
    server.close()
  })
}

function die(death: Death, request: IncomingMessage, response: ServerResponse): void {
  if (death === 'cut') {
    response.writeHead(200, { 'content-length': '100' })
    response.write('{"state":')
  }
  setImmediate(() => {
    request.socket.destroy()
  })
}

test('the bridge gone under an ask, its connection reset, closed before the ask was written, or cut in the middle of the answer: the code went with it, 9, as when the bridge stopped between asks', async (t) => {
  for (const death of ['reset', 'closed', 'cut'] as const) {
    const w = world(t)
    await dying(t, w, death)
    const ended = w.pair()
    await w.code()
    w.clock.advance(PAIR_POLL_MS)
    assert.equal(await ended, 9, death)
    assert.deepEqual(w.printed.slice(3), PRINTED.stopped, death)
  }
})

test('a stalled bridge issues no code: pair prints 桥接程序停工了 and why, waits for nothing, and ends 4', async (t) => {
  const w = world(t, UNPAIRABLE)
  const bridge = await w.start()
  assert.equal(bridge.stalled?.reason, 'config-invalid')
  assert.equal(await w.pair(), 4)
  assert.deepEqual(w.printed, PRINTED.stalled('配置文件无效：feishu.app_id：没有写，这一项必填'))
  assert.equal(w.clock.pending(PAIR_POLL_MS), 0)
  assert.equal(w.events.listenerCount('SIGINT'), 0)
})

test('config.yaml not validating now, the bridge running: pair prints 先修好配置文件, why and where the file is, issues no code, and ends 5', async (t) => {
  const w = world(t)
  const bridge = await w.start()
  writeFileSync(w.file, UNPAIRABLE)
  assert.equal(await w.pair(), 5)
  assert.deepEqual(w.printed, PRINTED.configInvalid('feishu.app_id：没有写，这一项必填', w.file))
  assert.equal(bridge.stalled, null)
  assert.deepEqual(w.lines('pair.issued'), [])
  assert.equal(w.clock.pending(PAIR_POLL_MS), 0)
})

test('the feishu plugin not running, turned off here: pair prints 飞书插件没在运行 and why, issues no code, waits for nothing, and ends 10', async (t) => {
  const w = world(t, FEISHU_OFF)
  await w.start()
  assert.equal(await w.pair(), 10)
  assert.deepEqual(w.printed, PRINTED.feishuDown('config.yaml 里 plugins.feishu 是 false'))
  assert.deepEqual(w.lines('pair.issued'), [])
  assert.equal(w.clock.pending(PAIR_POLL_MS), 0)
  assert.equal(w.events.listenerCount('SIGINT'), 0)
})

test('no bridge running: pair says so and to start one, and ends 3, as status does; so it does with a token file left behind and no socket, and with no token file and a socket', async (t) => {
  const w = world(t)
  assert.equal(await w.pair(), 3)
  assert.deepEqual(w.printed, PRINTED.notRunning)
  mkdirSync(w.files.dir, { recursive: true })
  writeFileSync(w.files.token, 'left behind')
  w.printed.length = 0
  assert.equal(await w.pair(), 3)
  assert.deepEqual(w.printed, PRINTED.notRunning)
  await w.start()
  rmSync(w.files.token)
  w.printed.length = 0
  assert.equal(await w.pair(), 3, 'the token file is what says a bridge runs')
  assert.deepEqual(w.printed, PRINTED.notRunning)
})

test('an answer other than 200 is printed as it came, and pair ends 1, as status does: to the request for a code, and to an ask', async (t) => {
  const w = world(t)
  await w.start()
  const token = readFileSync(w.files.token, 'utf8')
  writeFileSync(w.files.token, 'not the token')
  assert.equal(await w.pair(), 1)
  assert.deepEqual(w.printed, PRINTED.other(401, '{"error":"UNAUTHORIZED"}'))
  writeFileSync(w.files.token, token)
  w.printed.length = 0
  const ended = w.pair()
  await w.code()
  writeFileSync(w.files.token, 'not the token')
  w.clock.advance(PAIR_POLL_MS)
  assert.equal(await ended, 1)
  assert.deepEqual(w.printed.slice(3), PRINTED.other(401, '{"error":"UNAUTHORIZED"}'))
  writeFileSync(w.files.token, token)
})

test('Ctrl-C while pair waits: it ends 130 at once, its pause cut short, saying until when the code is still in effect; the code then pairs', async (t) => {
  const w = world(t)
  await w.start()
  const ended = w.pair()
  const code = await w.code()
  w.events.emit('SIGINT')
  assert.equal(await ended, 130)
  assert.deepEqual(w.printed.slice(3), PRINTED.interrupted(code, UNTIL))
  assert.equal(w.clock.pending(PAIR_POLL_MS), 0, 'no ask is left to come')
  assert.deepEqual(await inbound().claim(message(w.bridgeClock, 'om_code', NEW, code)), { outcome: 'paired' })
  assert.equal(readFileSync(w.file, 'utf8'), pairConfig([NEW]))
})

test('Ctrl-C as pair asks: the ask is given up, and it ends 130', async (t) => {
  const w = world(t)
  await w.start()
  const ended = w.pair()
  const code = await w.code()
  w.clock.advance(PAIR_POLL_MS)
  w.events.emit('SIGINT')
  assert.equal(await ended, 130)
  assert.deepEqual(w.printed.slice(3), PRINTED.interrupted(code, UNTIL))
  assert.equal(w.clock.pending(PAIR_POLL_MS), 0)
})

test('Ctrl-C while pair pauses ends it without another ask: a bridge stopped meanwhile goes unnoticed, and it ends 130', async (t) => {
  const w = world(t)
  await w.start()
  const ended = w.pair()
  const code = await w.code()
  await w.stop()
  w.events.emit('SIGINT')
  assert.equal(await ended, 130)
  assert.deepEqual(w.printed.slice(3), PRINTED.interrupted(code, UNTIL))
})

test('pair reads the answers field by field, and fails on a field that is missing or of the wrong type', () => {
  const expiresAt = '2026-12-09T08:10:00.000Z'
  for (const connection of [null, '飞书连接：正在连接'])
    assert.deepEqual(
      parseIssue(JSON.stringify({ outcome: 'issued', code: '042517', expiresAt, connection, more: 1 })),
      {
        outcome: 'issued',
        code: '042517',
        expiresAt,
        connection,
      },
    )
  for (const outcome of ['stalled', 'config-invalid', 'feishu-down'])
    assert.deepEqual(parseIssue(JSON.stringify({ outcome, message: 'why' })), { outcome, message: 'why' })
  for (const answer of [
    [],
    null,
    {},
    { outcome: 'waiting' },
    { outcome: 'issued', code: 42517, expiresAt, connection: null },
    { outcome: 'issued', code: '042517', connection: null },
    { outcome: 'issued', code: '042517', expiresAt },
    { outcome: 'issued', code: '042517', expiresAt, connection: 1 },
    { outcome: 'feishu-down' },
    { outcome: 'stalled' },
    { outcome: 'config-invalid', message: 1 },
  ])
    assert.throws(() => parseIssue(JSON.stringify(answer)), TypeError, JSON.stringify(answer))
  for (const state of [
    { state: 'waiting' },
    { state: 'paired', openId: 'ou_x' },
    { state: 'exhausted' },
    { state: 'expired', connection: null },
    { state: 'expired', connection: '飞书连接：正在连接' },
    { state: 'failed', reason: 'why' },
    { state: 'gone' },
  ])
    assert.deepEqual(parseState(JSON.stringify({ ...state, more: 1 })), state)
  for (const answer of [
    [],
    null,
    {},
    { state: 'issued' },
    { state: 'paired' },
    { state: 'failed', reason: null },
    { state: 'expired' },
    { state: 'expired', connection: 1 },
  ])
    assert.throws(() => parseState(JSON.stringify(answer)), TypeError, JSON.stringify(answer))
  assert.throws(() => parseIssue('not json'), SyntaxError)
})

test('pair fails on an admin token file it cannot read, rather than calling the bridge not running', async (t) => {
  const w = world(t)
  mkdirSync(w.files.token, { recursive: true })
  await assert.rejects(w.pair(), { code: 'EISDIR' })
})
