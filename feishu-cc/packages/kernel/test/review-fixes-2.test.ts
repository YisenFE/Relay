// Regression tests for the code review's kernel fixes. Each asserts the FIXED behaviour; the matching probes in
// review/probes/ assert the old behaviour against the unmodified source.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createKernel, defineHost, scope, KernelError } from '@excitedjs/dreamux-kernel'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const host = defineHost({ room: scope<Record<string, never>>('room') })

test('RF1 a loop plus a dependent of the loop is refused with CYCLE naming the loop, and listed as rejected', async () => {
  const k = createKernel(host, { onError: () => {} })
  const err = await k
    .use([
      host.plugin({ name: 'x', version: '1.0.0', deps: ['y'] }),
      host.plugin({ name: 'y', version: '1.0.0', deps: ['x'] }),
      host.plugin({ name: 'a', version: '1.0.0', deps: ['y'] }),
    ])
    .then(
      () => undefined,
      (e: unknown) => e,
    )
  assert.ok(err instanceof KernelError && err.code === 'CYCLE', String(err))
  assert.equal(err.message, 'ordering cycle: x → y → x')
  assert.deepEqual(
    k.explain().rejected.map((r) => r.name),
    ['x'],
  )
  assert.deepEqual(k.explain().plugins, [])
})

const slowRoom = (log: string[]) =>
  host.plugin({
    name: 'p',
    version: '1.0.0',
    async room() {
      await sleep(50)
      return {
        dispose: async () => {
          log.push('dispose-start')
          await sleep(50)
          log.push('dispose-end')
        },
      }
    },
  })

test('RF2a settled() waits for a fragment built after its plugin was disabled', async () => {
  const log: string[] = []
  const k = createKernel(host, { onError: () => {} })
  await k.use(slowRoom(log))
  const opening = k.root.open(host.room, {}, 'r1')
  await sleep(10)
  await k.disable('p')
  await opening
  await k.settled()
  log.push('settled')
  assert.deepEqual(log, ['dispose-start', 'dispose-end', 'settled'])
})

test('RF2b shutdown: settled() after root.close() waits for a fragment built during the close', async () => {
  const log: string[] = []
  const k = createKernel(host, { onError: () => {} })
  await k.use(slowRoom(log))
  const opening = k.root.open(host.room, {}, 'r1').catch(() => undefined)
  await sleep(10)
  await k.root.close()
  await opening
  await k.settled()
  log.push('settled')
  assert.deepEqual(log, ['dispose-start', 'dispose-end', 'settled'])
})

const handlePlugin = (state: { held: number; max: number }) =>
  host.plugin({
    name: 'p',
    version: '1.0.0',
    async room() {
      state.held++
      state.max = Math.max(state.max, state.held) // an exclusive handle (a port, a lock)
      await sleep(50)
      return {
        dispose: async () => {
          await sleep(30)
          state.held--
        },
      }
    },
  })

test('RF2c enable() after the late fragment was built waits for it to release its handle', async () => {
  const state = { held: 0, max: 0 }
  const k = createKernel(host, { onError: () => {} })
  await k.use(handlePlugin(state))
  const opening = k.root.open(host.room, {}, 'r1')
  await sleep(10)
  await k.disable('p')
  await opening // the late fragment is built now, and handed to retirement
  await k.enable('p') // the new generation builds in r1 only after the old one released it
  await k.settled()
  assert.equal(state.max, 1, `max=${state.max}`)
})

test('RF2d enable() while the old build is still running: the new generation waits for the old handle too', async () => {
  const state = { held: 0, max: 0 }
  const k = createKernel(host, { onError: () => {} })
  await k.use(handlePlugin(state))
  const opening = k.root.open(host.room, {}, 'r1')
  await sleep(10)
  await k.disable('p')
  await k.enable('p') // the old build in r1 is still running here
  await opening
  await sleep(150)
  await k.settled()
  assert.equal(state.max, 1, `max=${state.max}`)
})

test('RF3 a setup that settles after its timeout: an error from its late dispose reaches onError', async () => {
  const errors: KernelError[] = []
  const k = createKernel(host, { setupTimeoutMs: 20, onError: (e) => errors.push(e) })
  await k
    .use(
      host.plugin({
        name: 'late',
        version: '1.0.0',
        async setup() {
          await sleep(60)
          return {
            dispose() {
              throw new Error('dispose blew up')
            },
          }
        },
      }),
    )
    .catch(() => undefined)
  await sleep(100)
  const late = errors.find((e) => e.phase === 'dispose')
  assert.ok(late, errors.map((e) => `${e.code}/${e.phase}`).join(', '))
  assert.equal(late.plugin, 'late')
  assert.match(late.message, /dispose blew up/)
})
