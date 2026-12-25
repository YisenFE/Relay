// node --expose-gc bench-nested-timeout.ts [calls] -> heap retained by timed calls whose taps make a nested call.
import { host, hook, mk, sleep } from '../fixture.ts'
const gc = (globalThis as any).gc as () => void
async function settleGc() {
  for (let i = 0; i < 12; i++) {
    gc()
    await sleep(10)
  }
}
const heapMB = () => process.memoryUsage().heapUsed / 2 ** 20
const CALLS = Number(process.argv[2] ?? 20000)
const inner = hook.waterfall<string>('a/inner')
const { k } = mk()
await k.use([
  host.plugin({ name: 'a', version: '1', publishes: [inner], run: (s: string, ctx: any) => ctx.call(inner, s) }),
  host.plugin({ name: 'b', version: '1', taps: (tap) => [tap(inner, (s: string) => `${s}b`)] }),
])
await settleGc()
const h0 = heapMB()
for (let i = 0; i < CALLS; i++) await k.root.call(host.run.with({ timeout: 30 }), 'x')
await sleep(80)
await settleGc()
const h1 = heapMB()
console.log(
  JSON.stringify({
    design: 'final',
    nestedTimedCalls: CALLS,
    heapGrowthMB: +(h1 - h0).toFixed(2),
    bytesEach: Math.round(((h1 - h0) * 2 ** 20) / CALLS),
  }),
)
process.exit(0)
