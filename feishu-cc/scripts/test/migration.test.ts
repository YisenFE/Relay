import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filesMovedTo, movedHere, movedTo, parseMigration } from '../src/migration.ts'

const WORKSPACES = ['packages/kernel', 'packages/kernel-extra', 'scripts']
const parse = (migration: unknown) => parseMigration(JSON.stringify(migration), 'm.json', WORKSPACES)

const SPLIT = {
  moves: [
    { from: 'packages/kernel/src/runtime.ts', to: ['packages/kernel/src/core.ts'] },
    {
      from: 'packages/kernel/src/runtime.ts#Runtime.validate',
      to: ['packages/kernel/src/spec.ts#validateSpec', 'packages/kernel/src/spec.ts#validateDeps'],
    },
    { from: 'packages/kernel/src/order.ts#computeOrder', to: ['packages/kernel/src/graph.ts'] },
  ],
  adopt: ['scripts'],
}

test('moves are read per workspace, paths relative to it; adopt marks a workspace', () => {
  const of = parse(SPLIT)
  assert.equal(of.get('packages/kernel')?.moves.length, 3)
  assert.deepEqual(of.get('packages/kernel')?.moves[1], {
    from: { file: 'src/runtime.ts', function: 'Runtime.validate' },
    to: [
      { file: 'src/spec.ts', function: 'validateSpec' },
      { file: 'src/spec.ts', function: 'validateDeps' },
    ],
  })
  assert.deepEqual(of.get('scripts'), { moves: [], adopt: true, survivors: [] })
  assert.equal(
    parse({ moves: [{ from: 'packages/kernel-extra/src/a.ts', to: ['packages/kernel-extra/src/b.ts'] }] }).has(
      'packages/kernel',
    ),
    false,
  )
  // A workspace inside another: the path belongs to the inner one, whatever order the workspaces are listed in.
  for (const order of [
    ['packages', 'packages/a'],
    ['packages/a', 'packages'],
  ]) {
    const nested = parseMigration(
      JSON.stringify({ moves: [{ from: 'packages/a/src/x.ts', to: ['packages/a/src/y.ts'] }] }),
      'm.json',
      order,
    )
    assert.deepEqual([...nested.keys()], ['packages/a'])
  }
})

test('a whole-file move keeps function names, a function move renames, a function moved to a file keeps its name', () => {
  const kernel = parse(SPLIT).get('packages/kernel')
  assert.ok(kernel)
  assert.deepEqual(movedTo(kernel, { file: 'src/runtime.ts', function: 'Runtime.open' }), [
    { file: 'src/core.ts', function: 'Runtime.open' },
  ])
  assert.deepEqual(movedTo(kernel, { file: 'src/runtime.ts', function: 'Runtime.validate' }), [
    { file: 'src/core.ts', function: 'Runtime.validate' },
    { file: 'src/spec.ts', function: 'validateSpec' },
    { file: 'src/spec.ts', function: 'validateDeps' },
  ])
  assert.deepEqual(movedTo(kernel, { file: 'src/order.ts', function: 'computeOrder' }), [
    { file: 'src/graph.ts', function: 'computeOrder' },
  ])
  assert.deepEqual(movedTo(kernel, { file: 'src/order.ts', function: 'byKey' }), [])
  assert.deepEqual(movedTo(kernel, { file: 'src/runtime.ts' }), [{ file: 'src/core.ts' }])
  assert.deepEqual(filesMovedTo(kernel, 'src/runtime.ts'), ['src/core.ts', 'src/spec.ts', 'src/spec.ts'])
  assert.equal(
    movedHere(
      kernel,
      { file: 'src/runtime.ts', function: 'Runtime.validate' },
      { file: 'src/spec.ts', function: 'validateDeps' },
    ),
    true,
  )
  assert.equal(
    movedHere(
      kernel,
      { file: 'src/runtime.ts', function: 'Runtime.validate' },
      { file: 'src/spec.ts', function: 'other' },
    ),
    false,
  )
})

test('a migration in another shape is refused, saying where', () => {
  for (const [bad, message] of [
    [{ move: [] }, '"move": not a key'],
    [{ moves: [{ from: 'elsewhere/a.ts', to: ['scripts/b.ts'] }] }, 'moves[0].from: must be <workspace>/<file>'],
    [{ moves: [{ from: 'scripts/a.ts#f#g', to: ['scripts/b.ts'] }] }, 'moves[0].from'],
    [{ moves: [{ from: 'scripts/a.ts#', to: ['scripts/b.ts'] }] }, 'moves[0].from'],
    [{ moves: [{ from: 'scripts/a.ts', to: [] }] }, 'moves[0].to: must name at least one place'],
    [{ moves: [{ from: 'scripts/a.ts', to: ['packages/kernel/b.ts'] }] }, 'is in packages/kernel, not in scripts'],
    [{ moves: [{ from: 'scripts/a.ts', to: ['scripts/b.ts#f'] }] }, 'a whole file moves to whole files'],
    [{ adopt: ['nowhere'] }, 'adopt[0]: nowhere is not a workspace, nor . for the root'],
  ] as const) {
    assert.throws(
      () => parse(bad),
      (error: Error) => error.message.startsWith('m.json') && error.message.includes(message),
      JSON.stringify(bad),
    )
  }
})

const ENTRY = { in: 'packages/kernel/src/runtime.ts#Runtime.use', from: '0', to: '1', line: 'rank: 0' }

test('survivors are read per workspace: the entry by its whole name, the survivor it is now, the labels to change', () => {
  const of = parse({
    survivors: [
      {
        entry: { ...ENTRY, nth: 2 },
        now: { in: 'packages/kernel/src/state.ts#initial', line: 'return { rank: 0 }' },
        class: 'equivalent',
        catalog: null,
      },
      { entry: { ...ENTRY, in: 'scripts/src/a.ts#f' }, note: 'probe 7' },
      { new: { ...ENTRY, line: 'return rank ?? 0' }, class: 'equivalent', catalog: ['K-1'], note: 'rank is never 0' },
    ],
  })
  assert.deepEqual(of.get('packages/kernel'), {
    moves: [],
    adopt: false,
    survivors: [
      {
        where: 'm.json survivors[0]',
        entry: { file: 'src/runtime.ts', function: 'Runtime.use', from: '0', to: '1', line: 'rank: 0', nth: 2 },
        now: { file: 'src/state.ts', function: 'initial', from: '0', to: '1', line: 'return { rank: 0 }', nth: 1 },
        labels: { class: 'equivalent', catalog: null },
      },
      {
        where: 'm.json survivors[2]',
        new: { file: 'src/runtime.ts', function: 'Runtime.use', from: '0', to: '1', line: 'return rank ?? 0', nth: 1 },
        labels: { class: 'equivalent', catalog: ['K-1'], note: 'rank is never 0' },
      },
    ],
  })
  assert.deepEqual(of.get('scripts')?.survivors, [
    {
      where: 'm.json survivors[1]',
      entry: { file: 'src/a.ts', function: 'f', from: '0', to: '1', line: 'rank: 0', nth: 1 },
      labels: { note: 'probe 7' },
    },
  ])
})

test('a survivor directive in another shape is refused, saying where', () => {
  const other = { ...ENTRY, line: 'errors: 0' }
  for (const [bad, message] of [
    [[{ entry: ENTRY }], 'survivors[0]: says nothing: give now, class, catalog or note'],
    [[{ entry: { ...ENTRY, in: 'packages/kernel/src/runtime.ts' }, class: 'dead' }], 'entry.in: must name a function'],
    [[{ entry: { ...ENTRY, nth: 0 }, class: 'dead' }], 'entry.nth: must be an integer of at least 1'],
    [[{ entry: { ...ENTRY, line: ' ' }, class: 'dead' }], 'entry.line: must not be empty'],
    [[{ entry: { ...ENTRY, file: 'x' }, class: 'dead' }], '"file": not a key'],
    [[{ entry: ENTRY, class: 'fine' }], 'survivors[0].class: must be one of equivalent, defensive, dead'],
    [[{ entry: ENTRY, catalog: [] }], 'survivors[0].catalog: must name at least one catalog mutant'],
    [[{ entry: ENTRY, note: '' }], 'survivors[0].note: must not be empty'],
    [[{ entry: ENTRY, now: { in: 'scripts/src/a.ts#f', line: 'x' } }], 'now.in: is in scripts, not in packages/kernel'],
    [[{ entry: ENTRY, now: { in: ENTRY.in, line: 'x', from: '0' } }], '"from": not a key'],
    [[{ class: 'dead' }], 'survivors[0]: must have entry, for an entry of the baseline, or new, for a survivor'],
    [[{ entry: ENTRY, new: ENTRY, class: 'dead', note: 'n' }], 'survivors[0]: must have entry, for an entry'],
    [[{ new: ENTRY, class: 'dead' }], 'survivors[0].note: a new survivor needs the reason it cannot be killed'],
    [[{ new: ENTRY, note: 'n' }], 'survivors[0].class: a new survivor needs its class'],
    [[{ new: ENTRY, class: null, note: 'n' }], 'survivors[0].class: must not be null: leave the key out'],
    [[{ new: ENTRY, class: 'gap', note: 'n' }], 'survivors[0].class: a gap is closed by a test, not listed'],
    [[{ new: ENTRY, now: { in: ENTRY.in, line: 'x' }, class: 'dead', note: 'n' }], '"now": not a key'],
    [[{ new: { ...ENTRY, in: 'packages/kernel/src/runtime.ts' }, class: 'dead', note: 'n' }], 'new.in: must name a'],
    [
      [
        { new: ENTRY, class: 'dead', note: 'n' },
        { new: ENTRY, class: 'dead', note: 'again' },
      ],
      'survivors[1].new: survivors[0] names the same survivor',
    ],
    [
      [
        { entry: ENTRY, class: 'dead' },
        { entry: ENTRY, note: 'again' },
      ],
      'survivors[1].entry: survivors[0] names the same entry',
    ],
    [
      [
        { entry: ENTRY, now: { in: ENTRY.in, line: 'x' } },
        { entry: other, now: { in: ENTRY.in, line: 'x' } },
      ],
      'survivors[1].now: survivors[0] names the same survivor',
    ],
  ] as const) {
    assert.throws(
      () => parse({ survivors: bad }),
      (error: Error) => error.message.startsWith('m.json') && error.message.includes(message),
      JSON.stringify(bad),
    )
  }
})
