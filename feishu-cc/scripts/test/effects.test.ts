import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { nodeEffects } from '../src/effects.ts'

const scratches: string[] = []
after(() => {
  for (const dir of scratches) rmSync(dir, { recursive: true, force: true })
})

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-cc-effects-'))
  scratches.push(dir)
  return dir
}

test('run returns the exit status of the command, run in the given directory', () => {
  const dir = scratch()
  assert.equal(nodeEffects.run(process.execPath, ['-e', 'process.exit(3)'], dir), 3)
  assert.equal(nodeEffects.run(process.execPath, ['-e', "require('fs').writeFileSync('here', '')"], dir), 0)
  assert.ok(existsSync(join(dir, 'here')))
  assert.equal(nodeEffects.run(process.execPath, ['-e', "process.kill(process.pid, 'SIGTERM')"], dir), null)
})

test('capture returns the exit status and the standard output of the command', () => {
  const dir = scratch()
  const script = "process.stdout.write(process.cwd() + '\\n'); process.exitCode = 1"
  assert.deepEqual(nodeEffects.capture(process.execPath, ['-e', script], dir), {
    status: 1,
    stdout: `${realpathSync(dir)}\n`,
  })
})

test('capture takes any amount of output', () => {
  const big = nodeEffects.capture(process.execPath, ['-e', "process.stdout.write('x'.repeat(3 << 20))"], scratch())
  assert.deepEqual([big.status, big.stdout.length], [0, 3 << 20])
})

test('read returns the text of a file, or undefined when there is none', () => {
  const dir = scratch()
  writeFileSync(join(dir, 'a.txt'), 'text')
  assert.equal(nodeEffects.read(join(dir, 'a.txt')), 'text')
  assert.equal(nodeEffects.read(join(dir, 'missing.txt')), undefined)
})

test('exists says whether a file or a directory is there', () => {
  const dir = scratch()
  writeFileSync(join(dir, 'a.txt'), '')
  assert.deepEqual(
    [nodeEffects.exists(join(dir, 'a.txt')), nodeEffects.exists(dir), nodeEffects.exists(join(dir, 'b'))],
    [true, true, false],
  )
})

test('write creates the missing directories', () => {
  const dir = scratch()
  nodeEffects.write(join(dir, 'a/quality/a.json'), '{}\n')
  assert.equal(readFileSync(join(dir, 'a/quality/a.json'), 'utf8'), '{}\n')
})

test('remove deletes a file or a whole directory, and accepts one that is already gone', () => {
  const dir = scratch()
  mkdirSync(join(dir, 'd/e'), { recursive: true })
  writeFileSync(join(dir, 'd/e/f'), '')
  writeFileSync(join(dir, 'g'), '')
  nodeEffects.remove(join(dir, 'd'))
  nodeEffects.remove(join(dir, 'g'))
  nodeEffects.remove(join(dir, 'never'))
  assert.equal(existsSync(join(dir, 'd')), false)
  assert.equal(existsSync(join(dir, 'g')), false)
})

test('emptyDir leaves an empty directory, whether or not it existed', () => {
  const dir = scratch()
  mkdirSync(join(dir, 'coverage'))
  writeFileSync(join(dir, 'coverage/old'), '')
  nodeEffects.emptyDir(join(dir, 'coverage'))
  nodeEffects.emptyDir(join(dir, 'fresh/coverage'))
  assert.deepEqual(nodeEffects.glob('**/*', join(dir, 'coverage')), [])
  assert.ok(existsSync(join(dir, 'fresh/coverage')))
})

test('glob lists matching files relative to the directory, sorted, including inside dot directories', () => {
  const dir = scratch()
  for (const path of ['src/b.ts', 'src/a/c.ts', 'src/d.js', '.metrics/mutate/x.edn']) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), '')
  }
  assert.deepEqual(nodeEffects.glob('src/**/*.ts', dir), ['src/a/c.ts', 'src/b.ts'])
  assert.deepEqual(nodeEffects.glob('.metrics/mutate/*.edn', dir), ['.metrics/mutate/x.edn'])
  assert.deepEqual(nodeEffects.glob('src/**/*.ts', join(dir, 'missing')), [])
})

test('log writes a line to standard output', () => {
  const dir = scratch()
  const script = join(dir, 'log.ts')
  const module = new URL('../src/effects.ts', import.meta.url).href
  writeFileSync(script, `import { nodeEffects } from ${JSON.stringify(module)}\nnodeEffects.log('hello')\n`)
  assert.equal(spawnSync(process.execPath, [script], { encoding: 'utf8' }).stdout, 'hello\n')
})
