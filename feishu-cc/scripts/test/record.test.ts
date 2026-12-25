import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recordedAncestor, recordedFullCheck, recordFullCheck, skippedLines } from '../src/record.ts'
import { FakeEffects, type Handler } from './fake-effects.ts'
import { fakeGit } from './fake-git.ts'

const LISTINGS: Record<string, string> = {
  HEAD: '100644 blob 1\tpackage.json\n040000 tree 2\tdocs\n040000 tree 3\tscripts\n',
  'docs-only': '100644 blob 1\tpackage.json\n040000 tree 9\tdocs\n040000 tree 3\tscripts\n',
  'code-change': '100644 blob 1\tpackage.json\n040000 tree 2\tdocs\n040000 tree 4\tscripts\n',
  'docs-named-file':
    '100644 blob 1\tpackage.json\n040000 tree 2\tdocs\n040000 tree 3\tscripts\n100644 blob 5\tdocs.md\n',
}

const git = (status: string, notes = new Map<string, string>()): Handler => fakeGit(status, LISTINGS, notes)

test('a record names the content without docs/: a change only there still finds it, any other change does not', () => {
  const notes = new Map<string, string>()
  const effects = new FakeEffects(git('', notes))
  assert.match(
    recordFullCheck(effects, '/repo', 'passed: all', { skipped: [] }),
    /^recorded in git notes \(refs\/notes\/full-check\) for HEAD/,
  )
  const found = { summary: 'passed: all', commit: 'HEAD', skipped: [] }
  assert.deepEqual(recordedFullCheck(effects, '/repo', 'HEAD'), found)
  assert.deepEqual(recordedFullCheck(effects, '/repo', 'docs-only'), found)
  assert.equal(recordedFullCheck(effects, '/repo', 'code-change'), undefined)
  assert.equal(recordedFullCheck(effects, '/repo', 'docs-named-file'), undefined)
  assert.equal(recordedFullCheck(effects, '/repo', 'unknown'), undefined)
})

test('nothing is recorded on a dirty tree, and a note in another shape names nothing', () => {
  const notes = new Map<string, string>()
  assert.match(
    recordFullCheck(new FakeEffects(git(' M a.ts\n', notes)), '/repo', 's', { skipped: [] }),
    /uncommitted changes/,
  )
  assert.equal(notes.size, 0)
  notes.set('HEAD', 'not json')
  notes.set('other', JSON.stringify({ content: 'x', summary: 's' }))
  assert.equal(recordedFullCheck(new FakeEffects(git('', notes)), '/repo', 'HEAD'), undefined)
})

const SKIPPED = { workspace: 'packages/mod', project: 'tsconfig.cc.json', needs: '.cc/index.d.ts' }

test('a record names the tsc projects the check skipped; one that does not say, old or malformed, is still a record', () => {
  const notes = new Map<string, string>()
  const effects = new FakeEffects(git('', notes))
  recordFullCheck(effects, '/repo', 's', { skipped: [SKIPPED] })
  assert.deepEqual(recordedFullCheck(effects, '/repo', 'HEAD')?.skipped, [SKIPPED])
  const { content } = JSON.parse(notes.get('HEAD') ?? '{}') as { content: string }
  for (const skipped of [undefined, 'none', [SKIPPED, { workspace: 'a', project: 'b' }], [null]]) {
    notes.set('HEAD', JSON.stringify({ content, summary: 's', skipped }))
    assert.deepEqual(recordedFullCheck(effects, '/repo', 'HEAD'), { summary: 's', commit: 'HEAD', skipped: undefined })
  }
})

test('what a record says about skipped projects: each by workspace, project and missing file; none; or that it does not say', () => {
  assert.deepEqual(skippedLines([SKIPPED]), [
    'typecheck skipped packages/mod/tsconfig.cc.json: .cc/index.d.ts was not there',
  ])
  assert.deepEqual(skippedLines([]), ['no typecheck project was skipped'])
  assert.deepEqual(skippedLines(undefined), [
    'the record does not say which typecheck projects were skipped (it predates records that name them)',
  ])
})

const CHANGED = { base: 'b'.repeat(40), scope: ['packages/a: 1 source file(s): src/x.ts'] }

test('a changed-only record says so and what it ran on; it counts only when asked for, and a full one comes first', () => {
  const notes = new Map<string, string>()
  const effects = new FakeEffects(git('', notes))
  recordFullCheck(effects, '/repo', 'changed', { skipped: [], changed: CHANGED })
  assert.deepEqual((JSON.parse(notes.get('HEAD') ?? '{}') as { changed?: unknown }).changed, CHANGED)
  assert.equal(recordedFullCheck(effects, '/repo', 'HEAD'), undefined)
  assert.deepEqual(recordedFullCheck(effects, '/repo', 'HEAD', true), {
    summary: 'changed',
    commit: 'HEAD',
    skipped: [],
    changed: CHANGED,
  })
  // A full record of the same content, on a later commit with only docs/ changed, is the one found either way.
  notes.set('earlier', notes.get('HEAD') ?? '')
  notes.delete('HEAD')
  assert.equal(recordedFullCheck(effects, '/repo', 'HEAD', true)?.commit, 'earlier')
  recordFullCheck(new FakeEffects(fakeGit('', { HEAD: LISTINGS['docs-only'] ?? '' }, notes)), '/repo', 'full', {
    skipped: [],
  })
  assert.equal(recordedFullCheck(effects, '/repo', 'HEAD')?.summary, 'full')
  assert.equal(recordedFullCheck(effects, '/repo', 'HEAD', true)?.summary, 'full')
})

test('a changed-only record that does not say what it ran on is no record of either kind', () => {
  const notes = new Map<string, string>()
  const effects = new FakeEffects(git('', notes))
  recordFullCheck(effects, '/repo', 's', { skipped: [] })
  const { content } = JSON.parse(notes.get('HEAD') ?? '{}') as { content: string }
  for (const changed of [null, 'x', { base: 'b' }, { base: 1, scope: [] }, { base: 'b', scope: ['a', 2] }]) {
    notes.set('HEAD', JSON.stringify({ content, summary: 's', skipped: [], changed }))
    assert.equal(recordedFullCheck(effects, '/repo', 'HEAD', true), undefined)
  }
})

test('where --changed measures from: the nearest commit HEAD descends from whose own content its note records', () => {
  const listings = { c3: LISTINGS['HEAD'] ?? '', c2: LISTINGS['code-change'] ?? '', c1: LISTINGS['docs-only'] ?? '' }
  const notes = new Map<string, string>()
  const history = (commits: string, status = 0) =>
    fakeGit('', listings, notes, { 'rev-list': () => ({ status, stdout: commits }) })
  // No note at all, then a note on a commit that is no ancestor.
  assert.equal(recordedAncestor(new FakeEffects(history('c3\nc2\nc1\n')), '/repo'), undefined)
  recordFullCheck(new FakeEffects(fakeGit('', { HEAD: listings.c1 }, notes)), '/repo', 'full', { skipped: [] })
  notes.set('c1', notes.get('HEAD') ?? '')
  notes.delete('HEAD')
  assert.equal(recordedAncestor(new FakeEffects(history('c3\nc2\n')), '/repo'), undefined)
  assert.deepEqual(recordedAncestor(new FakeEffects(history('c3\nc2\nc1\n')), '/repo'), {
    commit: 'c1',
    changed: false,
  })
  // A note on c2 whose content is c1's (written before an amend) does not make c2 the base; a changed-only note on c2
  // of c2's own content does, being nearer.
  notes.set('c2', notes.get('c1') ?? '')
  const effects = new FakeEffects(history('c3\nc2\nc1\n'))
  assert.deepEqual(recordedAncestor(effects, '/repo'), { commit: 'c1', changed: false })
  assert.deepEqual(effects.calls.find((call) => call.args.includes('rev-list'))?.args, [
    'rev-list',
    '--topo-order',
    'HEAD',
  ])
  recordFullCheck(new FakeEffects(fakeGit('', { HEAD: listings.c2 }, notes)), '/repo', 'changed', {
    skipped: [],
    changed: CHANGED,
  })
  notes.set('c2', notes.get('HEAD') ?? '')
  assert.deepEqual(recordedAncestor(new FakeEffects(history('c3\nc2\nc1\n')), '/repo'), {
    commit: 'c2',
    changed: true,
  })
  assert.equal(recordedAncestor(new FakeEffects(history('', 128)), '/repo'), undefined)
})

test('a changed-only check never replaces a full record on HEAD; a full one replaces a changed-only one', () => {
  const notes = new Map<string, string>()
  const effects = new FakeEffects(git('', notes))
  recordFullCheck(effects, '/repo', 'full', { skipped: [] })
  // A full check run again over its own record replaces it.
  assert.match(recordFullCheck(effects, '/repo', 'full again', { skipped: [] }), /^recorded/)
  assert.equal(recordedFullCheck(effects, '/repo', 'HEAD')?.summary, 'full again')
  assert.match(
    recordFullCheck(effects, '/repo', 'changed', { skipped: [], changed: CHANGED }),
    /^not recorded: a full check of this content is already recorded on HEAD/,
  )
  assert.equal(recordedFullCheck(effects, '/repo', 'HEAD')?.summary, 'full again')
  notes.clear()
  recordFullCheck(effects, '/repo', 'changed', { skipped: [], changed: CHANGED })
  assert.match(recordFullCheck(effects, '/repo', 'changed again', { skipped: [], changed: CHANGED }), /^recorded/)
  assert.match(recordFullCheck(effects, '/repo', 'full', { skipped: [] }), /^recorded/)
  assert.equal(recordedFullCheck(effects, '/repo', 'HEAD')?.summary, 'full')
})

test('nothing is recorded when HEAD holds other content than when the check started', () => {
  const notes = new Map<string, string>()
  const effects = new FakeEffects(git('', notes))
  assert.match(
    recordFullCheck(effects, '/repo', 's', { skipped: [], started: 'other content' }),
    /^not recorded: HEAD changed while the check ran/,
  )
  assert.equal(notes.size, 0)
  recordFullCheck(effects, '/repo', 'full', { skipped: [] })
  const { content } = JSON.parse(notes.get('HEAD') ?? '{}') as { content: string }
  notes.clear()
  assert.match(recordFullCheck(effects, '/repo', 's', { skipped: [], started: content }), /^recorded/)
})
