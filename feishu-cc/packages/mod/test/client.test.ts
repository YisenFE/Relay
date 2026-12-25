import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BridgeClient, BridgeError, type HttpRequest } from '../src/client.ts'
import { CALL_TIMEOUT_MS, POLL_HOLD_MS, POLL_TIMEOUT_MS, PROTOCOL_VERSION } from '../src/protocol.ts'

function clientAnswering(status: number, text: string, sent: HttpRequest[] = []): BridgeClient {
  return new BridgeClient((request) => {
    sent.push(request)
    return Promise.resolve({ status, text })
  }, 'tok')
}

async function refusal(call: Promise<unknown>): Promise<BridgeError> {
  try {
    await call
  } catch (error) {
    if (error instanceof BridgeError) return error
    throw error
  }
  return assert.fail('the call succeeded')
}

test('an answer other than 200 is refused, whatever its body, with the start of the body in the message', async () => {
  const body = `{"protocol":${String(PROTOCOL_VERSION)},"bridgeVersion":"1"}${'x'.repeat(300)}`
  const error = await refusal(clientAnswering(500, body).hello({ protocol: PROTOCOL_VERSION, modVersion: '0' }))
  assert.equal(error.kind, 'refused')
  assert.equal(error.message, `/hello: HTTP 500 ${body.slice(0, 200)}`)
  const ok = await refusal(
    clientAnswering(204, '{"protocol":1,"bridgeVersion":"1"}').hello({ protocol: 1, modVersion: '0' }),
  )
  assert.equal(ok.kind, 'refused')
})

test('a body that is not the protocol is refused, naming the endpoint and the field', async () => {
  const error = await refusal(clientAnswering(200, '{"protocol":"1"}').hello({ protocol: 1, modVersion: '0' }))
  assert.equal(error.kind, 'refused')
  assert.equal(error.message, '/hello: protocol: expected an integer')
})

test('a poll may take as long as the bridge holds it, other calls do not', async () => {
  const sent: HttpRequest[] = []
  const client = clientAnswering(200, '{"kind":"register"}', sent)
  await client.poll('s', { instanceId: 'i', role: 'standby', takeover: false, held: [], running: [] })
  assert.ok(POLL_TIMEOUT_MS > POLL_HOLD_MS)
  assert.equal(sent[0]?.timeoutMs, POLL_TIMEOUT_MS)
  await client.leave('s', { instanceId: 'i' })
  const [, left] = sent
  assert.deepEqual([left?.path, left?.timeoutMs], ['/sessions/s/leave', CALL_TIMEOUT_MS])
  await refusal(client.hello({ protocol: 1, modVersion: '0' }))
  const [, , hello] = sent
  assert.ok(hello)
  assert.equal(hello.timeoutMs, CALL_TIMEOUT_MS)
  assert.equal(hello.headers['content-type'], 'application/json')
  assert.equal(hello.body, '{"protocol":1,"modVersion":"0"}')
})

test('a bridge of another protocol version is incompatible, not refused', async () => {
  const answer = JSON.stringify({ protocol: PROTOCOL_VERSION + 1, bridgeVersion: '9' })
  const error = await refusal(clientAnswering(200, answer).hello({ protocol: PROTOCOL_VERSION, modVersion: '0' }))
  assert.equal(error.kind, 'incompatible')
  assert.equal(error.message, `/hello: the bridge speaks protocol ${String(PROTOCOL_VERSION + 1)}`)
})
