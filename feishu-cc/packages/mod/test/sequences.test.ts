// The fixed sequences of test/sequences.ts, each played in the explorer's world (test/explore.ts): none may break an
// invariant, nor pass only because a known limit (docs/limits.md) excuses it; and each residual passes only by the
// excuse it names.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { played } from './explore.ts'
import { RESIDUALS, SEQUENCES } from './sequences.ts'

for (const sequence of SEQUENCES) {
  test(sequence.name, async () => {
    const { failures, excused } = await played(sequence.steps)
    assert.deepEqual(failures, [])
    assert.deepEqual(excused, [], 'no fixed sequence passes by an excuse')
  })
}

for (const residual of RESIDUALS) {
  test(residual.name, async () => {
    const { failures, excused } = await played(residual.steps)
    assert.deepEqual(failures, [])
    assert.ok(
      excused.some((note) => note.includes(residual.excuse)),
      `excused by "${residual.excuse}": ${excused.join('; ')}`,
    )
  })
}
