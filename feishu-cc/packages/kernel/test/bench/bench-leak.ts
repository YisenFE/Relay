// node --expose-gc bench-leak.ts  -> prints one JSON line with leak measurements for D1.
// Payloads are allocated inside setup / scope handlers (never at module top level), so everything
// that stays reachable after retirement is kept alive by the kernel (or by something it hands out).
import { defined } from '../defined.ts'
import { host, mk, msg, room, sleep } from '../fixture.ts'

const gc = (globalThis as any).gc as () => void
if (!gc) throw new Error('run with --expose-gc')
let created = 0
let finalized = 0
const registry = new FinalizationRegistry(() => {
  finalized++
})
const payload = (kb: number) => {
  const a = new Uint8Array(kb * 1024)
  created++
  registry.register(a, 0)
  return a
}
async function settleGc() {
  for (let i = 0; i < 12; i++) {
    gc()
    await sleep(10)
  }
}
const heapMB = () => process.memoryUsage().heapUsed / 2 ** 20

const RELOADS = Number(process.argv[2] ?? 300)
const CALLS = Number(process.argv[3] ?? 20000)
const SCOPES = Number(process.argv[4] ?? 3000)

const { k } = mk({ drain: 200, dispose: 200 })
const p = (v: number) =>
  host.plugin({
    name: 'p',
    version: `1.0.${v}`,
    setup() {
      const big = payload(64)
      return { run: (s: string) => `${s}${big.length > 0 ? v : ''}`, dispose: () => undefined }
    },
    room() {
      const small = payload(16)
      return { run: (s: string) => `${s}${small.length}` }
    },
    msg() {
      const m = payload(1)
      return { note: () => void m.length }
    },
  })
await k.use(p(0))
const rooms = await Promise.all([1, 2, 3, 4, 5].map((i) => k.root.open(room, { id: `r${i}` }, `r${i}`)))
await k.settled()
await settleGc()
const h0 = heapMB()
for (let i = 1; i <= RELOADS; i++) {
  await k.use(p(i))
  for (const r of rooms) await r.call(host.run, 'x')
}
await k.settled()
await settleGc()
const h1 = heapMB()
const aliveAfterReloads = created - finalized // expected: 1 root + 5 rooms = 6

// call churn: plain calls, then calls with a short per-call timeout (measured after the timers expired)
await settleGc()
const c0 = heapMB()
for (let i = 0; i < CALLS; i++) await defined(rooms[i % 5]).call(host.run, 'y')
await settleGc()
const cPlain = heapMB()
for (let i = 0; i < CALLS; i++) await defined(rooms[i % 5]).call(host.run.with({ timeout: 30 }), 'z')
await sleep(80)
await settleGc()
const c1 = heapMB()

// scope churn: per-message scopes with per-message fragments
const s0created = created
for (let i = 0; i < SCOPES; i++) {
  const m = await defined(rooms[i % 5]).open(msg, { id: `m${i}` }, `m${i}`)
  await m.call(host.note, 'n')
  await m.close()
}
await k.settled()
await settleGc()
const s1 = heapMB()
const aliveMsgPayloads = created - s0created - (finalized - (s0created - aliveAfterReloads))

console.log(
  JSON.stringify({
    design: 'final',
    reloads: RELOADS,
    calls: CALLS,
    scopes: SCOPES,
    aliveAfterReloads,
    expectedAlive: 6,
    reloadHeapGrowthMB: +(h1 - h0).toFixed(2),
    perReloadKB: +(((h1 - h0) * 1024) / RELOADS).toFixed(2),
    plainCallHeapGrowthMB: +(cPlain - c0).toFixed(2),
    timedCallHeapGrowthMB: +(c1 - cPlain).toFixed(2),
    perCallBytes: +(((c1 - c0) * 2 ** 20) / (CALLS * 2)).toFixed(1),
    scopeHeapGrowthMB: +(s1 - c1).toFixed(2),
    aliveMsgPayloads,
  }),
)
process.exit(0)
