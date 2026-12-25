import assert from 'node:assert/strict'
import { test } from 'node:test'
import { realDependency } from '../src/real-dependencies.ts'

const links: Record<string, string> = {
  '/repo/node_modules/@x/kernel/src/index.ts': '/repo/packages/kernel/src/index.ts',
}
const realpath = (path: string): string => links[path] ?? path

test('a module resolved under node_modules gets its real path', () => {
  assert.equal(
    realDependency('file:///repo/node_modules/@x/kernel/src/index.ts', realpath),
    'file:///repo/packages/kernel/src/index.ts',
  )
})

test('the query and fragment of a module under node_modules are kept', () => {
  assert.equal(
    realDependency('file:///repo/node_modules/@x/kernel/src/index.ts?v=2#top', realpath),
    'file:///repo/packages/kernel/src/index.ts?v=2#top',
  )
})

test('a module outside node_modules keeps its path, linked or not', () => {
  const linked = (): string => '/elsewhere/a.ts'
  for (const url of ['file:///repo/target/worker-0/test/a.test.ts', 'file:///repo/my_node_modules/a.ts']) {
    assert.equal(realDependency(url, linked), url)
  }
})

test('a URL that is not a file is left alone', () => {
  const never = (): string => assert.fail('only a file has a real path')
  for (const url of ['node:fs', 'data:text/javascript,export{}', 'https://example.com/node_modules/a.js']) {
    assert.equal(realDependency(url, never), url)
  }
})
