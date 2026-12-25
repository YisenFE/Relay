import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { createWorkbench, type Workbench } from '../src/workbench.ts'

const scratches: string[] = []
const benches: Workbench[] = []
after(() => {
  for (const bench of benches) bench.dispose()
  for (const dir of scratches) rmSync(dir, { recursive: true, force: true })
})

/**
 * A repository with node_modules/dep and a workspace ws/ holding a tracked, a new and an ignored file, and `more` files
 * by path from the root.
 */
function repository(more: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'feishu-cc-workbench-'))
  scratches.push(root)
  const files: Record<string, string> = {
    '.gitignore': 'node_modules/\n',
    'node_modules/dep/index.js': "module.exports = 'dep'\n",
    'ws/.gitignore': 'out/\n',
    'ws/src/a.js': "module.exports = 'original'\n",
    'ws/out/ignored.txt': 'build output\n',
    ...more,
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  spawnSync('git', ['init', '-q'], { cwd: root })
  spawnSync('git', ['add', '-A'], { cwd: root })
  writeFileSync(join(root, 'ws/src/new.js'), "module.exports = 'new'\n")
  return root
}

function bench(root: string, lines: string[] = []): Workbench {
  const made = createWorkbench(root, 'ws', (line) => lines.push(line))
  benches.push(made)
  return made
}

const node = (script: string, timeoutMs = 10_000) => ({ argv: [process.execPath, '-e', script], timeoutMs })

test('a copy holds the tracked and new files of the workspace, not the ignored ones, and reaches node_modules', async () => {
  const workbench = bench(repository())
  const copy = await workbench.copy(0)
  assert.equal(readFileSync(join(copy, 'ws/src/a.js'), 'utf8'), "module.exports = 'original'\n")
  assert.ok(existsSync(join(copy, 'ws/src/new.js')))
  assert.ok(!existsSync(join(copy, 'ws/out/ignored.txt')))
  const run = await workbench.exec(copy, node("process.exit(require('dep') === 'dep' ? 0 : 1)"))
  assert.deepEqual(run, { status: 'passed' })
})

test("a copy holds the repository's tsconfig.base.json where the workspace finds it, and a reset restores it", async () => {
  const base = '{ "compilerOptions": { "strict": true } }\n'
  const workbench = bench(repository({ 'tsconfig.base.json': base, 'README.md': 'not copied\n' }))
  const copy = await workbench.copy(0)
  const read = `process.exit(require('fs').readFileSync('../tsconfig.base.json', 'utf8') === ${JSON.stringify(base)} ? 0 : 1)`
  assert.deepEqual(await workbench.exec(copy, node(read)), { status: 'passed' })
  assert.ok(!existsSync(join(copy, 'README.md')))
  await workbench.exec(copy, node("require('fs').writeFileSync('../tsconfig.base.json', '{}')"))
  await workbench.reset(copy)
  assert.equal(readFileSync(join(copy, 'tsconfig.base.json'), 'utf8'), base)
})

test('a repository without a tsconfig.base.json gives copies without one', async () => {
  const copy = await bench(repository()).copy(0)
  assert.ok(!existsSync(join(copy, 'tsconfig.base.json')))
  assert.ok(existsSync(join(copy, 'ws/src/a.js')))
})

test('a tracked file deleted in the working tree is left out of the copy, as it is on disk', async () => {
  const root = repository()
  rmSync(join(root, 'ws/src/a.js'))
  const copy = await bench(root).copy(0)
  assert.ok(!existsSync(join(copy, 'ws/src/a.js')))
  assert.ok(existsSync(join(copy, 'ws/src/new.js')))
})

test('a written file is what the command sees, and a reset restores it and removes what a run left', async () => {
  const workbench = bench(repository())
  const copy = await workbench.copy(1)
  await workbench.write(copy, 'src/a.js', "module.exports = 'mutated'\n")
  const check = "require('fs').mkdirSync('dist'); process.exit(require('./src/a.js') === 'mutated' ? 0 : 1)"
  assert.deepEqual(await workbench.exec(copy, node(check)), { status: 'passed' })
  await workbench.reset(copy)
  assert.equal(readFileSync(join(copy, 'ws/src/a.js'), 'utf8'), "module.exports = 'original'\n")
  assert.ok(!existsSync(join(copy, 'ws/dist')))
  assert.ok(existsSync(join(copy, 'node_modules/dep')))
})

test('a failing command keeps the lines that say what failed, never a passing test named like a failure', async () => {
  const workbench = bench(repository())
  const copy = await workbench.copy(0)
  const output = [
    'noise',
    '✔ V2 a handler whose call already timed out is dropped',
    'ok 3 - an Error: in a passing name',
    'not ok 4 - the broken one',
    '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
    "  error: 'test timed out after 30000ms'",
    '✖ the test',
  ]
  const run = await workbench.exec(copy, node(`console.log(${JSON.stringify(output.join('\n'))}); process.exit(1)`))
  assert.deepEqual(run, {
    status: 'failed',
    why: [
      'not ok 4 - the broken one',
      'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
      "error: 'test timed out after 30000ms'",
      '✖ the test',
    ],
    failing: [],
  })
  const missing = await workbench.exec(copy, { argv: [join(copy, 'no-such-program')], timeoutMs: 10_000 })
  assert.equal(missing.status, 'failed')
})

test("a command with the gate's reporter says which test files failed, and how", async () => {
  const workbench = bench(repository())
  const copy = await workbench.copy(0)
  const records = [
    { file: 'test/a.test.ts', path: ['fine'], type: 'test', status: 'passed' },
    { file: 'test/b.test.ts', path: ['s', 'bad'], type: 'test', status: 'failed', error: 'expected 1' },
  ]
  const script = `require('fs').writeFileSync('.events', ${JSON.stringify(records.map((r) => JSON.stringify(r)).join('\n'))}); process.exit(1)`
  const run = await workbench.exec(copy, { ...node(script), events: '.events' })
  assert.deepEqual(run, {
    status: 'failed',
    why: ['✖ test/b.test.ts > s > bad: expected 1'],
    failing: ['test/b.test.ts'],
  })
})

test('without records of a failure, a failing command says why from its output', async () => {
  const workbench = bench(repository())
  const copy = await workbench.copy(0)
  const crash = "console.error('✖ the runner crashed'); process.exit(1)"
  // The reporter wrote nothing: the command died before any test ran.
  assert.deepEqual(await workbench.exec(copy, { ...node(crash), events: '.never' }), {
    status: 'failed',
    why: ['✖ the runner crashed'],
    failing: [],
  })
  // The reporter recorded only passing tests: the failure was outside them.
  const passed = JSON.stringify(
    JSON.stringify({ file: 'test/a.test.ts', path: ['fine'], type: 'test', status: 'passed' }),
  )
  const after = `require('fs').writeFileSync('.events', ${passed}); ${crash}`
  assert.deepEqual(await workbench.exec(copy, { ...node(after), events: '.events' }), {
    status: 'failed',
    why: ['✖ the runner crashed'],
    failing: [],
  })
})

test('a command past its time limit is killed with its whole process group', async () => {
  const workbench = bench(repository())
  const copy = await workbench.copy(0)
  // The child outlives its parent unless the group is killed: it would write the file after a second.
  const grandchild = "setTimeout(() => require('fs').writeFileSync('late', ''), 1000)"
  const script = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'inherit' }); setTimeout(() => {}, 60_000)`
  const started = Date.now()
  const run = await workbench.exec(copy, node(script, 300))
  assert.equal(run.status, 'timed out')
  assert.equal(run.why[0], 'timed out after 0.3 s')
  assert.ok(Date.now() - started < 5000)
  await new Promise((resolve) => setTimeout(resolve, 1200))
  assert.ok(!existsSync(join(copy, 'ws/late')))
})

test('a command does not inherit NODE_TEST_CONTEXT, and dispose deletes every copy', async () => {
  const workbench = createWorkbench(repository(), 'ws', () => undefined)
  const copy = await workbench.copy(0)
  process.env['NODE_TEST_CONTEXT'] ??= 'child'
  const run = await workbench.exec(copy, node('process.exit(process.env.NODE_TEST_CONTEXT === undefined ? 0 : 1)'))
  assert.deepEqual(run, { status: 'passed' })
  workbench.dispose()
  assert.ok(!existsSync(copy))
  workbench.dispose()
})

test('dispose kills the commands still running, with their process groups', async () => {
  const workbench = createWorkbench(repository(), 'ws', () => undefined)
  const copy = await workbench.copy(0)
  const marker = join(tmpdir(), `feishu-cc-workbench-marker-${String(process.pid)}`)
  scratches.push(marker)
  const late = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, ''), 1500)`
  const running = workbench.exec(
    copy,
    node(
      `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(late)}], { stdio: 'ignore' }); setTimeout(() => {}, 60_000)`,
    ),
  )
  await new Promise((resolve) => setTimeout(resolve, 300))
  workbench.dispose()
  assert.equal((await running).status, 'failed')
  await new Promise((resolve) => setTimeout(resolve, 1600))
  assert.ok(!existsSync(marker))
})
