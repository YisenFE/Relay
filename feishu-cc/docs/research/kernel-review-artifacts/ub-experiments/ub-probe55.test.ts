import assert from 'node:assert/strict'
import { test } from 'node:test'
import { host, mk } from './fixture.ts'

test('UB55 a batch upgrade listed out of order still runs setups in prospective order', async () => {
  const { k } = mk()
  const log: string[] = []
  const a = (v: string) => host.plugin({ name: 'a', version: v, setup() { log.push(`a@${v}`) } })
  const b = (v: string) => host.plugin({ name: 'b', version: v, deps: ['a'], setup() { log.push(`b@${v}`) } })
  await k.use([a('1'), b('1')])
  log.length = 0
  await k.use([b('2'), a('2')])
  assert.deepEqual(log, ['a@2', 'b@2'])
})
