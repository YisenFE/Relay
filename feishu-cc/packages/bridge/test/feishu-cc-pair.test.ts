// `feishu-cc pair` end to end (M5 ticket 22; spec §3.5, §16.3 "配对"; brief seam 6): the entry script run as a process
// of its own (test/entry.ts), its HOME a temporary directory and its time zone Paris's, against a bridge the test starts
// in-process on the directories of spec §3.3 under that HOME, on a fake clock, with the pairing fixture
// (test/pair-world.ts): the test reads the code the process printed, sends it as a message through the core's
// `inbound` service, or moves the bridge's clock past the code's 10 minutes; the process asks once a second of real
// time. Each ending on fake clocks, in-process, is in cli-pair.test.ts.

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { MIGRATIONS } from '../src/core/migrations.ts'
import { PAIR_CODE_MS, PAIR_TRIES } from '../src/core/pairing.ts'
import { CURRENT_INVALID } from '../src/host/config-file.ts'
import { homeDirs, storeFile } from '../src/host/paths.ts'
import { type Child, ENTRY, start } from './entry.ts'
import { FakeClock, logLines, scratch, until, writeConfig } from './helpers.ts'
import {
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

/**
 * The time zone the processes run in, UTC+1 in December: a code issued at PAIR_START, which expires at 08:10:00 UTC,
 * expires at 09:10:00 there, whatever zone the machine is in.
 */
const TIME_ZONE = 'Europe/Paris'

/** When a code issued at PAIR_START expires, on Paris time. */
const UNTIL = '09:10:00'

function world(t: TestContext, config = pairConfig([OLD])) {
  const home = scratch(t)
  const dirs = homeDirs(home)
  writeConfig(dirs.config, config)
  const clock = new FakeClock(PAIR_START)
  return {
    ...pairBridge(t, dirs, clock),
    clock,
    dirs,
    file: join(dirs.config, 'config.yaml'),
    /** The log's lines of `event`. */
    lines: (event: string) => logLines(join(dirs.logs, 'bridge.log')).filter((line) => line['event'] === event),
    /** `feishu-cc pair`, started as a process of its own. */
    pair: (): Child => start(t, home, ENTRY, ['pair'], { TZ: TIME_ZONE }),
  }
}

/** Waits until `child` printed its code and that it waits; the code. */
async function printedCode(child: Child): Promise<string> {
  await until(() => child.output().includes(`${WAITING}\n`) || child.process.exitCode !== null, 15_000)
  const code = /^配对码：([0-9]{6})\n/.exec(child.output())?.[1]
  assert.ok(code !== undefined, child.output())
  return code
}

/** `lines` as a process prints them, each ended. */
function printed(...lines: string[]): string {
  return lines.map((line) => `${line}\n`).join('')
}

test('feishu-cc pair prints the code, where to send it and until when; the code sent, it prints with whom it paired and exits 0, config.yaml holding that open_id alone', async (t) => {
  const w = world(t)
  await w.start()
  const pair = w.pair()
  const code = await printedCode(pair)
  assert.deepEqual(await inbound().claim(message(w.clock, 'om_code', NEW, code)), { outcome: 'paired' })
  assert.deepEqual(await pair.ended, { code: 0, signal: null })
  assert.equal(pair.output(), printed(...PRINTED.issued(code, UNTIL), ...PRINTED.paired(NEW)))
  assert.equal(readFileSync(w.file, 'utf8'), pairConfig([NEW]))
})

test('feishu-cc pair, five wrong tries sent: it prints that the code is used up and exits 6', async (t) => {
  const w = world(t)
  await w.start()
  const pair = w.pair()
  const code = await printedCode(pair)
  for (let n = 1; n <= PAIR_TRIES; n++) {
    const tried = message(w.clock, `om_try_${String(n)}`, NEW, notCode(code, n))
    assert.deepEqual(await inbound().claim(tried), { outcome: 'refused' })
  }
  assert.deepEqual(await pair.ended, { code: 6, signal: null })
  assert.equal(pair.output(), printed(...PRINTED.issued(code, UNTIL), ...PRINTED.exhausted))
})

test('feishu-cc pair, 10 minutes gone on the bridge’s clock: it prints that the code expired and exits 7', async (t) => {
  const w = world(t)
  await w.start()
  const pair = w.pair()
  const code = await printedCode(pair)
  w.clock.advance(PAIR_CODE_MS)
  assert.deepEqual(await pair.ended, { code: 7, signal: null })
  assert.equal(pair.output(), printed(...PRINTED.issued(code, UNTIL), ...PRINTED.expired))
})

test('feishu-cc pair, config.yaml broken as the code comes: it prints the reason the log has and exits 8', async (t) => {
  const w = world(t)
  await w.start()
  const pair = w.pair()
  const code = await printedCode(pair)
  writeFileSync(w.file, UNPAIRABLE)
  const sent = message(w.clock, 'om_code', NEW, code)
  assert.deepEqual(await inbound().claim(sent), { outcome: 'pair-failed', reason: CURRENT_INVALID })
  assert.deepEqual(await pair.ended, { code: 8, signal: null })
  const logged = w.lines('pair.failed').map((line) => line['detail'])
  assert.deepEqual(logged, [{ key: 'om_code', sender: NEW, reason: CURRENT_INVALID }])
  assert.equal(pair.output(), printed(...PRINTED.issued(code, UNTIL), ...PRINTED.failed(CURRENT_INVALID, w.file)))
})

test('feishu-cc pair against a bridge stalled by a configuration that does not validate: 桥接程序停工了 and why, no code, 4', async (t) => {
  const w = world(t, UNPAIRABLE)
  const bridge = await w.start()
  assert.equal(bridge.stalled?.reason, 'config-invalid')
  const pair = w.pair()
  assert.deepEqual(await pair.ended, { code: 4, signal: null })
  assert.equal(pair.output(), printed(...PRINTED.stalled('配置文件无效：feishu.app_id：没有写，这一项必填')))
})

test('feishu-cc pair against a bridge stalled by a state store newer than the code: 桥接程序停工了 and why, no code, 4', async (t) => {
  const w = world(t)
  mkdirSync(w.dirs.state, { recursive: true })
  const db = new DatabaseSync(storeFile(w.dirs.state))
  db.exec(`PRAGMA user_version = ${String(MIGRATIONS.length + 1000)}`)
  db.close()
  const bridge = await w.start()
  assert.equal(bridge.stalled?.reason, 'store-newer')
  const pair = w.pair()
  assert.deepEqual(await pair.ended, { code: 4, signal: null })
  assert.equal(pair.output(), printed(...PRINTED.stalled(bridge.stalled.message)))
  assert.match(bridge.stalled.message, /^状态库是更新的版本写的：/)
})

test('feishu-cc pair, config.yaml not validating now, the bridge running: 先修好配置文件, why and where the file is, no code, 5', async (t) => {
  const w = world(t)
  await w.start()
  writeFileSync(w.file, UNPAIRABLE)
  const pair = w.pair()
  assert.deepEqual(await pair.ended, { code: 5, signal: null })
  assert.equal(pair.output(), printed(...PRINTED.configInvalid('feishu.app_id：没有写，这一项必填', w.file)))
})

test('feishu-cc pair, the feishu plugin turned off: 飞书插件没在运行 and why, no code, 10', async (t) => {
  const w = world(t, FEISHU_OFF)
  await w.start()
  const pair = w.pair()
  assert.deepEqual(await pair.ended, { code: 10, signal: null })
  assert.equal(pair.output(), printed(...PRINTED.feishuDown('config.yaml 里 plugins.feishu 是 false')))
})

test('feishu-cc pair with no bridge running: 桥接程序没在运行, and to start it, 3', async (t) => {
  const w = world(t)
  const pair = w.pair()
  assert.deepEqual(await pair.ended, { code: 3, signal: null })
  assert.equal(pair.output(), printed(...PRINTED.notRunning))
})

test('feishu-cc pair stopped by Ctrl-C: it says until when the code is still in effect and exits 130; sent then, the code pairs', async (t) => {
  const w = world(t)
  await w.start()
  const pair = w.pair()
  const code = await printedCode(pair)
  pair.process.kill('SIGINT')
  assert.deepEqual(await pair.ended, { code: 130, signal: null })
  assert.equal(pair.output(), printed(...PRINTED.issued(code, UNTIL), ...PRINTED.interrupted(code, UNTIL)))
  assert.deepEqual(await inbound().claim(message(w.clock, 'om_code', NEW, code)), { outcome: 'paired' })
  assert.equal(readFileSync(w.file, 'utf8'), pairConfig([NEW]))
})

test('feishu-cc pair while the bridge starts again: the code is gone, and it says so and exits 9', async (t) => {
  const w = world(t)
  await w.start()
  const pair = w.pair()
  const code = await printedCode(pair)
  await w.stop()
  await w.start()
  assert.deepEqual(await pair.ended, { code: 9, signal: null })
  // An ask between the stop and the start finds no bridge; one after it, a bridge without the code. A second of real
  // time decides which comes first; cli-pair.test.ts takes each in turn on a fake clock.
  const ends = [PRINTED.gone, PRINTED.stopped].map((end) => printed(...PRINTED.issued(code, UNTIL), ...end))
  assert.ok(ends.includes(pair.output()), pair.output())
})
