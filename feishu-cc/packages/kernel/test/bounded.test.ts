// Catalog mutants that make the kernel loop for good (implementation ticket 22). Under each, the tests that reach the
// loop starve their test file's process (spin-scenarios.ts says how), so a run of the whole suite ends only at the
// catalog's time limit: a mutant killed by timing out, weaker evidence than a failed assertion. Here each such test
// runs in a worker thread with a bound kept by the main one, and the catalog runs these mutants against this file
// alone (mutations.mjs). Unmutated, a scenario ends in tens of milliseconds; the bound leaves room for a busy machine.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Worker } from 'node:worker_threads'

const BOUND_MS = 10_000

/** 'ended' when the scenario ended within the bound, else what happened instead. */
async function run(scenario: string): Promise<string> {
  const worker = new Worker(new URL('./spin-scenarios.ts', import.meta.url), { workerData: scenario })
  const outcome = await new Promise<string>((resolve) => {
    const timer = setTimeout(() => {
      resolve(`still running after ${String(BOUND_MS)} ms`)
    }, BOUND_MS)
    const end = (what: string) => {
      clearTimeout(timer)
      resolve(what)
    }
    worker.once('message', (m: string) => {
      end(m)
    })
    worker.once('error', (e) => {
      end(`the worker failed: ${String(e)}`)
    })
    worker.once('exit', (code) => {
      end(`the worker exited with ${String(code)} before it reported`)
    })
  })
  await worker.terminate()
  return outcome
}

test('G10-open-attaches-under-closed, bounded (§3.6 open rejects with SCOPE_CLOSED when the parent is closing): an open whose parent closes meanwhile rejects, within a bound', async () => {
  assert.equal(await run('openUnderClosingParent'), 'ended')
})

test('G14-close-not-detached, bounded (§8.4 G10: a scope closed during staging is skipped): an upgrade staging while a room closes completes without that room, within a bound', async () => {
  assert.equal(await run('swapSkipsClosedScope'), 'ended')
})

test('S-root-close-keeps-plugins, bounded (§3.6 close: root.close() shuts the kernel down, every plugin disabled): an activation running when the root closes ends disabled, within a bound', async () => {
  assert.equal(await run('activationEndsWithKernel'), 'ended')
})

test('G11-built-twice, bounded (§8.2: staging builds a fragment once per generation and scope): a first activation and an upgrade build each fragment once, within a bound', async () => {
  assert.equal(await run('stagingBuildsOnce'), 'ended')
})

test('SW-commit-after-close, bounded (§3.6 close, §8.3: a swap does not commit once the kernel closed): an upgrade staging when the root closes fails, within a bound', async () => {
  assert.equal(await run('upgradeEndsWithKernel'), 'ended')
})
