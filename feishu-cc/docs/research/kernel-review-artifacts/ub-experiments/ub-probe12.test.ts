import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createKernel, host, KernelError } from './fixture.ts'

test('UB12 a loop with a chain of two dependents is refused with CYCLE naming the loop', async () => {
  const k = createKernel(host, { onError: () => {} })
  const err = await k.use([
    { name: 'x', version: '1.0.0', deps: ['y'] },
    { name: 'y', version: '1.0.0', deps: ['x'] },
    { name: 'a', version: '1.0.0', deps: ['y'] },
    { name: 'b', version: '1.0.0', deps: ['a'] },
  ]).then(() => undefined, (e: unknown) => e)
  console.log('error ->', String(err))
  assert.ok(err instanceof KernelError && err.code === 'CYCLE', String(err))
  assert.equal(err.message, 'ordering cycle: x → y → x')
})
