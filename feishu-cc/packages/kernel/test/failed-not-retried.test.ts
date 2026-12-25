// The catalog mutant LC-failed-retried (implementation ticket 45) makes every evaluation activate a failed plugin again.
// Run against the whole suite, it was killed only when test processes ran out of heap: about 4 GB each, 421 s against
// 12 s unmutated (ticket 22's measurement). Read from evaluate(): a test whose setup fails every time keeps its process
// activating that plugin for good. The setup here fails only on its first run, so a kernel that retries it activates it
// on the second and stops, and the test fails by assertion at once. The catalog runs that mutant against this file
// alone (mutations.mjs).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { host, mk } from './fixture.ts'

test('LC-failed-retried (§3.5 enable "clears a failure (so a plugin whose setup failed is tried again)", §8.1): a plugin whose setup failed stays failed through its own use() and a later evaluation', async () => {
  const { k, errors } = mk()
  let runs = 0
  const flaky = host.plugin({
    name: 'flaky',
    version: '1',
    setup() {
      if (++runs === 1) throw new Error('port busy')
    },
  })
  await assert.rejects(k.use(flaky), { code: 'ACTIVATION_FAILED' })
  assert.equal(runs, 1)
  // Another operation evaluates every plugin again.
  assert.deepEqual(await k.use(host.plugin({ name: 'other', version: '1' })), [
    { name: 'other', version: '1', state: 'active' },
  ])
  assert.equal(runs, 1)
  assert.equal(k.explain().plugins.find((p) => p.name === 'flaky')?.state, 'failed')
  assert.deepEqual(
    errors.map((e) => e.code),
    ['ACTIVATION_FAILED'],
  )
})
