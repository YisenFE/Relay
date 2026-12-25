// The `claude-code` plugin's commands (M6 ticket 26; brief seam 1; spec §7.2 "先确认、后执行", "顺序", §4.3 "`confirm`
// 回 `void` 的各格"): the bridge started through its one entry on the plugin's fixture
// (test/claude-code-world.ts), messages queued from Feishu through the core's entry, the mod's starts, dones and
// registrations sent over the socket, and what came of them read from the answers, the core and the log.

import assert from 'node:assert/strict'
import { connect } from 'node:net'
import { type TestContext, test } from 'node:test'
import { type CommandResult, donePath, SESSIONS_PATH, startPath } from '@feishu-cc/mod/protocol'
import { MOD_TOKEN, registrationOf, type World, world } from './claude-code-world.ts'
import { atEnd } from './helpers.ts'

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** Takes `s-1` over and binds its topic: the topic. */
function topicOf(w: World): string {
  w.via().takeover.set('s-1', true, 'test')
  return w.bind('s-1')
}

/** Claims the message `key` in `topic`: where it went. */
async function claim(w: World, key: string, topic: string): Promise<string> {
  const claimed = await w.via().inbound.claim(w.message(key, topic))
  return claimed.outcome === 'first' ? claimed.state : claimed.outcome
}

/** The instance's start of the command, on `s-1`: the decision. */
function start(w: World, instanceId: string, commandId: string): Promise<unknown> {
  return w.call(startPath('s-1', commandId), { instanceId })
}

/** The instance's result of the command, on `s-1`: the answer. */
function done(w: World, instanceId: string, commandId: string, result: CommandResult): Promise<unknown> {
  return w.call(donePath('s-1', commandId), { instanceId, result })
}

/**
 * Where the message `key` stands: its state, its attempt, and its result's outcome, what it waits for, or the code of
 * why it failed.
 */
function where(w: World, key: string): [string | undefined, number | undefined, string | undefined] {
  const record = w.via().inbound.get(key)
  if (record === undefined) return [undefined, undefined, undefined]
  return [record.state, record.attempt, record.result?.outcome ?? record.waitingFor ?? record.reason?.code]
}

test('start: the newest instance of the registered holder is answered execute; a standby, an instance replaced, the same attempt asked again, void with the attempt queued again in its place', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T - 1))
  assert.equal(await claim(w, 'om_1', topicOf(w)), 'sent')
  assert.deepEqual(await start(w, 'i-2', 'om_1~1'), { decision: 'void', again: 'om_1~2' }, 'a standby')
  assert.deepEqual(where(w, 'om_1'), ['sent', 2, undefined])
  assert.deepEqual(await start(w, 'i-1', 'om_1~2'), { decision: 'execute' })
  assert.deepEqual(where(w, 'om_1'), ['submitting', 2, undefined])
  assert.deepEqual(
    await start(w, 'i-1', 'om_1~2'),
    { decision: 'void', again: 'om_1~3' },
    'asked again: it ran nothing',
  )
  await w.register(registrationOf('i-1b', 101, T, { loadSeq: 2 }))
  assert.deepEqual(await start(w, 'i-1', 'om_1~3'), { decision: 'void', again: 'om_1~4' }, 'replaced')
  assert.deepEqual(await start(w, 'i-1b', 'om_1~4'), { decision: 'execute' })
  assert.deepEqual(await start(w, 'i-1b', 'om_1~1'), { decision: 'void' }, 'an older attempt, confirmed now: no again')
})

test('start while the session is handed over: void for the old holder and for the member chosen and not registered, the message waiting for the handover; executed once the member chosen registered', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T - 1))
  const topic = topicOf(w)
  assert.equal(await claim(w, 'om_1', topic), 'sent')
  assert.equal(await claim(w, 'om_2', topic), 'sent')
  await w.leave('i-1')
  assert.deepEqual(await start(w, 'i-1', 'om_1~1'), { decision: 'void', again: 'om_1~2' }, 'the holder that left')
  assert.deepEqual(await start(w, 'i-2', 'om_2~1'), { decision: 'void', again: 'om_2~2' }, 'chosen, not registered')
  assert.deepEqual(
    [where(w, 'om_1'), where(w, 'om_2')],
    [
      ['queued', 2, 'handover'],
      ['queued', 2, 'handover'],
    ],
  )
  await w.register(registrationOf('i-2', 102, T - 1))
  assert.deepEqual(where(w, 'om_2'), ['sent', 2, undefined])
  assert.deepEqual(await start(w, 'i-2', 'om_1~2'), { decision: 'execute' })
  assert.deepEqual(await start(w, 'i-2', 'om_2~2'), { decision: 'execute' })
})

test('done: answered 200 every time, from whoever sends it; the first result is taken, one sent again or late changes nothing; one for an instance gone is the truth', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const topic = topicOf(w)
  assert.equal(await claim(w, 'om_1', topic), 'sent')
  assert.equal(await claim(w, 'om_2', topic), 'sent')
  assert.deepEqual(await start(w, 'i-1', 'om_1~1'), { decision: 'execute' })
  assert.deepEqual(await start(w, 'i-1', 'om_2~1'), { decision: 'execute' })
  assert.deepEqual(await done(w, 'i-1', 'om_1~1', { outcome: 'accepted' }), {})
  assert.deepEqual(await done(w, 'i-1', 'om_1~1', { outcome: 'dropped', reason: 'again' }), {})
  assert.deepEqual(await done(w, 'i-9', 'om_1~1', { outcome: 'failed', error: 'late' }), {})
  assert.deepEqual(where(w, 'om_1'), ['delivered', 1, 'accepted'])
  await w.register(registrationOf('i-1b', 101, T, { loadSeq: 2 }))
  assert.deepEqual(where(w, 'om_2'), ['unknown', 1, undefined], 'its instance was replaced')
  assert.deepEqual(await done(w, 'i-1', 'om_2~1', { outcome: 'ran', text: 'ok' }), {})
  assert.deepEqual(w.via().inbound.get('om_2')?.result, { outcome: 'ran', text: 'ok' })
  assert.deepEqual(where(w, 'om_2'), ['delivered', 1, 'ran'])
})

test('a registration reconciles what its instance confirmed: one it does not list is queued again as a new attempt, one running stays, a finished one is taken as reported', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const topic = topicOf(w)
  for (const key of ['om_1', 'om_2', 'om_3']) {
    assert.equal(await claim(w, key, topic), 'sent')
    assert.deepEqual(await start(w, 'i-1', `${key}~1`), { decision: 'execute' })
  }
  await w.register(
    registrationOf('i-1', 101, T, {
      unfinished: [
        { phase: 'running', id: 'om_2~1' },
        { phase: 'finished', id: 'om_3~1', result: { outcome: 'accepted' } },
      ],
    }),
  )
  assert.deepEqual(
    ['om_1', 'om_2', 'om_3'].map((key) => where(w, key)),
    [
      ['sent', 2, undefined],
      ['submitting', 1, undefined],
      ['delivered', 1, 'accepted'],
    ],
  )
})

test('a replaced instance’s registration: only its finished results are taken; what it confirmed and does not list stays unknown', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const topic = topicOf(w)
  for (const key of ['om_1', 'om_2']) {
    assert.equal(await claim(w, key, topic), 'sent')
    assert.deepEqual(await start(w, 'i-1', `${key}~1`), { decision: 'execute' })
  }
  await w.register(registrationOf('i-1b', 101, T, { loadSeq: 2 }))
  assert.deepEqual(
    await w.register(
      registrationOf('i-1', 101, T, {
        unfinished: [{ phase: 'finished', id: 'om_1~1', result: { outcome: 'ran' } }],
      }),
    ),
    { kind: 'replaced' },
  )
  assert.deepEqual(
    ['om_1', 'om_2'].map((key) => where(w, key)),
    [
      ['delivered', 1, 'ran'],
      ['unknown', 1, undefined],
    ],
  )
})

test('an abort’s id is the adapter’s own: its done and an unfinished naming it, whatever the result, are acknowledged and never reach the core; a message’s abort result is not reported either', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  assert.equal(await claim(w, 'om_1', topicOf(w)), 'sent')
  assert.deepEqual(await start(w, 'i-1', 'om_1~1'), { decision: 'execute' })
  assert.deepEqual(await start(w, 'i-1', 'abort:1'), { decision: 'void' })
  assert.deepEqual(await done(w, 'i-1', 'abort:1', { outcome: 'accepted' }), {})
  assert.deepEqual(await done(w, 'i-1', 'om_1~1', { outcome: 'stale' }), {})
  assert.deepEqual(await done(w, 'i-1', 'om_1~1', { outcome: 'aborted' }), {})
  await w.register(
    registrationOf('i-1', 101, T, {
      unfinished: [
        { phase: 'finished', id: 'abort:1', result: { outcome: 'ran' } },
        { phase: 'running', id: 'om_1~1' },
      ],
    }),
  )
  assert.deepEqual(w.lines('delivery.report-ignored'), [], 'the core was given nothing to ignore')
  assert.deepEqual(where(w, 'om_1'), ['submitting', 1, undefined])
  assert.deepEqual(await done(w, 'i-1', 'om_9~1', { outcome: 'accepted' }), {})
  assert.equal(w.lines('delivery.report-ignored').length, 1, 'a message’s id the core does not know reaches it')
})

/** A connection of the test's own to the bridge's socket: what to write on it, and what came back on it so far. */
interface Raw {
  readonly write: (bytes: string) => void
  readonly received: () => string
  /** Resolves once `count` answers of 200 came back in all. */
  readonly answered: (count: number) => Promise<void>
}

async function raw(t: TestContext, path: string): Promise<Raw> {
  const socket = connect(path)
  atEnd(t, () => {
    socket.destroy()
  })
  let text = ''
  let waiting: { readonly count: number; readonly resolve: () => void } | undefined
  const answers = (): number => (text.match(/HTTP\/1\.1 200/g) ?? []).length
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => {
    text += chunk
    if (waiting !== undefined && answers() >= waiting.count) waiting.resolve()
  })
  await new Promise((resolve) => socket.once('connect', resolve))
  return {
    write: (bytes) => socket.write(bytes),
    received: () => text,
    answered: (count) =>
      answers() >= count
        ? Promise.resolve()
        : new Promise((resolve) => {
            waiting = { count, resolve }
          }),
  }
}

/** A POST of `body` to `path` with the mod token, as bytes on the wire. */
function wire(path: string, body: unknown): string {
  const text = JSON.stringify(body)
  return `POST ${path} HTTP/1.1\r\nhost: bridge\r\nauthorization: Bearer ${MOD_TOKEN}\r\ncontent-type: application/json\r\ncontent-length: ${String(Buffer.byteLength(text))}\r\n\r\n${text}`
}

test('rule 14: a registration and a start of one instance pipelined on one connection are handled in order: 200 pairs, none out of order', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const topic = topicOf(w)
  const connection = await raw(t, w.socket)
  const pairs = 200
  for (let n = 0; n < pairs; n++) {
    const key = `om_${String(n)}`
    assert.equal(await claim(w, key, topic), 'sent')
    connection.write(
      wire(SESSIONS_PATH, registrationOf('i-1', 101, T)) + wire(startPath('s-1', `${key}~1`), { instanceId: 'i-1' }),
    )
    await connection.answered(2 * (n + 1))
    assert.deepEqual(await done(w, 'i-1', `${key}~1`, { outcome: 'accepted' }), {})
  }
  assert.equal((connection.received().match(/"decision":"execute"/g) ?? []).length, pairs)
  const out = Array.from({ length: pairs }, (_, n) => where(w, `om_${String(n)}`)).filter(
    ([state, attempt]) => state !== 'delivered' || attempt !== 1,
  )
  assert.deepEqual(out, [], 'a registration handled after its start would have queued the command again')
})
