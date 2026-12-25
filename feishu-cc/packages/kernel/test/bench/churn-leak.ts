// node --expose-gc churn-leak.ts [cycles=300]  -> one JSON line.
// Hot-reload churn on the paths the final kernel's own leak bench (X8) does not exercise:
// failed upgrades (rollback), aborted drains (drain timeout), setup timeouts with late values,
// adopted + declined resources, disable/enable, captured service facades, scope opens during staging.
// Payloads are allocated inside setup/scope handlers from ONE module instance, so anything still alive
// after GC is retained by the kernel.
import { defined } from '../defined.ts'
import { host, mk, room, msg, provide, service, sleep } from '../fixture.ts'

const gc = (globalThis as { gc?: () => void }).gc
if (!gc) throw new Error('run with --expose-gc')
const N = Number(process.argv[2] ?? 300)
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
async function settle() {
  for (let i = 0; i < 12; i++) {
    gc!()
    await sleep(5)
  }
}
const heap = () => process.memoryUsage().heapUsed

const { k } = mk({ drain: 5, dispose: 20, setup: 15 })
const kv = service<{ get(): number; slow(): Promise<number> }>('kv', { get: true, slow: true })
class Conn {
  buf = payload(8)
  open = true
  readonly v: number
  constructor(v: number) {
    this.v = v
  }
  close() {
    this.open = false
  }
}

const provider = (v: number, o: { fail?: boolean; hang?: boolean; decline?: boolean } = {}) =>
  host.plugin({
    name: 'kv',
    version: `1.0.${v}`,
    provides: [kv],
    async setup(ctx) {
      const big = payload(32)
      const conn = ctx.resource(
        'conn',
        (prev: Conn | undefined) => (prev && !o.decline ? prev : new Conn(v)),
        (c) => {
          c.close()
        },
      )
      if (o.hang) await new Promise((r) => setTimeout(r, 40)) // exceeds setupTimeoutMs: abandoned, late value
      if (o.fail) throw new Error(`kv v${v} fails`)
      return {
        provides: [provide(kv, { get: () => big.length + conn.v, slow: () => new Promise<number>(() => {}) })], // slow never settles
        dispose: () => undefined,
      }
    },
    room() {
      const small = payload(4)
      return { run: (s: string) => `${s}${small.length}` }
    },
  })
const consumer = host.plugin({
  name: 'c',
  version: '1.0.0',
  deps: [kv],
  setup(ctx) {
    const store = ctx.use(kv)
    return { cmd: { get: () => String(store.get()), hang: () => store.slow().then(String) } }
  },
  msg() {
    const m = payload(1)
    return { note: () => void m.length }
  },
})

await k.use([provider(0), consumer])
const rooms = await Promise.all([1, 2, 3].map((i) => k.root.open(room, { id: `r${i}` }, `r${i}`)))
await k.settled()
await settle()
const alive0 = created - finalized
const h0 = heap()
let v = 0
for (let i = 1; i <= N; i++) {
  const hung = defined(rooms[i % 3])
    .call(host.cmd, 'hang', 'x')
    .catch(() => undefined) // pins the provider; aborted by the drain timeout
  await k.use(provider(++v, { decline: i % 2 === 0 })) // adopt on odd, decline on even
  await k.use(provider(v + 1, { fail: true })).catch(() => undefined) // rollback
  await k.use(provider(v + 1, { hang: true })).catch(() => undefined) // setup timeout, late value
  const m = await defined(rooms[i % 3]).open(msg, { id: `m${i}` }, `m${i}`)
  const staging = k.use(provider(++v))
  const m2 = await defined(rooms[(i + 1) % 3]).open(msg, { id: `n${i}` }, `n${i}`) // opened while staging
  await staging
  await m.call(host.note, 'n')
  await m2.call(host.note, 'n')
  await m.close()
  await m2.close()
  await defined(rooms[i % 3]).call(host.cmd, 'get', 'x')
  if (i % 10 === 0) {
    await k.disable('c')
    await k.enable('c')
  }
  await hung
}
await k.settled()
await sleep(60) // let late setup values arrive and be closed
await settle()
const alive1 = created - finalized
const h1 = heap()
console.log(
  JSON.stringify({
    cycles: N,
    generationsCreated: v,
    aliveBefore: alive0,
    aliveAfter: alive1,
    heapGrowthKB: Math.round((h1 - h0) / 1024),
    perCycleBytes: Math.round((h1 - h0) / N),
    explain: { inflight: k.explain().inflight.length, retiring: k.explain().retiring.length },
  }),
)
process.exit(0)
