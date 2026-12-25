// The local socket man in the middle of M6's acceptance run (ticket 36; spec §19 "M6 的验收运行器", §21 V23), between
// the mod and the bridge, against a fake bridge: an HTTP server on a Unix socket of the test's that records what reached
// it and answers when the test lets it. Requests go to the man in the middle as the mod sends them (helpers.ts, `post`).
// Its clock is the test's (`now`), so that the gaps it measures are the test's numbers.

import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { donePath, HELLO_PATH, pollPath } from '@feishu-cc/mod/protocol'
import { type MitmRecord, SocketMitm } from './acceptance-mitm.ts'
import { atEnd, type Hooks, post, scratch, sleep, until } from './helpers.ts'

/** A request as the fake bridge took it. */
interface Taken {
  readonly method: string
  readonly path: string
  readonly authorization: string | undefined
  readonly body: string
}

/** How the fake bridge answers a request: a status, a body, and when, once `when` resolves. */
interface Answering {
  readonly status: number
  readonly body: string
  readonly when?: Promise<unknown>
}

/** A fake bridge on `socket`: every request it took, in order; `answer` says how it answers each. */
async function fakeBridge(t: Hooks, socket: string, answer: (taken: Taken) => Answering) {
  const taken: Taken[] = []
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const one = {
        method: request.method ?? '',
        path: request.url ?? '',
        authorization: request.headers.authorization,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      taken.push(one)
      const how = answer(one)
      void Promise.resolve(how.when).then(() => {
        response.writeHead(how.status, { 'content-type': 'application/json', 'x-fake-bridge': 'yes' })
        response.end(how.body)
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  atEnd(t, async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  return taken
}

/** A man in the middle on `<dir>/m.sock` before the bridge on `<dir>/b.sock`, on the clock `now`, closed at the end. */
async function mitmOf(t: Hooks, dir: string, now: () => number = Date.now): Promise<SocketMitm> {
  const mitm = await SocketMitm.start({ listen: join(dir, 'm.sock'), bridge: join(dir, 'b.sock'), now })
  atEnd(t, () => mitm.close())
  return mitm
}

/** The records of `kind`, without their time. */
function kinds(records: readonly MitmRecord[], kind: MitmRecord['kind']): Omit<MitmRecord, 'at'>[] {
  return records.filter((record) => record.kind === kind).map(({ at: _at, ...rest }) => rest)
}

test('the man in the middle passes each request on to the bridge as it came, and the answer back as it came, and records both in order', async (t) => {
  const dir = scratch(t, '/m.sock')
  const taken = await fakeBridge(t, join(dir, 'b.sock'), (one) =>
    one.path === HELLO_PATH
      ? { status: 200, body: '{"protocol":3,"bridgeVersion":"0.0.0"}' }
      : { status: 401, body: 'not yours' },
  )
  const mitm = await mitmOf(t, dir)
  const hello = await post(join(dir, 'm.sock'), HELLO_PATH, 'tok', 'POST', '{"protocol":3,"modVersion":"1.2.3"}')
  assert.deepEqual([hello.status, hello.body], [200, '{"protocol":3,"bridgeVersion":"0.0.0"}'])
  const refused = await post(join(dir, 'm.sock'), '/admin/x', undefined, 'POST', 'plain text')
  assert.deepEqual([refused.status, refused.body], [401, 'not yours'])
  assert.deepEqual(taken, [
    { method: 'POST', path: HELLO_PATH, authorization: 'Bearer tok', body: '{"protocol":3,"modVersion":"1.2.3"}' },
    { method: 'POST', path: '/admin/x', authorization: undefined, body: 'plain text' },
  ])
  assert.deepEqual(
    mitm.records.map(({ at: _at, ...rest }) => rest),
    [
      { kind: 'request', n: 1, method: 'POST', path: HELLO_PATH, body: { protocol: 3, modVersion: '1.2.3' } },
      { kind: 'answer', n: 1, status: 200, body: { protocol: 3, bridgeVersion: '0.0.0' }, handed: true },
      { kind: 'request', n: 2, method: 'POST', path: '/admin/x', body: 'plain text' },
      { kind: 'answer', n: 2, status: 401, body: 'not yours', handed: true },
    ],
  )
})

test('a long poll the bridge holds is held through the man in the middle, and answered once the bridge answers it', async (t) => {
  const dir = scratch(t, '/m.sock')
  const { promise: answered, resolve: answer } = Promise.withResolvers<undefined>()
  const poll = '{"kind":"holder","takeover":true,"commands":[]}'
  await fakeBridge(t, join(dir, 'b.sock'), () => ({ status: 200, body: poll, when: answered }))
  await mitmOf(t, dir)
  let back: string | undefined
  const asked = post(join(dir, 'm.sock'), pollPath('s-1'), 'tok', 'POST', '{"instanceId":"i-1"}').then((reply) => {
    back = reply.body
  })
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(back, undefined, 'no answer while the bridge holds the poll')
  answer(undefined)
  await asked
  assert.equal(back, poll)
})

test('a done held by its command ID reaches the bridge only once it is released, and is answered then; others pass meanwhile', async (t) => {
  const dir = scratch(t, '/m.sock')
  const taken = await fakeBridge(t, join(dir, 'b.sock'), () => ({ status: 200, body: '{}' }))
  const mitm = await mitmOf(t, dir)
  mitm.hold('c-1')
  const body = '{"instanceId":"i-1","result":{"outcome":"accepted"}}'
  let heldBack: number | undefined
  const held = post(join(dir, 'm.sock'), donePath('s-1', 'c-1'), 'tok', 'POST', body).then((reply) => {
    heldBack = reply.status
  })
  await until(() => mitm.records.some((record) => record.kind === 'held'))
  const other = await post(join(dir, 'm.sock'), donePath('s-1', 'c-2'), 'tok', 'POST', body)
  assert.equal(other.status, 200)
  assert.deepEqual(
    taken.map((one) => one.path),
    [donePath('s-1', 'c-2')],
  )
  assert.equal(heldBack, undefined)
  await mitm.release('c-1')
  await held
  assert.equal(heldBack, 200)
  assert.deepEqual(
    taken.map((one) => one.path),
    [donePath('s-1', 'c-2'), donePath('s-1', 'c-1')],
  )
  assert.deepEqual(kinds(mitm.records, 'held'), [{ kind: 'held', n: 1, commandId: 'c-1' }])
  assert.deepEqual(kinds(mitm.records, 'released'), [{ kind: 'released', n: 1, commandId: 'c-1' }])
  const again = await post(join(dir, 'm.sock'), donePath('s-1', 'c-1'), 'tok', 'POST', body)
  assert.equal(again.status, 200, 'released, the command is no longer held')
})

test('the gap measured runs from the moment the holder’s poll was answered to the mod until its next poll arrives: a poll hanging 25 s is not counted, the 3 s after its answer are', async (t) => {
  const dir = scratch(t, '/m.sock')
  let clock = 0
  const answers = new Map<string, { body: string; when: PromiseWithResolvers<undefined> }>()
  /** The bridge's answer to the next poll of `instanceId`, given once `answerPoll` is called. */
  const nextPoll = (instanceId: string, kind: string): (() => void) => {
    const when = Promise.withResolvers<undefined>()
    answers.set(instanceId, { body: JSON.stringify({ kind }), when })
    return () => {
      when.resolve(undefined)
    }
  }
  await fakeBridge(t, join(dir, 'b.sock'), (one) => {
    const instanceId = (JSON.parse(one.body) as { instanceId: string }).instanceId
    const how = answers.get(instanceId)
    assert.ok(how !== undefined)
    return { status: 200, body: how.body, when: how.when.promise }
  })
  const mitm = await mitmOf(t, dir, () => clock)
  const socket = join(dir, 'm.sock')
  const poll = (instanceId: string, limitMs?: number) =>
    post(socket, pollPath('s-1'), 'tok', 'POST', JSON.stringify({ instanceId }), false, limitMs)
  const count = (kind: MitmRecord['kind']) => mitm.records.filter((record) => record.kind === kind).length
  // The holder's poll hangs 25 s, is answered at 25 s, and the next arrives at 28 s: 3 s.
  let answer = nextPoll('i-1', 'holder')
  const first = poll('i-1')
  await until(() => count('request') === 1)
  clock = 25_000
  answer()
  await first
  clock = 28_000
  answer = nextPoll('i-1', 'standby')
  const second = poll('i-1')
  await until(() => count('gap') === 1)
  assert.deepEqual(mitm.longestGap(), {
    sessionId: 's-1',
    instanceId: 'i-1',
    answeredAt: 25_000,
    arrivedAt: 28_000,
    ms: 3000,
  })
  // Answered standby: the next poll, 10 s later, is no holder's poll and counts nothing.
  clock = 30_000
  answer()
  await second
  clock = 40_000
  answer = nextPoll('i-1', 'holder')
  await assert.rejects(poll('i-1', 50), 'the mod gives up on this poll')
  await sleep(100) // until the man in the middle saw the connection close
  // Answered holder once the mod gave up on the poll: never handed to it, so its next poll counts nothing either.
  clock = 41_000
  answer()
  await until(() => count('answer') === 3)
  clock = 45_000
  answer = nextPoll('i-1', 'standby')
  const fourth = poll('i-1')
  await until(() => count('request') === 4)
  answer()
  await fourth
  // Another instance holding, answered at 50 s and polling again at 51 s: 1 s, shorter than the 3 s.
  answer = nextPoll('i-2', 'holder')
  clock = 49_000
  const other = poll('i-2')
  await until(() => count('request') === 5)
  clock = 50_000
  answer()
  await other
  clock = 51_000
  answer = nextPoll('i-2', 'standby')
  const last = poll('i-2')
  await until(() => count('gap') === 2)
  answer()
  await last
  assert.deepEqual(kinds(mitm.records, 'gap'), [
    { kind: 'gap', sessionId: 's-1', instanceId: 'i-1', answeredAt: 25_000, arrivedAt: 28_000, ms: 3000 },
    { kind: 'gap', sessionId: 's-1', instanceId: 'i-2', answeredAt: 50_000, arrivedAt: 51_000, ms: 1000 },
  ])
  assert.deepEqual(
    kinds(mitm.records, 'answer').map((record) => 'handed' in record && record.handed),
    [true, true, false, true, true, true],
  )
  assert.equal(mitm.longestGap()?.ms, 3000)
})

test('a request the bridge cannot be reached for is cut, as a bridge that is not there would: the mod gets no answer, and the record says why', async (t) => {
  const dir = scratch(t, '/m.sock')
  const mitm = await mitmOf(t, dir)
  await assert.rejects(post(join(dir, 'm.sock'), HELLO_PATH, 'tok', 'POST', '{}'))
  const cut = kinds(mitm.records, 'cut')
  assert.equal(cut.length, 1)
  assert.match(JSON.stringify(cut[0]), /ENOENT|ECONNREFUSED/)
})
