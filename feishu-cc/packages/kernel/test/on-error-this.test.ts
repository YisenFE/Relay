// The host's onError, written as a method of the options object, runs on that object, as KernelOptions declares it
// (found by feishu-cc ticket 42's lint review: it ran on the kernel's internal runtime object).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createKernel, host, type KernelError } from './fixture.ts'

test('OE1 §3.4: an onError written as a method sees the options object as this, not the kernel', async () => {
  const seen: unknown[] = []
  const options = {
    reported: [] as KernelError[],
    onError(this: unknown, e: KernelError) {
      seen.push(this)
      ;(this as typeof options).reported.push(e)
    },
  }
  const k = createKernel(host, options)
  await k.use(
    host.plugin({
      name: 'n',
      version: '1.0.0',
      note: () => {
        throw new Error('note broke')
      },
    }),
  )
  await k.root.call(host.note, 'x')
  assert.equal(seen.length, 1)
  assert.equal(seen[0], options)
  assert.equal(options.reported[0]?.culprit.plugin, 'n')
})
