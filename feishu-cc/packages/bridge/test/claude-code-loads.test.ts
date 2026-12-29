// What the `claude-code` plugin reports to the host (src/plugins/claude-code/loads.ts; spec §18 "插件报的状态"): the
// processes connected and when each loaded its mod, on the bridge started through its one entry (claude-code-world.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Bridge } from '../src/host/bridge.ts'
import { CONFIG_DIR, registrationOf, world } from './claude-code-world.ts'
import { machine } from './fixtures/machine.ts'

function reported(bridge: Bridge): unknown {
  return bridge.status().plugins.find(({ name }) => name === 'claude-code')?.report
}

test('the processes connected are reported by what their session is called, with when each loaded its mod, as they load it again and as their mod is turned off', async (t) => {
  const w = world(t)
  const bridge = await w.start()
  const none = { message: '连着 0 个 Claude Code 进程', loads: [] }
  assert.deepEqual(reported(bridge), none)
  await w.register(registrationOf('i-1', 101, 1, { loadSeq: 1000 }))
  await w.register(registrationOf('i-2', 102, 1, { loadSeq: 2000, sessionId: 's-2', cwd: '/work/app' }))
  w.via().sessions.rename('s-1', '改登录')
  await w.register(registrationOf('i-3', 101, 1, { loadSeq: 3000 }))
  assert.deepEqual(reported(bridge), {
    message: '连着 2 个 Claude Code 进程',
    loads: [
      { session: '改登录', configDir: CONFIG_DIR, loadedAt: 3000 },
      { session: 'app', configDir: CONFIG_DIR, loadedAt: 2000 },
    ],
  })
  await w.leave('i-3')
  await w.leave('i-2', 's-2')
  assert.deepEqual(reported(bridge), none)
})

test('a generation that finds nobody connected says so, over what the one before it reported', async (t) => {
  const w = world(t)
  const bridge = await w.start()
  await w.register(registrationOf('i-1', 101, 1))
  machine.gone.add(101)
  await w.reload({ dirs: ['~/.claude', '~/.claude-work'] })
  assert.deepEqual(reported(bridge), { message: '连着 0 个 Claude Code 进程', loads: [] })
})
