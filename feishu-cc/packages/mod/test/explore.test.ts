// The explorer (test/explore.ts) in the gate: seeded random sequences of events, each played against mod instances and
// the reference bridge, none of which may break an invariant. The sweep is fixed (the same seeds each run), sized to
// take about ten seconds; `npm run explore -w @feishu-cc/mod -- <first seed> <seeds> <steps>` runs a larger one by hand.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describe, explore } from './explore.ts'

const SEEDS = 300
const STEPS = 12
/**
 * The seeds of the sweep that meet a known limit of the design (docs/limits.md) and are excused by its cause
 * (test/explore.ts `excused`): pinned, so that a change turning a failure into an excuse does not pass unseen.
 * `npm run explore` prints why: 225 and 243 a new load shut out by an older one while the clock was set back (item 6);
 * 11, 44, 58, 231, 272 and 282 a use reported late (item 3).
 */
const EXCUSED = [11, 44, 58, 225, 231, 243, 272, 282]

test(`${String(SEEDS)} seeded sequences of ${String(STEPS)} steps break no invariant`, async () => {
  const excused: number[] = []
  const found = await explore(1, SEEDS, STEPS, excused)
  const shown = found.map(
    ({ seed, failure, steps }) =>
      `seed ${String(seed)}, invariant ${String(failure.invariant)}: ${failure.text}\n  ${steps.map(describe).join(' → ')}`,
  )
  assert.deepEqual(shown, [])
  assert.deepEqual(excused, EXCUSED)
})
