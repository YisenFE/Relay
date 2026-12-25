import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  catalogFiles,
  changedPaths,
  inScope,
  mutatorTargets,
  scopeLines,
  scopeOf,
  type WorkspaceScope,
} from '../src/scope.ts'
import { FakeEffects } from './fake-effects.ts'
import { fakeGit } from './fake-git.ts'

test('what changed: every path that differs from the base in the working tree, untracked ones too, each once', () => {
  const effects = new FakeEffects(
    fakeGit('', {}, new Map(), {
      diff: () => ({ status: 0, stdout: 'packages/a/src/x.ts\0packages/a/src/gone.ts\0' }),
      'ls-files': () => ({ status: 0, stdout: 'packages/a/src/new.ts\0packages/a/src/x.ts\0' }),
    }),
  )
  assert.deepEqual(changedPaths(effects, '/repo', 'base'), [
    'packages/a/src/gone.ts',
    'packages/a/src/new.ts',
    'packages/a/src/x.ts',
  ])
  const diff = effects.calls.find((call) => call.args.includes('diff'))
  // Against the working tree, renames as a deletion and an addition, relative to the root, quoted by no one.
  assert.deepEqual(diff?.args, [
    '-c',
    'core.quotePath=false',
    'diff',
    '--name-only',
    '--no-renames',
    '--relative',
    '-z',
    'base',
    '--',
    '.',
  ])
  assert.ok(effects.calls.every((call) => call.cwd === '/repo'))
  const broken = new FakeEffects(fakeGit('', {}, new Map(), { diff: () => 128 }))
  assert.equal(changedPaths(broken, '/repo', 'base'), undefined)
  const unlisted = new FakeEffects(fakeGit('', {}, new Map(), { 'ls-files': () => 128 }))
  assert.equal(changedPaths(unlisted, '/repo', 'base'), undefined)
})

test("each workspace's part: its paths; a changed quality/gate.json puts all of it in scope, the tools all of them", () => {
  const scope = scopeOf(
    ['packages/a/src/x.ts', 'packages/a/test/x.test.ts', 'packages/ab/src/y.ts', 'packages/b/quality/gate.json', 'z'],
    ['packages/a', 'packages/b', 'packages/c'],
  )
  assert.deepEqual(scope.get('packages/a'), { whole: undefined, files: new Set(['src/x.ts', 'test/x.test.ts']) })
  assert.deepEqual(scope.get('packages/b'), {
    whole: 'its quality/gate.json changed',
    files: new Set(['quality/gate.json']),
  })
  assert.deepEqual(scope.get('packages/c'), { whole: undefined, files: new Set() })
  const tools = scopeOf(['scripts/quality-tools.txt', 'packages/a/src/x.ts'], ['packages/a', 'scripts'])
  assert.deepEqual(tools.get('packages/a'), {
    whole: 'scripts/quality-tools.txt changed',
    files: new Set(['src/x.ts']),
  })
  assert.equal(tools.get('scripts')?.whole, 'scripts/quality-tools.txt changed')
})

const SOME: WorkspaceScope = { whole: undefined, files: new Set(['src/x.ts', 'test/x.test.ts', 'package.json']) }
const WHOLE: WorkspaceScope = { whole: 'its quality/gate.json changed', files: new Set(['quality/gate.json']) }

test('in scope: every file without a scope or with the whole workspace in it, else the changed ones only', () => {
  assert.equal(inScope(undefined, 'src/y.ts'), true)
  assert.equal(inScope(WHOLE, 'src/y.ts'), true)
  assert.equal(inScope(SOME, 'src/x.ts'), true)
  assert.equal(inScope(SOME, 'src/y.ts'), false)
})

test("mutator's targets: src when all of it is in scope, else the changed sources; a changed test is no source", () => {
  const sources = ['src/x.ts', 'src/y.ts']
  assert.deepEqual(mutatorTargets(undefined, sources), ['src'])
  assert.deepEqual(mutatorTargets(WHOLE, sources), ['src'])
  assert.deepEqual(mutatorTargets(SOME, sources), ['src/x.ts'])
  assert.deepEqual(mutatorTargets({ whole: undefined, files: new Set(['test/x.test.ts']) }, sources), [])
  assert.deepEqual(mutatorTargets(SOME, sources, new Set(['src/y.ts', 'src/gone.ts'])), ['src/x.ts', 'src/y.ts'])
})

test("the catalog's files: all mutants without a scope, with the whole workspace, or when the catalog changed", () => {
  assert.equal(catalogFiles(undefined), undefined)
  assert.equal(catalogFiles(WHOLE), undefined)
  for (const file of ['mutations.mjs', 'survivors.json'])
    assert.equal(catalogFiles({ whole: undefined, files: new Set([file, 'src/x.ts']) }), undefined)
  assert.deepEqual(catalogFiles(SOME), ['src/x.ts', 'test/x.test.ts', 'package.json'])
})

test('what a scope covers, a line for each workspace', () => {
  const workspaces = new Map([
    ['packages/a', SOME],
    ['packages/b', WHOLE],
    ['packages/c', { whole: undefined, files: new Set(['test/c.test.ts']) }],
  ])
  assert.deepEqual(scopeLines({ base: 'b', baseChanged: false, workspaces }), [
    'packages/a: 1 source file(s): src/x.ts',
    'packages/b: the whole workspace, since its quality/gate.json changed',
    'packages/c: no source file changed',
  ])
})
