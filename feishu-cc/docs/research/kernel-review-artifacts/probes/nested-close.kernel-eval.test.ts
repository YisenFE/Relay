// Non-root close while a child scope is opening: the plugin's generation stays live, so nothing is retiring when the
// child's slow handler is still running. Asserts the SUSPECTED behaviour (passing = confirmed).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createKernel, defineHost, scope } from '/private/tmp/claude-501/s/647837354025/scratchpad/kernel-eval/packages/kernel/src/index.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const outer = scope<Record<string, never>>('outer')
const inner = scope<Record<string, never>>('inner', { parent: outer })
const host = defineHost({ outer, inner })

test('N1 outer.close() then settled() resolves while the opening inner fragment has not been disposed', async () => {
  const log: string[] = []
  const k = createKernel(host, { onError: (e) => log.push(`onError:${e.code}`) })
  await k.use(host.plugin({
    name: 'p', version: '1.0.0',
    outer() { return { dispose: () => { log.push('outer-dispose') } } },
    async inner() {
      await sleep(50)
      return { dispose: async () => { log.push('inner-dispose-start'); await sleep(50); log.push('inner-dispose-end') } }
    },
  }))
  const o = await k.root.open(host.outer, {}, 'o1')
  const opening = o.open(host.inner, {}, 'i1').catch((e: { code?: string }) => { log.push(`open:${e.code}`) })
  await sleep(10)
  await o.close()
  await k.settled()
  log.push('settled')
  await opening
  await sleep(150)
  await k.settled()
  console.log('   N1 order:', log.join(' > '))
  assert.ok(log.indexOf('settled') < log.indexOf('inner-dispose-end'), log.join(' > '))
})
