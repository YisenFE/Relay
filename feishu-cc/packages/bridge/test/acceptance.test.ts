// The acceptance run's self-test in the gate (M5 ticket 33; spec §19 "运行器的自测"), which dev/acceptance.ts runs by
// hand on the system clock: the bridge started in-process through its one entry with the run's plugin roots, the
// self-test's `feishu` first (test/acceptance-run.ts), at the local fake Feishu; here on a fake clock, with
// `feishu-cc pair` run in-process (runCli) on a fake clock of its own, as cli-pair.test.ts runs it. Each step of M5's
// exit is a subtest; the first that fails ends the run. The socket is at `<dir>/s/run/bridge.sock`, short enough for
// the TMPDIR of mutator's worker (helpers.ts, scratch).

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { type CliPorts, runCli } from '../src/cli/cli.ts'
import { PAIR_POLL_MS } from '../src/cli/pair.ts'
import { Bridge, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { LOG_FILE } from '../src/host/log.ts'
import { type BridgeDirs, CONFIG_FILE, runFiles } from '../src/host/paths.ts'
import {
  ACCEPTANCE_ROOT,
  acceptanceConfig,
  acceptanceOptions,
  acceptanceRoots,
  type Check,
  type PairRun,
  SELF_TEST_ROOT,
  selfTest,
  selfTestFeishu,
  SRC_PLUGINS,
} from './acceptance-run.ts'
import {
  APP_ID,
  Exits,
  FakeClock,
  fakeEvents,
  polled,
  scratch,
  stopAtEnd,
  until,
  writeConfig,
  NO_MACHINE,
} from './helpers.ts'

/**
 * `feishu-cc pair` in-process against the bridge on `dirs`, on a fake clock of its own: started, and once it printed
 * its code, the code; `end` moves its clock through each pause until it has asked and ended.
 */
async function pairInProcess(dirs: BridgeDirs): Promise<PairRun> {
  const clock = new FakeClock()
  const printed: string[] = []
  const ports: CliPorts = {
    dirs,
    events: fakeEvents(),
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
  let finished = false
  const done = (): boolean => finished
  const ended = runCli(['pair'], ports).finally(() => {
    finished = true
  })
  await until(() => printed.length >= 3)
  const code = /^配对码：([0-9]{6})$/.exec(printed[0] ?? '')?.[1]
  assert.ok(code !== undefined, printed.join('\n'))
  return {
    code,
    end: async () => {
      while (!done()) {
        await until(() => done() || clock.pending(PAIR_POLL_MS) === 1)
        if (!done()) clock.advance(PAIR_POLL_MS)
      }
      return { status: await ended, printed: printed.join('\n') }
    },
  }
}

/** Each step a subtest of `t`; one that failed fails `t` there, so that the steps after it do not run. */
function subtests(t: TestContext): Check {
  return async (title, step) => {
    let passed = false
    await t.test(title, async () => {
      await step()
      passed = true
    })
    assert.ok(passed, `没通过：${title}`)
  }
}

test('the acceptance run against the test app has src/plugins/ and the acceptance fixture’s root as its plugin roots; its self-test puts the root of the same-name feishu fixture before them', () => {
  assert.deepEqual(acceptanceRoots('app'), [SRC_PLUGINS, ACCEPTANCE_ROOT])
  assert.deepEqual(acceptanceRoots('self-test'), [SELF_TEST_ROOT, SRC_PLUGINS, ACCEPTANCE_ROOT])
})

test('the self-test of the acceptance run, on the local fake Feishu: the same-name feishu installed; pairing through feishu-cc pair; then the topic made, an echo, a card and its button, a click refused off the allowlist and no new topic once back on it, a stream, the history, and the long stream whose streaming Feishu turned off', async (t) => {
  const dir = scratch(t, '/s/run/bridge.sock')
  const dirs = { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') }
  writeConfig(dirs.config, acceptanceConfig(APP_ID))
  const feishu = await selfTestFeishu(t)
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  stopAtEnd(t, events, runFiles(dirs.state).lock)
  const bridge = await startBridge(acceptanceOptions(dirs, 'self-test', { clock, events, exit: exits.exit }))
  assert.ok(bridge instanceof Bridge)
  await bridge.idle()
  const logFile = join(dirs.logs, LOG_FILE)
  const run = {
    bridge,
    dirs,
    feishu,
    now: () => clock.now(),
    pass: async (ms: number) => {
      clock.advance(ms)
      await bridge.idle()
    },
    configure: async (text: string) => {
      writeFileSync(join(dirs.config, CONFIG_FILE), text)
      polled(clock, logFile)
      clock.advance(DEBOUNCE_MS)
      await bridge.idle()
    },
    pair: async () => pairInProcess(dirs),
  }
  await selfTest(run, subtests(t))
  assert.deepEqual(exits.codes, [], 'the bridge ran on')
})
