// Defects the independent review of implementation ticket 02 found where the code disagreed with the spec. Each test
// was seen failing before the fix.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hook, host, mk } from './fixture.ts'

// Named failure: a plugin lists a published hook in `deps`. use() resolved, and the plugin sat `inactive` for good with
// a false reason ("missing provider for service lib/evt") although lib was active and published that hook. Spec §4.1:
// deps hold service tokens or plugin names; hooks are tapped without a publisher only from `optional`.
test('a hook in deps is INVALID at use(); nothing is installed (§4.1, §9.2)', async () => {
  const { k } = mk()
  const evt = hook.notify('lib/evt')
  await k.use(host.plugin({ name: 'lib', version: '1.0.0', publishes: [evt] }))
  // @ts-expect-error a hook is not a valid deps entry
  const app = host.plugin({ name: 'app', version: '1.0.0', deps: [evt] })
  await assert.rejects(k.use(app), { code: 'INVALID', message: /app: a hook in deps \(lib\/evt\)/ })
  assert.deepEqual(
    k.explain().plugins.map((p) => p.name),
    ['lib'],
  )
  // The same hook in optional stays valid.
  await k.use(host.plugin({ name: 'app', version: '1.0.0', optional: [evt] }))
  assert.equal(k.explain().plugins.find((p) => p.name === 'app')!.state, 'active')
})
