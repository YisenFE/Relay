// 叫号机 and what a session taken over shows in its topic, together (spec §12.3): the `render` and `next-in-line` plugins
// as they ship on the `claude-code` adapter, whose transcript and mod are the test's (test/claude-code-world.ts), and
// the fake Feishu. The person has gone; the phone rings for the end of the turn once, in the topic or from the queue.

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { eventsPath } from '@feishu-cc/mod/protocol'
import { CONFIG_DIR, registrationOf, ROOT, world } from './claude-code-world.ts'
import { FAKE_FEISHU_ROOT, fakeService } from './fake-feishu-service.ts'
import { AT_COMPUTER, person } from './fixtures/presence.ts'
import { transcripts } from './fixtures/transcript-files.ts'
import { topicOf, wired } from './fixtures/wired.ts'
import { scratch, sleep, standIn } from './helpers.ts'

const FILE = `${CONFIG_DIR}/projects/p/s-1.jsonl`
const PLUGINS = [
  '../src/plugins/render/',
  'fixtures/wiring-plugins/maker/',
  'fixtures/next-in-line-plugins/next-in-line/',
].map((path) => fileURLToPath(new URL(path, import.meta.url)))

const LONG = '这是一段很长的回答，写了很多字。'.repeat(120)

/** A session taken over whose turn the person began as they left, unless they `stay`, and the hands of the test on it. */
async function begun(t: TestContext, stay = false) {
  fakeService.reset()
  wired.making = topicOf
  const root = join(scratch(t, ''), 'p')
  mkdirSync(root)
  for (const dir of PLUGINS) standIn(root, dir)
  const w = world(t, {}, [ROOT, FAKE_FEISHU_ROOT, root])
  await w.start()
  let [entries, seq] = [0, 0]
  const write = (type: string, fields: Readonly<Record<string, unknown>>): void => {
    entries += 1
    const parentUuid = entries === 1 ? null : `u-${String(entries - 1)}`
    const timestamp = new Date(w.clock.now()).toISOString()
    transcripts.append(FILE, JSON.stringify({ type, uuid: `u-${String(entries)}`, parentUuid, timestamp, ...fields }))
  }
  const mod = async (...events: readonly object[]): Promise<void> => {
    const numbered = events.map((event) => ({ ...event, seq: (seq += 1) }))
    await w.call(eventsPath('s-1'), { instanceId: 'i-1', events: numbered })
    await w.idle()
  }
  const pass = async (ms: number, step = 200): Promise<void> => {
    for (let gone = 0; gone < ms; gone += step) {
      await w.walk(step)
      await sleep(1)
    }
  }
  transcripts.files.set(FILE, [])
  await w.register(registrationOf('i-1', 101, w.clock.now(), { seq: 0 }))
  await w.idle()
  w.via().takeover.set('s-1', true, 'test')
  const { rootMessageId, chatId, threadId } = topicOf('s-1')
  fakeService.side.place(rootMessageId, chatId, threadId)
  await w.via().bindings.ensure('s-1')
  await pass(2000)
  await mod({ kind: 'activity', activity: { status: 'busy' } }, { kind: 'turn.start', turnId: 't-1', promptId: 'p-1' })
  write('user', { promptId: 'p-1', turnOrigin: 'human', sentAtMs: w.clock.now(), message: { content: '修一下' } })
  const leaves = (): void => {
    const from = w.clock.now()
    Object.defineProperty(person, 'now', {
      configurable: true,
      enumerable: true,
      get: () => ({ locked: true, idleMs: w.clock.now() - from }),
    })
  }
  if (!stay) leaves()
  t.after(() => {
    Object.defineProperty(person, 'now', { configurable: true, enumerable: true, writable: true, value: AT_COMPUTER })
  })
  await pass(1000)
  return {
    pass,
    leaves,
    /** Something said, and a call that takes a minute. */
    calls: async (): Promise<void> => {
      write('assistant', { message: { content: [{ type: 'text', text: '先跑一遍测试。' }] } })
      write('assistant', {
        message: { content: [{ type: 'tool_use', id: 'c-1', name: 'Bash', input: { command: 'npm test' } }] },
      })
      await pass(60_000, 1000)
      const result = { type: 'tool_result', tool_use_id: 'c-1', is_error: false, content: '' }
      write('user', {
        promptId: 'p-1',
        toolUseResult: { stdout: 'ok', stderr: '' },
        message: { content: [result] },
      })
      await pass(1000)
    },
    /** `text` typed over 20 s, as the mod reports it. */
    types: async (text: string): Promise<void> => {
      const size = Math.ceil(text.length / 40)
      for (let at = 0; at < text.length; at += size) {
        await mod({ kind: 'text', turnId: 't-1', text: text.slice(at, at + size) })
        await pass(500)
      }
    },
    /** The turn ends with `text`; the mark of its end comes once its hooks ran, the session idle after it. */
    answers: async (text: string): Promise<void> => {
      write('assistant', { message: { stop_reason: 'end_turn', content: [{ type: 'text', text }] } })
      await mod({ kind: 'turn.complete', turnId: 't-1', reason: 'answer' })
      await pass(2300, 100)
      write('system', { subtype: 'turn_duration', durationMs: 63_000 })
      await mod({ kind: 'activity', activity: { status: 'idle' } })
    },
    /** The turn fails, which its card says; a message of its own has the phone ring. */
    fails: async (): Promise<void> => {
      await mod(
        { kind: 'turn.complete', turnId: 't-1', reason: 'error' },
        { kind: 'activity', activity: { status: 'idle' } },
      )
    },
    /** How often the phone rang in the session's topic, and for the queue: of its cards the first is silent. */
    rings: (): readonly [topic: number, queue: number] => {
      const topics = fakeService.side.posted.flatMap((message) => message.threadId ?? [])
      const own = topics.filter((one) => one === threadId).length
      return [own, Math.max(0, topics.length - own - 1)]
    },
  }
}

test('an answer after a call is a message of its own, which rings: the queue does not', async (t) => {
  const w = await begun(t)
  await w.calls()
  const [before] = w.rings()
  await w.answers('改好了。')
  await w.pass(20 * 60_000, 5000)
  assert.deepEqual(w.rings(), [before + 1, 0])
})

test('a long answer rings as its card comes, while it is still written: the queue does not', async (t) => {
  const w = await begun(t)
  await w.calls()
  const [before] = w.rings()
  await w.types(LONG)
  await w.answers(LONG)
  await w.pass(20 * 60_000, 5000)
  assert.deepEqual(w.rings(), [before + 1, 0])
})

test('a long answer that rang as they sat there, and is written on after they left, is rung for by the queue', async (t) => {
  const w = await begun(t, true)
  await w.calls()
  const [before] = w.rings()
  await w.types(LONG)
  assert.deepEqual(w.rings(), [before + 1, 0])
  w.leaves()
  await w.pass(120_000, 1000)
  await w.answers(LONG)
  await w.pass(20 * 60_000, 5000)
  assert.deepEqual(w.rings(), [before + 1, 1])
})

test('an answer put on the card that said the turn ran rings for nobody: the queue does', async (t) => {
  const w = await begun(t)
  await w.pass(60_000, 1000)
  assert.deepEqual(w.rings(), [1, 0])
  await w.answers('想好了：这么做。')
  await w.pass(20 * 60_000, 5000)
  assert.deepEqual(w.rings(), [1, 1])
})

test('a turn that fails says so in a message of its own, which rings: the queue does not', async (t) => {
  const w = await begun(t)
  await w.calls()
  const [before] = w.rings()
  await w.fails()
  await w.pass(20 * 60_000, 5000)
  assert.deepEqual(w.rings(), [before + 1, 0])
})
