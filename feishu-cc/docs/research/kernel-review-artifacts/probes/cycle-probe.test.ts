// order.ts computeOrder: the cycle-naming walk follows OUTGOING edges through the leftover graph. A leftover node
// downstream of a cycle (a dependent of a cycle member) may have no outgoing edge into the leftover set.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createKernel, defineHost, KernelError } from '/private/tmp/claude-501/s/647837354025/scratchpad/kernel-eval/packages/kernel/src/index.ts'
import { computeOrder } from '/private/tmp/claude-501/s/647837354025/scratchpad/kernel-eval/packages/kernel/src/order.ts'

const host = defineHost({})

test('C0 control: a plain two-plugin cycle is reported as CYCLE', async () => {
  const k = createKernel(host, { onError: () => {} })
  const err = await k.use([
    { name: 'x', version: '1.0.0', deps: ['y'] },
    { name: 'y', version: '1.0.0', deps: ['x'] },
  ]).then(() => undefined, (e: unknown) => e)
  assert.ok(err instanceof KernelError && err.code === 'CYCLE', String(err))
  console.log('   C0:', (err as KernelError).message)
})

test('C1 a cycle x<->y plus a dependent a of y: use() rejects with a raw TypeError instead of CYCLE', async () => {
  const k = createKernel(host, { onError: () => {} })
  const err = await k.use([
    { name: 'x', version: '1.0.0', deps: ['y'] },
    { name: 'y', version: '1.0.0', deps: ['x'] },
    { name: 'a', version: '1.0.0', deps: ['y'] },
  ]).then(() => undefined, (e: unknown) => e)
  console.log('   C1:', String(err), '| rejected listed:', JSON.stringify(k.explain().rejected))
  assert.ok(err instanceof TypeError && !(err instanceof KernelError), String(err))
})

test('C2 same with ordering edges only (after), names chosen so the walk starts on a cycle member', async () => {
  const k = createKernel(host, { onError: () => {} })
  // m after n, n after m: cycle; z after n: z is downstream. Walk starts at 'm' (first leftover), goes m -> n,
  // then from n the sorted outgoing edges into the leftover set are [m, z]: picks 'm' -> cycle found. Control case.
  const err = await k.use([
    { name: 'm', version: '1.0.0', after: ['n'] },
    { name: 'n', version: '1.0.0', after: ['m'] },
    { name: 'z', version: '1.0.0', after: ['n'] },
  ]).then(() => undefined, (e: unknown) => e)
  console.log('   C2:', String(err))
})

test('C3 the walk can also wander from a cycle member into a downstream sink', () => {
  // q <-> r cycle; r -> b (b after r). Leftover sorted: [b, q, r] -> starts at b: no outgoing edge -> undefined.
  // Start on a member instead: rename so the member sorts first and its first outgoing edge is the sink.
  const defs = new Map<string, { after?: string[] }>([
    ['c', { after: ['d'] }], // d -> c
    ['d', { after: ['c'] }], // c -> d : cycle c <-> d
    ['ca', { after: ['c'] }], // c -> ca : ca is a sink downstream of c, and sorts before d
  ])
  let out: unknown
  try { out = computeOrder(defs) } catch (e) { out = e }
  console.log('   C3:', out instanceof Error ? `${out.constructor.name}: ${out.message}` : JSON.stringify(out))
  assert.ok(out instanceof TypeError, JSON.stringify(out))
})
