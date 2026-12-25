import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  foreignScripts,
  judgeUnmeasured,
  parseToolView,
  parseUnmeasuredBaseline,
  serializeUnmeasuredBaseline,
  unlistedPackages,
  unmeasuredCode,
  unseenFiles,
  codeInNoWorkspace,
  escapingImports,
} from '../src/measured.ts'
import { noMigration, parseMigration } from '../src/migration.ts'
import { fixtureText } from './fixture.ts'

// What scripts/tool-view.py saw of scripts/fixtures/blind: every shape crapper does not score, and a vendor/ file.
const BLIND = parseToolView(fixtureText('tool-view-blind.json')).get('scripts/fixtures/blind') ?? []
const SHAPES = readFileSync(new URL('../fixtures/blind/src/shapes.ts', import.meta.url))
const read = (file: string): Buffer | undefined => (file === 'src/shapes.ts' ? SHAPES : undefined)

test('the tool view lists every file under src/, with what each tool picks up and the scored functions', () => {
  assert.deepEqual(
    BLIND.map((f) => [f.path, f.crapper, f.mutator, f.dryer]),
    [
      ['src/extra.mts', true, true, true],
      ['src/shapes.ts', true, true, true],
      ['src/vendor/util.ts', false, false, false],
    ],
  )
  const shapes = BLIND.find((f) => f.path === 'src/shapes.ts')
  assert.deepEqual(
    shapes?.functions.map((f) => f.name),
    ['wrap', 'Shapes.open'],
  )
})

test('a source file a tool passes over is a finding; so is a script that is not .ts, in src/ or test/', () => {
  assert.deepEqual(unseenFiles(BLIND), [
    'src/vendor/util.ts: crapper, mutator, dryer pass(es) over it, by its directory or file name; move or rename it',
  ])
  assert.deepEqual(foreignScripts(['src/extra.mts', 'src/a.ts', 'src/a.d.ts', 'test/helper.mjs', 'test/data.json']), [
    'src/extra.mts: type checking and the coverage gate read only .ts files; write it as .ts',
    'test/helper.mjs: type checking and the coverage gate read only .ts files; write it as .ts',
  ])
  const declared = [
    { path: 'src/types.d.ts', crapper: false, mutator: false, dryer: false, functions: [], unmeasured: [] },
  ]
  assert.deepEqual(unseenFiles(declared), [])
})

test('every shape crapper does not score leaves its sites and decisions unmeasured, named by line text', () => {
  const found = unmeasuredCode(BLIND, read)
  assert.deepEqual(
    [...new Set(found.map((u) => u.line))],
    [
      'return n > 1 ? n - 1 : 0', // a computed method name
      'check = (n: number): boolean => (n > 0 ? n === 1 : false)', // a class-field arrow
      'return n >= 2 ? n : 1', // a #-private method
      "if (Shapes.name === '') throw new Error('unnamed')", // a static block
      'for (let n = 0; n < limit; n += 1) yield n', // a generator
      'export const pick = ((n: number): number => (n > 3 ? 3 : n)) satisfies (n: number) => number',
      'return n > 4 ? n * 2 : n', // a method of a class expression
      "export const made = wrap(() => (Date.now() > 5 ? 'later' : 'never'))", // a top-level callback
      "export const LIMIT = Number(process.env['LIMIT'] ?? 1) > 0 ? 1 : 0", // a top-level statement
      'return n === 6 ? 6 : 0', // an anonymous default export
    ],
  )
  const limit = found.filter((u) => u.line.startsWith('export const LIMIT') && u.what === '1 -> 0')
  assert.deepEqual(
    limit.map((u) => u.nth),
    [1, 2],
  )
})

test('unmeasured code fails unless the baseline lists it with a reason; an entry no longer needed is stale', () => {
  const found = unmeasuredCode(BLIND, read)
  const limit = found.filter((u) => u.line.startsWith('export const LIMIT'))
  const baseline = {
    entries: [
      ...limit.map((u) => ({ ...u, reason: 'module setup' })),
      { file: 'src/gone.ts', what: '0 -> 1', line: 'x = 0', nth: 1, reason: 'r' },
    ],
  }
  const verdict = judgeUnmeasured(found, baseline, noMigration())
  assert.equal(verdict.worse.length, found.length - limit.length)
  assert.match(
    verdict.worse[0] ?? '',
    /^src\/shapes\.ts .* in `.*`: in no function crapper scores, so no CRAP score or mutant covers it/,
  )
  assert.deepEqual(verdict.stale, ['src/gone.ts 0 -> 1 in `x = 0`: measured or gone now, drop it from the baseline'])
  assert.deepEqual(
    verdict.tightened.entries.map((e) => e.reason),
    limit.map(() => 'module setup'),
  )
})

test('two of the same on one line are told apart: one entry excuses one', () => {
  const twice = [
    { file: 'src/a.ts', what: '&& -> ||', line: 'a && b && c', nth: 1 },
    { file: 'src/a.ts', what: '&& -> ||', line: 'a && b && c', nth: 2 },
  ]
  const verdict = judgeUnmeasured(twice, { entries: [{ ...twice[0], reason: 'r' }] as never }, noMigration())
  assert.deepEqual(verdict.worse, [
    'src/a.ts && -> || (#2) in `a && b && c`: in no function crapper scores, so no CRAP score or mutant covers it (CONTRIBUTING.md)',
  ])
})

test('a migration moves an entry with its reason to the file its code went to; nothing is adopted', () => {
  const moved = [{ file: 'src/b.ts', what: '0 -> 1', line: 'private seq = 0', nth: 1 }]
  const baseline = { entries: [{ file: 'src/a.ts', what: '0 -> 1', line: 'seq = 0', nth: 1, reason: 'field' }] }
  const migration = parseMigration(
    '{"moves":[{"from":"w/src/a.ts","to":["w/src/b.ts"]},{"from":"w/src/c.ts","to":["w/src/d.ts"]}],"adopt":["w"]}',
    'm',
    ['w'],
  ).get('w')
  assert.ok(migration)
  const verdict = judgeUnmeasured([...moved, { file: 'src/d.ts', what: 'x', line: 'y', nth: 1 }], baseline, migration)
  assert.deepEqual(verdict.tightened.entries, [{ ...moved[0], reason: 'field' }])
  assert.deepEqual(verdict.migrated, ['src/a.ts 0 -> 1 in `seq = 0` -> src/b.ts 0 -> 1 in `private seq = 0`'])
  assert.equal(verdict.worse.length, 1)
})

test('a package under packages/ that is not a workspace is a finding', () => {
  assert.deepEqual(
    unlistedPackages(['packages/a/package.json', 'packages/b/package.json'], ['packages/a', 'scripts']),
    ['packages/b has a package.json but is not a workspace in the root package.json, so the gate skips it'],
  )
})

test('the baseline round-trips, sorted, writing nth only past 1; a reason is required', () => {
  const entries = [
    { file: 'src/b.ts', what: '0 -> 1', line: 'x', nth: 2, reason: 'r' },
    { file: 'src/a.ts', what: '0 -> 1', line: 'x', nth: 1, reason: 'r' },
  ]
  const text = serializeUnmeasuredBaseline({ entries }) ?? ''
  assert.deepEqual(parseUnmeasuredBaseline(text).entries, [entries[1], entries[0]])
  assert.doesNotMatch(text.split('src/b.ts')[0] ?? '', /nth/)
  assert.equal(serializeUnmeasuredBaseline({ entries: [] }), undefined)
  assert.throws(
    () => parseUnmeasuredBaseline('{"unmeasured":[{"file":"a","what":"b","line":"c"}]}'),
    /unmeasured\[0\]\.reason/,
  )
  assert.throws(
    () => parseUnmeasuredBaseline('{"unmeasured":[{"file":"a","what":"b","line":"c","nth":1,"reason":"r"}]}'),
    /nth: must be an integer of at least 2/,
  )
  assert.throws(() => parseToolView('{"workspaces":[{"path":"w","files":[{"path":"a"}]}]}'), /tool view.*crapper/)
})

test('a tool view counts lines from 1 and bytes from 0', () => {
  const view = (fn: object, unmeasured: object): string =>
    JSON.stringify({
      workspaces: [
        {
          path: 'w',
          files: [
            {
              path: 'src/a.ts',
              crapper: true,
              mutator: true,
              dryer: true,
              functions: [{ namespace: 'a', name: 'f', ...fn }],
              unmeasured: [unmeasured],
            },
          ],
        },
      ],
    })
  const fine = { startLine: 1, endLine: 1, startByte: 0, endByte: 0 }
  const parsed = parseToolView(view(fine, { line: 1, start: 0, what: '0 -> 1' })).get('w')?.[0]
  assert.deepEqual(
    [parsed?.functions[0]?.startByte, parsed?.functions[0]?.endByte, parsed?.unmeasured[0]?.start],
    [0, 0, 0],
  )
  for (const [fn, unmeasured, key] of [
    [{ ...fine, startLine: 0 }, { line: 1, start: 0, what: 'x' }, 'startLine'],
    [{ ...fine, endLine: 0 }, { line: 1, start: 0, what: 'x' }, 'endLine'],
    [fine, { line: 0, start: 0, what: 'x' }, 'line'],
  ] as const) {
    assert.throws(() => parseToolView(view(fn, unmeasured)), new RegExp(`${key}: must be an integer of at least 1`))
  }
})

test('code under src/ may not import code outside src/ by a relative path; data files and src/ code are fine', () => {
  const sources = [
    {
      path: 'src/a.ts',
      text: "import { b } from './b.ts'\nimport manifest from '../package.json' with { type: 'json' }",
    },
    {
      path: 'src/deep/c.ts',
      text: "import { h } from '../../test/helper.ts'\nconst m = await import('../../../other/src/x.ts')",
    },
  ]
  assert.deepEqual(escapingImports(sources), [
    'src/deep/c.ts imports ../../test/helper.ts: code outside src/, which the measuring steps do not read',
    'src/deep/c.ts imports ../../../other/src/x.ts: code outside src/, which the measuring steps do not read',
  ])
})

test('code in no workspace fails, except under docs/', () => {
  const files = [
    'packages/a/src/x.ts',
    'docs/research/probe.ts',
    'tools/gen.mjs',
    'packages/helper/main.swift',
    'README.md',
  ]
  assert.deepEqual(codeInNoWorkspace(files, ['packages/a']), [
    'tools/gen.mjs: code in no workspace, which no gate measures; move it into one, or under docs/ if it never runs',
    'packages/helper/main.swift: code in no workspace, which no gate measures; move it into one, or under docs/ if it never runs',
  ])
})
