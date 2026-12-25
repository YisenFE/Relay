// Probes for suspected defects found by reading the kernel source. Each test asserts the SUSPECTED behaviour:
// a passing test confirms the finding; a failing test refutes it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createKernel, defineHost, scope, hook, KernelError } from '/private/tmp/claude-501/s/647837354025/scratchpad/kernel-eval/packages/kernel/src/index.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const host = defineHost({ room: scope<Record<string, never>>('room'), ping: hook.notify<[]>('ping') })

// Runtime.attach releases a late-built fragment with `void this.release(...)`: not in `jobs`, not in `draining`.
test('P1a settled() resolves before a scope fragment, built while its plugin was disabled, is disposed', async () => {
  const log: string[] = []
  const k = createKernel(host, { onError: (e) => log.push(`onError:${e.code}`) })
  await k.use(host.plugin({
    name: 'p', version: '1.0.0',
    async room() {
      await sleep(50)
      return { dispose: async () => { log.push('dispose-start'); await sleep(50); log.push('dispose-end') } }
    },
  }))
  const opening = k.root.open(host.room, {}, 'r1')
  await sleep(10)
  await k.disable('p')
  await k.settled()
  log.push('settled')
  await opening
  await sleep(150)
  assert.ok(log.includes('dispose-end'), log.join(' > '))
  assert.ok(log.indexOf('settled') < log.indexOf('dispose-end'), log.join(' > '))
  console.log('   P1a order:', log.join(' > '))
})

test('P1b shutdown: root.close() then settled() resolves while a fragment built during the close is still disposing', async () => {
  const log: string[] = []
  const k = createKernel(host, { onError: (e) => log.push(`onError:${e.code}`) })
  await k.use(host.plugin({
    name: 'p', version: '1.0.0',
    async room() {
      await sleep(50)
      return { dispose: async () => { log.push('dispose-start'); await sleep(50); log.push('dispose-end') } }
    },
  }))
  const opening = k.root.open(host.room, {}, 'r1').catch((e: unknown) => { log.push(`open:${(e as KernelError).code}`) })
  await sleep(10)
  await k.root.close()
  await k.settled()
  log.push('settled')
  await opening
  await sleep(150)
  assert.ok(log.indexOf('settled') < log.indexOf('dispose-end'), log.join(' > '))
  console.log('   P1b order:', log.join(' > '))
})

test('P1c G15: enable() right after disable() runs the new room handler while the old room fragment still holds its "port"', async () => {
  let held = 0
  let maxHeld = 0
  const k = createKernel(host, { onError: () => {} })
  await k.use(host.plugin({
    name: 'p', version: '1.0.0',
    async room() {
      held++; maxHeld = Math.max(maxHeld, held) // bind an exclusive port
      await sleep(50)
      return { dispose: async () => { await sleep(30); held-- } } // closing a server takes a moment
    },
  }))
  const opening = k.root.open(host.room, {}, 'r1')
  await sleep(10)
  await k.disable('p')
  await k.enable('p') // G15: waits for p's previous generation to release what it held
  await opening
  await sleep(150)
  await k.settled()
  assert.equal(maxHeld, 2, `maxHeld=${maxHeld}`)
})

// Runtime.validate never checks that deps/optional/before/after/publishes are arrays.
test('P2a deps: 42 makes use() reject with a raw TypeError, not a KernelError', async () => {
  const k = createKernel(host, { onError: () => {} })
  const err = await k.use({ name: 'x', version: '1.0.0', deps: 42 } as never).then(() => undefined, (e: unknown) => e)
  assert.ok(err !== undefined, 'use() resolved')
  assert.ok(!(err instanceof KernelError), `got a KernelError: ${String(err)}`)
  console.log('   P2a error:', String(err))
})

test("P2b deps: 'html' (a string, not an array) is accepted and read as four plugins h, t, m, l", async () => {
  const k = createKernel(host, { onError: () => {} })
  const [status] = await k.use({ name: 'y', version: '1.0.0', deps: 'html' } as never)
  assert.equal(status?.state, 'inactive')
  assert.match(status?.reason ?? '', /missing plugin h; missing plugin t; missing plugin m; missing plugin l/)
  console.log('   P2b status:', JSON.stringify(status))
})

// Runtime.build: a setup that settles after its timeout gets its fragment's dispose called, with `.catch(() => undefined)`.
test('P3 a setup that settles after setupTimeoutMs: the late dispose throws and nothing reaches onError', async () => {
  const errors: KernelError[] = []
  let disposeCalled = false
  const k = createKernel(host, { setupTimeoutMs: 20, onError: (e) => errors.push(e) })
  await k.use(host.plugin({
    name: 'late', version: '1.0.0',
    async setup() {
      await sleep(60)
      return { dispose() { disposeCalled = true; throw new Error('dispose blew up') } }
    },
  })).catch(() => undefined)
  await sleep(100)
  await k.settled()
  const chain = (e: unknown): string => (e instanceof Error ? `${e.message} <- ${chain(e.cause)}` : String(e))
  assert.ok(disposeCalled, 'late dispose was not called')
  assert.ok(!errors.some((e) => chain(e).includes('dispose blew up')), errors.map(chain).join('\n'))
  console.log('   P3 errors reported:', errors.map((e) => e.code).join(', '))
})

// Runtime.open names an unnamed scope `${kind}:${++this.seq}`; seq is shared with call ids and never checked against explicit names.
test('P4 an unnamed open collides with an explicit numeric name and fails with CONFLICT', async () => {
  const k = createKernel(host, { onError: () => {} })
  await k.root.open(host.room, {}, '2')
  await k.root.open(host.room, {}) // room:1
  const err = await k.root.open(host.room, {}).then(() => undefined, (e: unknown) => e) // room:2
  assert.ok(err instanceof KernelError && err.code === 'CONFLICT', String(err))
  console.log('   P4 error:', (err as KernelError).message)
})

test('P4b the auto-generated scope name depends on how many hook calls happened before', async () => {
  const k = createKernel(host, { onError: () => {} })
  await k.root.call(host.ping)
  await k.root.call(host.ping)
  const s = await k.root.open(host.room, {})
  assert.equal(s.name, 'room:3')
})

// snapshot() copies top-level fields and arrays only.
test('P5 mutating the config object after use() changes what explain() shows', async () => {
  const k = createKernel(host, { onError: () => {} })
  const config = { port: 1 }
  await k.use(host.plugin({ name: 'c', version: '1.0.0', config }))
  config.port = 2
  const shown = k.explain().plugins.find((p) => p.name === 'c')?.config as { port: number }
  assert.equal(shown.port, 2)
})

// Host-side misuse from untyped code: is it a KernelError?
test('P6 root.call(undefined) throws a raw TypeError (host misuse from untyped code)', async () => {
  const k = createKernel(host, { onError: () => {} })
  const err = await Promise.resolve().then(() => k.root.call(undefined as never)).then(() => undefined, (e: unknown) => e)
  assert.ok(err instanceof TypeError && !(err instanceof KernelError), String(err))
})
