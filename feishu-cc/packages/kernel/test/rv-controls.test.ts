// R11 (ported from design-l0/reviews/hot-reload-tests): races the kernel survived the review with, kept as
// regression tests, plus the churn memory probe (bench/churn-leak.ts) over rollbacks, aborted drains and adoption.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { deferred, host, mk, provide, room, service, sleep, until, type KernelError } from './fixture.ts'

class Conn {
  open = true
  closes = 0
  close() {
    this.open = false
    this.closes++
  }
}

test('R11a root.close() while an upgrade stages: use() rejects, staged and live fragments are disposed exactly once, settled() resolves', async () => {
  const { k, errors } = mk({ setup: 2000 })
  const log: string[] = []
  const gate = deferred()
  let staging = false
  const p = (v: string, slow: boolean) =>
    host.plugin({
      name: 'p',
      version: v,
      async setup() {
        if (slow) {
          staging = true
          await gate.promise
        }
        return { dispose: (why) => void log.push(`root@${v} ${why}`) }
      },
      room: (r) => ({ dispose: (why) => void log.push(`${r.id}@${v} ${why}`) }),
    })
  await k.use(p('1', false))
  await k.root.open(room, { id: 'r1' }, 'r1')
  const upgrading = k.use(p('2', true)).then(
    () => 'ok',
    (e: KernelError) => e.code,
  )
  await until(() => staging)
  await k.root.close()
  gate.resolve()
  assert.equal(await upgrading, 'UPGRADE_FAILED')
  await k.settled()
  const counts = new Map<string, number>()
  for (const l of log) counts.set(defined(l.split(' ')[0]), (counts.get(defined(l.split(' ')[0])) ?? 0) + 1)
  assert.ok(
    [...counts.values()].every((n) => n === 1),
    log.join(', '),
  )
  assert.ok(log.includes('root@1 close') && log.includes('r1@1 close'), log.join(', '))
  assert.equal(defined(k.explain().plugins[0]).state, 'disabled')
  assert.deepEqual(
    errors.filter((e) => e.code !== 'UPGRADE_FAILED'),
    [],
  )
})

test('R11b a room closes while the new version is building there after adopting the room resource: the resource is closed exactly once', async () => {
  const { k, errors } = mk({ setup: 2000 })
  const conns: Conn[] = []
  const gate = deferred()
  let building = false
  const p = (v: string, slow: boolean) =>
    host.plugin({
      name: 'p',
      version: v,
      async room(_r, ctx) {
        ctx.resource(
          'sub',
          (prev: Conn | undefined) => prev ?? defined(conns[conns.push(new Conn()) - 1]),
          (c) => {
            c.close()
          },
        )
        if (slow) {
          building = true
          await gate.promise
        }
      },
    })
  await k.use(p('1', false))
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const upgrading = k.use(p('2', true))
  await until(() => building)
  await r1.close()
  gate.resolve()
  await upgrading
  await k.settled()
  assert.deepEqual(
    conns.map((c) => c.closes),
    [1],
  )
  assert.deepEqual(errors, [])
})

test("R11c disable a service provider while a consumer's service call is in flight: the call finishes on the old impl, then INACTIVE", async () => {
  const { k } = mk({ drain: 1000 })
  const kv = service<{ slow(): Promise<string> }>('kv', { slow: true })
  const gate = deferred()
  await k.use([
    host.plugin({
      name: 'kv',
      version: '1',
      provides: [kv],
      setup() {
        const c = new Conn()
        return {
          provides: [
            provide(kv, {
              slow: async () => {
                await gate.promise
                return c.open ? 'open' : 'CLOSED'
              },
            }),
          ],
          dispose: () => {
            c.close()
          },
        }
      },
    }),
    host.plugin({ name: 'c', version: '1', deps: [kv], cmd: { get: (_s: string, ctx) => ctx.use(kv).slow() } }),
  ])
  const inflight = k.root.call(host.cmd, 'get', 'x')
  await until(() => k.explain().inflight.length > 0)
  await k.disable('kv')
  await sleep(20)
  gate.resolve()
  assert.equal(await inflight, 'open')
  const after = await k.root
    .call(host.cmd, 'get', 'x')
    .catch((e: KernelError) => (e.cause as KernelError)?.code ?? e.code)
  assert.equal(after, 'INACTIVE')
})

test('R11d a new version whose open(previous) throws after reading previous: rollback, the live version keeps its resource open', async () => {
  const { k } = mk()
  const conns: Conn[] = []
  const p = (v: string, bad: boolean) =>
    host.plugin({
      name: 'p',
      version: v,
      setup(ctx) {
        const c = ctx.resource(
          'conn',
          (prev: Conn | undefined) => {
            if (bad && prev) throw new Error('cannot migrate state')
            return prev ?? defined(conns[conns.push(new Conn()) - 1])
          },
          (x) => {
            x.close()
          },
        )
        return { cmd: { state: () => (c.open ? `v${v} open` : `v${v} CLOSED`) } }
      },
    })
  await k.use(p('1', false))
  await assert.rejects(k.use(p('2', true)), { code: 'UPGRADE_FAILED' })
  await k.settled()
  assert.equal(await k.root.call(host.cmd, 'state', 'x'), 'v1 open')
  assert.deepEqual(
    conns.map((c) => c.closes),
    [0],
  )
})

test('R11e memory: hot-reload churn (rollbacks, aborted drains, setup timeouts, adopt/decline, facades, opens while staging) retains nothing', async () => {
  // The bench imports the kernel by package name, so the child needs the source condition too.
  const run = async (n: number) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [
            '--conditions=dreamux-source',
            '--expose-gc',
            fileURLToPath(new URL('./bench/churn-leak.ts', import.meta.url)),
            String(n),
          ],
          { encoding: 'utf8' },
        )
      ).stdout
        .trim()
        .split('\n')
        .pop()!,
    )
  const small = await run(100)
  const large = await run(400)
  console.log(JSON.stringify({ small, large }))
  assert.equal(large.aliveAfter, small.aliveAfter, 'payloads alive after churn must not grow with the number of cycles')
  assert.ok(large.heapGrowthKB < 2048, `heap grew ${large.heapGrowthKB} KB over ${large.cycles} cycles`)
  assert.deepEqual(large.explain, { inflight: 0, retiring: 0 })
})
