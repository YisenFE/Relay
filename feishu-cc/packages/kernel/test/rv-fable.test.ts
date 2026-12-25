// Ported from the Fable review's verification probes (design-l0/fable-review/probes/verify/, V-ids) and its
// deepening walk (candidate 1, probes/visibility-walks.ts; W1 here). The probes printed the defect; these assert the fix.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hook, host, mk, provide, service, sleep, until, within, type KernelError } from './fixture.ts'

test('V2 a handler whose call already timed out cannot start a service call, so the provider can still retire, settle and re-enable', async () => {
  const { k } = mk({ drain: 100, dispose: 100 })
  const svc = service<{ slow(): Promise<string> }>('svc', { slow: true })
  let providerRan = false
  const prov = (version: string) =>
    host.plugin({
      name: 'prov',
      version,
      provides: [
        provide(svc, {
          slow: () => {
            providerRan = true
            return new Promise<string>(() => {})
          },
        }),
      ],
    })
  let nested: KernelError | undefined
  await k.use([
    prov('1.0.0'),
    host.plugin({
      name: 'cons',
      version: '1',
      deps: [svc],
      async note(_s, ctx) {
        await sleep(30)
        try {
          await ctx.use(svc).slow()
        } catch (e) {
          nested = e as KernelError
        }
      },
    }),
  ])
  await assert.rejects(k.root.call(host.note.with({ timeout: 10 }), 'x'), { code: 'TIMEOUT' })
  await sleep(60) // the handler has resumed under its aborted call and made the nested service call
  await k.use(prov('1.1.0'))
  assert.notEqual(await within(k.settled(), 1500), 'TIMEOUT', 'settled() after upgrading the provider')
  assert.deepEqual(k.explain().retiring, [])
  await k.disable('prov')
  assert.notEqual(await within(k.enable('prov'), 1500), 'TIMEOUT', 'enable(prov) after disable')
  assert.equal(providerRan, false)
  await until(() => nested !== undefined)
  assert.equal(nested!.code, 'TIMEOUT')
  await k.root.close()
  await k.settled()
})

test("W1 inside one setup(), ctx.keys lists the keys ctx.call reaches: its own taps, not its live predecessor's (§8.2)", async () => {
  const { k } = mk()
  const cmd = hook.first<[string], string>('p/cmd', { keyed: true })
  const seen: Record<string, { keys: string[]; calls: (string | undefined)[] }> = {}
  const p = (version: string, keys: string[]) =>
    host.plugin({
      name: 'p',
      version,
      publishes: [cmd],
      taps: (tap) => [tap(cmd, Object.fromEntries(keys.map((key) => [key, () => `${version}:${key}`])))],
      async setup(ctx) {
        seen[version] = { keys: ctx.keys(cmd), calls: await Promise.all(keys.map((key) => ctx.call(cmd, key, ''))) }
      },
    })
  await k.use(p('1.0.0', ['a'])) // first activation: the fragment being built is the only one
  await k.use(p('2.0.0', ['a', 'b'])) // upgrade: 1.0.0 is live while 2.0.0 stages
  assert.deepEqual(seen['1.0.0'], { keys: ['a'], calls: ['1.0.0:a'] })
  assert.deepEqual(seen['2.0.0'], { keys: ['a', 'b'], calls: ['2.0.0:a', '2.0.0:b'] })
  assert.deepEqual(k.root.keys(cmd), ['a', 'b'])
})

test('V3-version-unchecked a version is any non-empty string, shown as written; an empty or non-string one is INVALID', async () => {
  const { k } = mk()
  assert.deepEqual(await k.use(host.plugin({ name: 'dev', version: 'dev build 7' })), [
    { name: 'dev', version: 'dev build 7', state: 'active' },
  ])
  await assert.rejects(k.use(host.plugin({ name: 'nover', version: '' })), {
    code: 'INVALID',
    message: 'plugin nover needs a version: a non-empty string',
  })
  await assert.rejects(k.use({ name: 'numver', version: 1 } as never), {
    code: 'INVALID',
    message: 'plugin numver needs a version: a non-empty string',
  })
  assert.deepEqual(
    k.explain().rejected.map((r) => r.name),
    ['nover', 'numver'],
  )
})
