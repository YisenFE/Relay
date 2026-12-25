import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { parseCatalogReport } from '../src/catalog.ts'
import { parseJob, runJob } from '../src/jobs.ts'

const roots: string[] = []
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const PLACE = { root: '/repo', workspace: 'packages/a', out: '/repo/packages/a/.metrics/out.json' }
const MUTANT = {
  id: 'a',
  files: [{ path: 'src/a.ts', text: 'x' }],
  command: { argv: ['node'], timeoutMs: 1 },
  retryWhenKilled: false,
}

test('a job reads back in either kind, and only with the keys of its kind', () => {
  const mutants = { kind: 'mutants', ...PLACE, plan: { copies: 2, mutants: [MUTANT] } }
  assert.deepEqual(parseJob(JSON.stringify(mutants), 'job.json'), mutants)
  const catalog = { kind: 'catalog', ...PLACE, copies: 3, run: false }
  assert.deepEqual(parseJob(JSON.stringify(catalog), 'job.json'), catalog)
  const shared = { ...catalog, concurrency: 2 }
  assert.deepEqual(parseJob(JSON.stringify(shared), 'job.json'), shared)
  const only = { ...catalog, only: ['src/a.ts'] }
  assert.deepEqual(parseJob(JSON.stringify(only), 'job.json'), only)
  for (const [bad, problem] of [
    [{ ...catalog, kind: 'lint' }, 'job.json kind: must be one of mutants, catalog'],
    [{ ...catalog, plan: mutants.plan }, 'job.json: "plan": not a key the gate reads'],
    [{ ...mutants, run: true }, 'job.json: "run": not a key the gate reads'],
    [{ ...catalog, copies: 0 }, 'job.json copies: must be an integer of at least 1'],
    [{ ...catalog, concurrency: 0 }, 'job.json concurrency: must be an integer of at least 1'],
    [{ ...catalog, root: '' }, 'job.json root: must not be empty'],
    [{ ...catalog, only: 'src/a.ts' }, 'job.json only:'],
    [{ ...mutants, only: [] }, 'job.json: "only": not a key the gate reads'],
  ] as const) {
    assert.throws(() => parseJob(JSON.stringify(bad), 'job.json'), {
      message: new RegExp(`^${problem.replaceAll(/[()[\].*+?^$|\\]/g, '\\$&')}`),
    })
  }
})

test("a catalog job plans the workspace's catalog and gives the report as JSON", async () => {
  const root = mkdtempSync(join(tmpdir(), 'feishu-cc-jobs-'))
  roots.push(root)
  mkdirSync(join(root, 'ws/src'), { recursive: true })
  writeFileSync(join(root, 'ws/src/a.ts'), 'export const limit = 10\n')
  writeFileSync(
    join(root, 'ws/mutations.mjs'),
    "export default [{ id: 'x', file: 'src/a.ts', find: '10', replace: '11', run: ['node'] }]\n",
  )
  spawnSync('git', ['init', '-q'], { cwd: root })
  const json = await runJob(
    { kind: 'catalog', root, workspace: 'ws', out: join(root, 'out.json'), copies: 1, run: false },
    () => undefined,
  )
  assert.deepEqual(parseCatalogReport(json), {
    problems: [],
    mutants: [{ id: 'x', note: '' }],
    result: { baselines: [], outcomes: [] },
  })
})
