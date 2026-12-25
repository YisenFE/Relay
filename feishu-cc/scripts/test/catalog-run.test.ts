import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { runCatalog } from '../src/catalog-run.ts'

const roots: string[] = []
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const RUN = JSON.stringify([process.execPath, '--test', 'test/a.test.js'])

/** A repository whose workspace ws/ has a source, a test that pins `limit`, and the given catalog. */
function repository(catalog: string, survivors?: string): string {
  const root = mkdtempSync(join(tmpdir(), 'feishu-cc-catalog-'))
  roots.push(root)
  const files: Record<string, string> = {
    'node_modules/.keep': '',
    'ws/package.json': '{ "type": "commonjs" }\n',
    'ws/src/a.js': 'exports.limit = 10\nexports.name = "a"\n',
    'ws/test/a.test.js':
      "const test = require('node:test')\nconst assert = require('node:assert')\ntest('limit', () => assert.equal(require('../src/a.js').limit, 10))\n",
    'ws/mutations.mjs': catalog,
    ...(survivors === undefined ? {} : { 'ws/survivors.json': survivors }),
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  spawnSync('git', ['init', '-q'], { cwd: root })
  return root
}

test('the catalog runs in copies: a mutant the tests catch is killed, one they miss survives', async () => {
  const catalog = `export default [
  { id: 'limit', note: 'limit 10 becomes 11', file: 'src/a.js', find: 'limit = 10', replace: 'limit = 11', run: ${RUN} },
  { id: 'name', note: 'the name changes', file: 'src/a.js', find: '"a"', replace: '"b"', run: ${RUN} },
]\n`
  const root = repository(catalog, '{ "name": "no test reads it" }\n')
  const lines: string[] = []
  const report = await runCatalog(root, 'ws', { copies: 2, run: true }, (line) => lines.push(line))
  assert.deepEqual(report.problems, [])
  assert.deepEqual(report.mutants, [
    { id: 'limit', note: 'limit 10 becomes 11' },
    { id: 'name', note: 'the name changes' },
  ])
  assert.deepEqual(
    report.result.outcomes.map((o) => [o.id, o.run.status]),
    [
      ['limit', 'failed'],
      ['name', 'passed'],
    ],
  )
  assert.ok(lines.includes('[catalog] ws: 2 mutants in 2 copies'))
  const shared: string[] = []
  await runCatalog(root, 'ws', { copies: 2, run: true }, (line) => shared.push(line), 3)
  assert.ok(shared.includes('[catalog] ws: 2 mutants in 2 copies, each running at most 3 test files at once'))
  assert.equal(readFileSync(join(root, 'ws/src/a.js'), 'utf8'), 'exports.limit = 10\nexports.name = "a"\n')
})

test('a catalog whose find text is gone runs nothing and reports the problem', async () => {
  const catalog = `export default [
  { id: 'gone', file: 'src/a.js', find: 'limit = 9', replace: 'x', run: ${RUN} },
  { id: 'fine', file: 'src/a.js', find: 'limit = 10', replace: 'limit = 11', run: ${RUN} },
]\n`
  const report = await runCatalog(repository(catalog), 'ws', { copies: 2, run: true }, () => undefined)
  assert.deepEqual(report.problems, ['gone: its find text occurs 0 times in src/a.js, not once'])
  assert.deepEqual(report.result, { baselines: [], outcomes: [] })
})

test('planning alone checks the catalog and runs nothing', async () => {
  const catalog = `export default [{ id: 'fine', file: 'src/a.js', find: 'limit = 10', replace: 'limit = 11', run: ${RUN} }]\n`
  const lines: string[] = []
  const report = await runCatalog(
    repository(catalog, '{ "gone": "listed, but no such mutant" }\n'),
    'ws',
    { copies: 2, run: false },
    (line) => lines.push(line),
  )
  assert.deepEqual(report.problems, ['gone: listed in survivors.json, but there is no such mutant'])
  const clean = await runCatalog(repository(catalog), 'ws', { copies: 2, run: false }, (line) => lines.push(line))
  assert.deepEqual([clean.problems, clean.result, lines], [[], { baselines: [], outcomes: [] }, []])
})

test('a module without a default export is refused', async () => {
  await assert.rejects(
    runCatalog(repository('export const x = 1\n'), 'ws', { copies: 1, run: true }, () => undefined),
    /mutations\.mjs/,
  )
})

test('with only some files in scope, every mutant is planned and only those that edit one of them run', async () => {
  const catalog = `export default [
  { id: 'limit', note: 'a', file: 'src/a.js', find: 'limit = 10', replace: 'limit = 11', run: ${RUN} },
  { id: 'type', note: 'b', file: 'package.json', find: '"commonjs"', replace: '"commonjs" ', run: ${RUN} },
  { id: 'gone', note: 'c', file: 'package.json', find: 'no such text', replace: 'x', run: ${RUN} },
]\n`
  const broken = await runCatalog(
    repository(catalog),
    'ws',
    { copies: 1, run: true, only: ['src/a.js'] },
    () => undefined,
  )
  assert.deepEqual(broken.problems, ['gone: its find text occurs 0 times in package.json, not once'])
  const fine = catalog.replace(/^.*'gone'.*\n/m, '')
  const root = repository(fine)
  const lines: string[] = []
  const report = await runCatalog(root, 'ws', { copies: 1, run: true, only: ['src/a.js'] }, (l) => lines.push(l))
  assert.deepEqual(
    report.result.outcomes.map((o) => [o.id, o.run.status]),
    [['limit', 'failed']],
  )
  assert.deepEqual(
    report.mutants.map((m) => m.id),
    ['limit', 'type'],
  )
  assert.ok(lines.includes('[catalog] ws: 1 of 2 mutants edit a file in scope'))
  const none: string[] = []
  const idle = await runCatalog(root, 'ws', { copies: 1, run: true, only: ['src/b.js'] }, (l) => none.push(l))
  assert.deepEqual(
    [idle.result, none],
    [{ baselines: [], outcomes: [] }, ['[catalog] ws: 0 of 2 mutants edit a file in scope']],
  )
})
