// node dev/explore.ts [first seed] [seeds] [steps]   seeded random sequences
// node dev/explore.ts cases                          the fixed sequences of test/sequences.ts
// node dev/explore.ts replay '<steps as JSON>'       one sequence
//
// Plays sequences of events against mod instances and the reference bridge (test/explore.ts) and prints each invariant
// that fails. For random ones: how many seeds broke it, and for up to five of them the seed and the shortest sequence
// that still fails. Exits 1 when anything failed.

import { describe, explore, type Failure, type Found, played, shrink, type Step } from '../test/explore.ts'
import { SEQUENCES } from '../test/sequences.ts'

const SHOWN = 5

function line(text: string): void {
  process.stdout.write(`${text}\n`)
}

function report(steps: readonly Step[], failures: readonly Failure[], excused: readonly string[]): void {
  line(`  ${steps.map(describe).join(' → ') || '(no steps)'}`)
  if (failures.length === 0) line('  no invariant failed')
  for (const failure of failures) line(`  invariant ${String(failure.invariant)}: ${failure.text}`)
  for (const note of excused) line(`  excused: ${note}`)
}

async function cases(): Promise<boolean> {
  let failed = false
  for (const sequence of SEQUENCES) {
    const { failures, excused } = await played(sequence.steps)
    failed ||= failures.length > 0
    line(`${failures.length === 0 ? 'pass' : 'FAIL'} ${sequence.name}`)
    report(sequence.steps, failures, excused)
  }
  return failed
}

async function replay(json: string): Promise<boolean> {
  const steps = JSON.parse(json) as Step[]
  const { failures, excused } = await played(steps)
  report(steps, failures, excused)
  return failures.length > 0
}

async function seeds(from: number, count: number, length: number): Promise<boolean> {
  const excused: number[] = []
  const found = await explore(from, count, length, excused)
  const byInvariant = new Map<number, Found[]>()
  for (const item of found) {
    byInvariant.set(item.failure.invariant, [...(byInvariant.get(item.failure.invariant) ?? []), item])
  }
  const failed = new Set(found.map((item) => item.seed)).size
  line(`${String(count)} seeds from ${String(from)}, ${String(length)} steps each: ${String(failed)} failed`)
  if (excused.length > 0) line(`excused by a known limit (docs/limits.md): seeds ${excused.join(', ')}`)
  for (const [invariant, items] of [...byInvariant].sort((a, b) => a[0] - b[0])) {
    line(`\ninvariant ${String(invariant)}: ${String(items.length)} seeds`)
    for (const item of items.slice(0, SHOWN)) {
      const shortest = await shrink(item.steps, item.failure.invariant)
      line(`  seed ${String(item.seed)}: ${item.failure.text}`)
      line(`    shortest: ${shortest.map(describe).join(' → ') || '(no steps)'}`)
    }
  }
  return found.length > 0
}

const [mode = '1', ...rest] = process.argv.slice(2)
let failed: boolean
if (mode === 'cases') failed = await cases()
else if (mode === 'replay') failed = await replay(rest[0] ?? '[]')
else {
  const [count = 200, length = 8] = rest.map(Number)
  failed = await seeds(Number(mode), count, length)
}
process.exitCode = failed ? 1 : 0
