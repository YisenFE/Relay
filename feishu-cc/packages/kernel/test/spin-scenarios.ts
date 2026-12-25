// The scenarios of bounded.test.ts, each a copy of a test elsewhere (named below). Each ends when the kernel is right.
// Under the catalog mutant bounded.test.ts names for it, the kernel instead loops for good on promises that are already
// settled: the microtasks never run out, so the thread's event loop never turns again and no timer of that thread
// fires, a test's own timeout included. A time bound in the same thread could never fail; bounded.test.ts runs each
// scenario in a worker thread and bounds it from the main one. Loaded as a worker, this module runs the scenario named
// by workerData and posts 'ended', or what failed.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { deferred, host, KernelError, mk, msg, room, until } from './fixture.ts'

const code = (e: unknown) => (e instanceof KernelError ? e.code : e)

/** scopes-staging.test.ts, G10-open-attaches-under-closed. */
async function openUnderClosingParent() {
  const { k, errors } = mk()
  const started = deferred()
  const gate = deferred()
  const log: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      msg: async (m) => {
        started.resolve()
        await gate.promise
        return { fan: () => m.id, dispose: (why) => void log.push(`${m.id} ${why}`) }
      },
    }),
  )
  const r = await k.root.open(room, { id: 'r' }, 'r')
  const opening = r.open(msg, { id: 'm' }, 'm').then(() => 'opened', code)
  await started.promise // the child is opening: its handler waits on the gate
  await r.close()
  gate.resolve()
  assert.equal(await opening, 'SCOPE_CLOSED')
  await k.settled()
  assert.deepEqual(log, ['m close'])
  assert.deepEqual(errors, [])
}

/** scopes-staging.test.ts, UB-gap Runtime.swap: the staging pass must not find the closed room among the live scopes. */
async function swapSkipsClosedScope() {
  const { k, errors } = mk()
  const gate = deferred()
  let waiting = false
  const built: string[] = []
  const p = (v: string, slow: boolean) =>
    host.plugin({
      name: 'p',
      version: v,
      async room(r) {
        built.push(`${r.id}@${v}`)
        if (slow && r.id === 'r1') {
          waiting = true
          await gate.promise
        }
      },
    })
  await k.use(p('1', false))
  await k.root.open(room, { id: 'r1' }, 'r1')
  const r2 = await k.root.open(room, { id: 'r2' }, 'r2')
  const upgrading = k.use(p('2', true))
  await until(() => waiting)
  await r2.close()
  gate.resolve()
  await upgrading
  await k.settled()
  assert.deepEqual(built, ['r1@1', 'r2@1', 'r1@2'])
  assert.deepEqual(
    k.explain().scopes.children.map((c) => c.path),
    ['root/room:r1'],
  )
  assert.deepEqual(errors, [])
}

/** scopes-staging.test.ts, UB-gap Runtime.close: once the root closes, no plugin is ready to activate again. */
async function activationEndsWithKernel() {
  const { k, errors } = mk()
  const gate = deferred()
  let started = false
  const using = k.use(
    host.plugin({
      name: 'p',
      version: '1',
      async setup() {
        started = true
        await gate.promise
      },
    }),
  )
  await until(() => started)
  await k.root.close()
  gate.resolve()
  assert.deepEqual(await using, [{ name: 'p', version: '1', state: 'disabled', reason: 'kernel closed' }])
  await k.settled()
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.state, p.reason, p.lastError]),
    [['disabled', 'kernel closed', undefined]],
  )
  assert.deepEqual(errors, [])
}

/** Any use() of a plugin with a root fragment and a room fragment: staging builds each (generation, scope) once. */
async function stagingBuildsOnce() {
  const { k, errors } = mk()
  const built: string[] = []
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      setup() {
        built.push(`root@${v}`)
      },
      room(r) {
        built.push(`${r.id}@${v}`)
      },
    })
  await k.use(p('1'))
  await k.root.open(room, { id: 'r1' }, 'r1')
  await k.use(p('2'))
  assert.deepEqual(built, ['root@1', 'r1@1', 'root@2', 'r1@2'])
  assert.deepEqual(errors, [])
}

/** rv-controls.test.ts, R11a: an upgrade staging when the root closes fails, and commits nothing. */
async function upgradeEndsWithKernel() {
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
  const upgrading = k.use(p('2', true)).then(() => 'ok', code)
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
}

const scenarios = new Map(
  Object.entries({
    openUnderClosingParent,
    swapSkipsClosedScope,
    activationEndsWithKernel,
    stagingBuildsOnce,
    upgradeEndsWithKernel,
  }),
)

if (!isMainThread) {
  const scenario = scenarios.get(workerData as string)
  if (!scenario) throw new Error(`no scenario '${String(workerData)}'`)
  scenario().then(
    () => parentPort?.postMessage('ended'),
    (e: unknown) => parentPort?.postMessage(e instanceof Error ? (e.stack ?? e.message) : String(e)),
  )
}
