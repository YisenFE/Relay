// A choice pressed on the card of a command answered in Feishu (src/plugins/inbound/choose.ts), where the bridge cannot
// take the command in; that it goes to the session is in inbound.test.ts.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PluginLog } from '../src/host/contract.ts'
import { choose, type ChooseParts } from '../src/plugins/inbound/choose.ts'

test('a command the bridge could not take in is logged, and the press is answered all the same', async () => {
  const logged = Promise.withResolvers<readonly unknown[]>()
  const parts = {
    log: {
      write: (...line: Parameters<PluginLog['write']>) => {
        logged.resolve(line)
      },
    },
    clock: { now: () => 5000 },
    inbound: { get: () => undefined, claim: () => Promise.reject(new Error('the store is gone')) },
    bindings: { get: () => ({ chatId: 'oc', threadId: 'omt', rootMessageId: 'om', sessionId: 's' }) },
    takeover: { get: () => ({ enabled: true }) },
  } as unknown as ChooseParts
  const action = { operator: 'ou', cardId: 'om_1', action: 'inbound.choose' }
  const answer = choose(parts, { ...action, value: { sessionId: 's', command: '/model opus' } })
  assert.match(JSON.stringify(answer), /已选：\/model opus/)
  const [level, event] = await logged.promise
  assert.deepEqual([level, event], ['error', 'choice.failed'])
  assert.match(JSON.stringify(choose(parts, { ...action, value: {} })), /没有切换/, 'a button of another build')
})
