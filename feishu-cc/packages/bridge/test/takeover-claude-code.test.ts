// The `takeover` plugin with the real `claude-code` adapter (on its fake machine, test/claude-code-world.ts) and the fake
// `feishu` service: `/feishu on` and a `/clear` typed in the terminal, as the mod sends them over the socket. What the
// follow card waits for, the adapter finding that nobody has the old conversation open, is the adapter's own check here.

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { TERMINAL_COMMAND_PATH } from '@feishu-cc/mod/protocol'
import { SETTLE_MS } from '../src/plugins/takeover/follow.ts'
import { CONFIG_DIR, registrationOf, ROOT, world } from './claude-code-world.ts'
import { FAKE_FEISHU_ROOT, fakeService } from './fake-feishu-service.ts'
import { machine, recordKey } from './fixtures/machine.ts'
import { scratch, standIn } from './helpers.ts'

const T = Date.UTC(2026, 11, 9, 8, 0, 0)
const TAKEOVER = fileURLToPath(new URL('../src/plugins/takeover/', import.meta.url))

/** The terminal of process `pid` on `sessionId`: Claude Code's record says so, and the mod registers it. */
async function terminalOn(w: ReturnType<typeof world>, sessionId: string, pid = 101): Promise<void> {
  machine.records.set(recordKey(CONFIG_DIR, pid), sessionId)
  await w.register(registrationOf(`i-${String(pid)}`, pid, T, { sessionId }))
}

/** A session taken over by `/feishu on` in its terminal, past the adapter's first check. */
async function takenOver(t: TestContext) {
  fakeService.reset()
  const root = join(scratch(t, ''), 'plugins')
  mkdirSync(root)
  standIn(root, TAKEOVER)
  const w = world(t, { installed: [CONFIG_DIR] }, [ROOT, FAKE_FEISHU_ROOT, root])
  await w.start()
  await terminalOn(w, 's-1')
  await w.walk(10_000)
  const line = await w.call(TERMINAL_COMMAND_PATH, { sessionId: 's-1', instanceId: 'i-101', args: 'on' })
  assert.deepEqual(line, { text: '飞书：已接管，话题在你和机器人的单聊里' })
  return w
}

/** Whether the card asking if the topic follows was sent. */
function asked(): boolean {
  return fakeService.side.posted.some(({ content }) => JSON.stringify(content).includes('takeover.follow'))
}

/** Lets the adapter's checks and the plugin's wait run, a second at a time, as on a clock that goes. */
async function past(w: ReturnType<typeof world>, ms: number): Promise<void> {
  for (let gone = 0; gone < ms; gone += 1000) {
    await w.walk(1000)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

test('/clear typed in the terminal: the adapter finds the old conversation closed, and the card asks', async (t) => {
  const w = await takenOver(t)
  await terminalOn(w, 's-2')
  await w.idle()
  await past(w, SETTLE_MS + 1000)
  assert.equal(asked(), true)
})

test('/clear typed while another terminal has the old conversation open: the topic stays with it, nothing asked', async (t) => {
  const w = await takenOver(t)
  await terminalOn(w, 's-1', 102)
  await terminalOn(w, 's-2')
  await w.idle()
  await past(w, SETTLE_MS + 1000)
  assert.equal(asked(), false)
  assert.equal(w.via().sessions.get('s-1')?.liveness, 'attached')
})
