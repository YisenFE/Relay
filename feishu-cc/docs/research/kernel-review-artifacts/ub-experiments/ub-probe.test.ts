import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deferred, host, mk, room, until, type KernelError } from './fixture.ts'

test('UB28 root.close() while a new plugin activates: the plugin ends disabled', async () => {
  const { k } = mk({ setup: 2000 })
  const gate = deferred()
  let started = false
  const p = host.plugin({ name: 'p', version: '1', async setup() { started = true; await gate.promise } })
  const using = k.use(p).then(() => 'ok', (e: KernelError) => e.code)
  await until(() => started)
  await k.root.close()
  gate.resolve()
  console.log('use() ->', await using)
  await k.settled()
  assert.equal(k.explain().plugins[0].state, 'disabled')
})

test('UB51 a room closed while an upgrade stages elsewhere: the new version is never built in it', async () => {
  const { k } = mk({ setup: 2000 })
  const gate = deferred()
  let waiting = false
  const calls: string[] = []
  const p = (v: string, slow: boolean) => host.plugin({
    name: 'p', version: v,
    async room(r: { id: string }) { calls.push(`${r.id}@${v}`); if (slow && r.id === 'r1') { waiting = true; await gate.promise } },
  })
  await k.use(p('1', false))
  await k.root.open(room, { id: 'r1' }, 'r1')
  const r2 = await k.root.open(room, { id: 'r2' }, 'r2')
  const upgrading = k.use(p('2', true)).then(() => 'ok', (e: KernelError) => e.code)
  await until(() => waiting)
  await r2.close()
  gate.resolve()
  console.log('upgrade ->', await upgrading)
  await k.settled()
  assert.ok(!calls.includes('r2@2'), calls.join(', '))
})
