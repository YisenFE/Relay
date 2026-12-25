// The `power` plugin (spec §13.6): its own constructor on a fake machine (test/fixtures/machine-power.ts), with the
// `feishu` fixture on fake connections beside it, which a clock jump has connect anew; and its commands (commands.ts) on
// fake executables the test writes. No test starts `caffeinate` or `pmset`.

import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { defaults } from '../src/host/config-schema.ts'
import type { FactoryInput } from '../src/host/contract.ts'
import { CAFFEINATE, keepAwake, PMSET, powerSource } from '../src/plugins/power/commands.ts'
import { powerEvent } from '../src/plugins/power/contract.ts'
import { plugin } from '../src/plugins/power/index.ts'
import { CHECK_TICKS, JUMP_MS, TICK_MS } from '../src/plugins/power/plugin.ts'
import { quiet, registration } from './chat-world.ts'
import { ROOT, SECRET, world } from './feishu-world.ts'
import { connections } from './fixtures/connections.ts'
import { keychain } from './fixtures/keychain.ts'
import { machinePower } from './fixtures/machine-power.ts'
import { type Via, wired } from './fixtures/wired.ts'
import { APP_ID, logLines, scratch, standIn, until } from './helpers.ts'

const POWER_ROOT = fileURLToPath(new URL('fixtures/power-keeper-plugins/', import.meta.url))
const ADAPTER = fileURLToPath(new URL('fixtures/wiring-plugins/adapter', import.meta.url))
const MINUTE = CHECK_TICKS * TICK_MS

/** The core's services, as the fake adapter got them. */
function adapter(): Via {
  assert.ok(wired.via, 'the fake adapter runs')
  return wired.via
}

/** A bridge with a session `s1`, not taken over, and `section` as the `power` section of config.yaml. */
async function started(t: TestContext, section = '') {
  const root = join(scratch(t, ''), 'plugins')
  mkdirSync(root)
  standIn(root, ADAPTER)
  const w = world(t, {}, [root, ROOT, POWER_ROOT])
  keychain.put(APP_ID, SECRET)
  machinePower.reset()
  wired.via = undefined
  appendFileSync(w.configFile, section)
  const bridge = await w.start()
  const via = adapter()
  via.sessions.upsert(registration('s1'))
  await quiet()
  return {
    ...w,
    bridge,
    take: async (on: boolean): Promise<void> => {
      via.takeover.set('s1', on, 'test')
      await quiet()
    },
    /** A minute passes, in which the power source is looked at once. */
    minute: async (): Promise<void> => {
      await w.walk(MINUTE)
      await quiet()
    },
    held: () => machinePower.holding.length,
    line: async () => (await w.statusText()).find((line) => line.includes('阻止闲置睡眠'))?.trim(),
  }
}

test('while a session is taken over and the adapter is connected the computer is kept awake, by one; not with none taken over, when nothing is asked of the machine, on the battery, or once the bridge stops', async (t) => {
  const w = await started(t)
  await w.minute()
  assert.deepEqual([w.held(), machinePower.asked], [0, 0])
  assert.equal(await w.line(), '阻止闲置睡眠：没有会话被接管，不阻止')
  await w.take(true)
  await w.minute()
  assert.equal(w.held(), 1)
  assert.equal(await w.line(), '阻止闲置睡眠：正在阻止')
  machinePower.source = 'battery'
  await w.minute()
  assert.equal(w.held(), 0)
  assert.equal(await w.line(), '阻止闲置睡眠：没接电源，不阻止')
  machinePower.source = 'ac'
  await w.minute()
  assert.equal(w.held(), 1)
  await w.take(false)
  assert.equal(w.held(), 0)
  await w.take(true)
  assert.equal(w.held(), 1)
  await w.bridge.stop('SIGTERM')
  assert.equal(w.held(), 0)
})

test('with power.scope always the battery counts too and is not asked about; with power.prevent_idle_sleep off nothing is done', async (t) => {
  const always = await started(t, 'power:\n  scope: always\n')
  await always.take(true)
  assert.deepEqual([always.held(), machinePower.asked], [1, 0])
  await always.bridge.stop('SIGTERM')
  const off = await started(t, 'power:\n  prevent_idle_sleep: false\n')
  await off.take(true)
  assert.deepEqual([off.held(), machinePower.asked], [0, 0])
  assert.equal(await off.line(), '阻止闲置睡眠：配置里关掉了')
})

test('what keeps the computer awake ending by itself is started again within a minute; a power source that cannot be read keeps nothing awake', async (t) => {
  const w = await started(t)
  await w.take(true)
  machinePower.dies()
  assert.equal(await w.line(), '阻止闲置睡眠：caffeinate 停了，一分钟内重试')
  await w.minute()
  assert.equal(w.held(), 1)
  machinePower.source = undefined
  await w.minute()
  assert.equal(w.held(), 0)
  assert.equal(await w.line(), '阻止闲置睡眠：查不到接没接电源，不阻止')
})

test('after a sleep the clock has jumped: within a tick Feishu is connected anew and the power source looked at; a tick a little late is no jump', async (t) => {
  const w = await started(t)
  await w.take(true)
  connections.last().ready()
  const jumps = () => logLines(w.logFile).filter((line) => line['event'] === 'power.clock-jumped').length
  w.clock.jump(JUMP_MS)
  await w.walk(TICK_MS)
  assert.deepEqual([jumps(), connections.opened.length], [0, 1])
  machinePower.source = 'battery'
  w.clock.jump(60 * MINUTE)
  await w.walk(TICK_MS)
  await quiet()
  assert.deepEqual([jumps(), connections.opened.length, w.held()], [1, 2, 0])
})

/** An executable of the test's own that runs `body`, and the file it writes its process ID and arguments to first. */
function command(t: TestContext, body: string) {
  const dir = scratch(t, '')
  const [path, args] = [join(dir, 'command'), join(dir, 'args')]
  writeFileSync(path, `#!/bin/sh\necho "$$ $*" > '${args}.new'\nmv '${args}.new' '${args}'\n${body}\n`, { mode: 0o755 })
  return { path, args }
}

/** Whether the process `pid` runs. */
function runs(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

test('caffeinate is run with -i and -w this process, and ended when let go; one that ends by itself, or cannot start, says so once', async (t) => {
  assert.deepEqual([CAFFEINATE, PMSET], ['/usr/bin/caffeinate', '/usr/bin/pmset'])
  const why: string[] = []
  const gone = (said: string): void => {
    why.push(said)
  }
  const stays = command(t, 'exec sleep 10')
  const letGo = keepAwake(gone, stays.path)
  await until(() => existsSync(stays.args))
  const [pid, ...args] = readFileSync(stays.args, 'utf8').trim().split(' ')
  assert.deepEqual(args, ['-i', '-w', String(process.pid)])
  assert.ok(runs(Number(pid)))
  letGo()
  await until(() => !runs(Number(pid)))
  await quiet()
  assert.equal(why.length, 0)
  keepAwake(gone, command(t, 'exit 3').path)
  await until(() => why.length === 1)
  assert.match(why[0] ?? '', /ended by itself \(3\)/)
  keepAwake(gone, join(scratch(t, ''), 'none'))
  await until(() => why.length === 2)
  assert.match(why[1] ?? '', /ENOENT/)
})

test('pmset -g batt says where the power comes from; what does not is an error', async (t) => {
  const says = (line: string) => command(t, `echo "${line}"`)
  const ac = says("Now drawing from 'AC Power'")
  assert.equal(await powerSource(ac.path), 'ac')
  assert.match(readFileSync(ac.args, 'utf8'), /^\d+ -g batt\n$/)
  assert.equal(await powerSource(says("Now drawing from 'Battery Power'").path), 'battery')
  await assert.rejects(powerSource(says('?').path), /does not say/)
  await assert.rejects(powerSource(command(t, 'exit 1').path))
})

test('index.ts makes the plugin on the real commands, without starting it', () => {
  assert.deepEqual(plugin.sections, ['power'])
  const input = { config: defaults() } as unknown as FactoryInput<'power'>
  const made = plugin.factory(input)
  assert.ok('publishes' in made)
  assert.deepEqual([made.name, made.publishes], ['power', [powerEvent]])
})
