// What a press on "中断" comes to (src/ui/interrupt.ts) while the bridge does not know which turn runs; the presses that
// interrupt one, and those that come too late, are in render.test.ts.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DeliveryService, Session } from '../src/host/contract.ts'
import { interrupt, interruptTurn } from '../src/ui/interrupt.ts'

test('while it is not known which turn runs, no button says that its turn ended, nor ends one', async () => {
  const asked: string[] = []
  const delivery = {
    cancel: (_: string, promptId: string) => {
      asked.push(promptId)
      return Promise.resolve({ outcome: 'ended' })
    },
  } as unknown as DeliveryService
  const session = { sessionId: 's', liveness: 'attached', state: 'busy', promptId: null } as unknown as Session
  const unknown = { why: '还不知道它在跑哪个回合，没能中断。过 10 秒再试，或到终端里按 Esc' }
  assert.deepEqual(await interrupt(session, delivery), unknown)
  assert.deepEqual(await interruptTurn(session, 'p-1', delivery), unknown)
  assert.deepEqual(asked, [])
  const ended = { why: '这个回合已经结束' }
  assert.deepEqual(await interruptTurn({ ...session, state: 'idle' }, 'p-1', delivery), ended)
  assert.deepEqual(await interruptTurn(undefined, 'p-1', delivery), ended, 'a session the bridge does not have')
  assert.deepEqual(asked, ['p-1'])
})
