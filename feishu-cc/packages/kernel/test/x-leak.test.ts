// Runs bench-leak.ts in a child process with --expose-gc and checks that the kernel retains nothing
// of retired generations, calls or closed scopes (module retention is excluded: nothing is re-imported).
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

/** Runs a bench in a child with --expose-gc. The bench imports the kernel by package name, so it needs the source condition too. */
async function bench(file: string, ...args: string[]) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--conditions=dreamux-source', '--expose-gc', fileURLToPath(new URL(`./bench/${file}`, import.meta.url)), ...args],
    { encoding: 'utf8' },
  )
  return stdout
}

test('X8 no retention of retired generations, finished calls or closed scopes over many cycles', async () => {
  const out = await bench('bench-leak.ts', '400', '20000', '3000')
  const r = JSON.parse(out.trim().split('\n').pop()!)
  console.log(out.trim())
  assert.equal(r.aliveAfterReloads, r.expectedAlive, 'payloads of retired generations must be collectable')
  assert.ok(r.perReloadKB < 8, `heap per reload ${r.perReloadKB}KB`)
  assert.ok(r.plainCallHeapGrowthMB < 1, `plain calls retained ${r.plainCallHeapGrowthMB}MB`)
  assert.ok(r.scopeHeapGrowthMB < 1, `scope churn retained ${r.scopeHeapGrowthMB}MB`)
  assert.ok(r.aliveMsgPayloads <= 1, `closed message scopes retained ${r.aliveMsgPayloads} payloads`)
})

test('X8b 80k calls with a per-call timeout do not retain memory linearly (measured after the timers fired)', async () => {
  const out = await bench('bench-leak.ts', '10', '80000', '10')
  const r = JSON.parse(out.trim().split('\n').pop()!)
  console.log(out.trim())
  assert.ok(r.timedCallHeapGrowthMB < 12, `80k timed calls retained ${r.timedCallHeapGrowthMB}MB`)
})

test('X8c 80k timed calls whose tap makes a nested call do not retain memory linearly', async () => {
  const out = await bench('bench-nested-timeout.ts', '80000')
  const r = JSON.parse(out.trim().split('\n').pop()!)
  console.log(out.trim())
  assert.ok(r.heapGrowthMB < 12, `retained ${r.heapGrowthMB}MB (${r.bytesEach} B per call)`)
})
