import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foreignResolved, publicTarballUrl, rewriteLockfile, rewriteMessage } from '../src/lockfile.ts'

const PUBLIC = 'https://registry.npmjs.org'

test('a mirror tarball URL becomes the same tarball on the public registry', () => {
  assert.equal(
    publicTarballUrl('https://mirror.example/typescript/-/typescript-6.0.3.tgz'),
    `${PUBLIC}/typescript/-/typescript-6.0.3.tgz`,
  )
  assert.equal(
    publicTarballUrl('http://mirror.example:8080/repository/npm/@types/node/-/node-26.6.11.tgz'),
    `${PUBLIC}/@types/node/-/node-26.6.11.tgz`,
  )
})

test('a public URL is left as it is', () => {
  const url = `${PUBLIC}/eslint/-/eslint-10.16.0.tgz`
  assert.equal(publicTarballUrl(url), url)
})

test('a URL that is not a registry tarball is refused', () => {
  assert.throws(() => publicTarballUrl('https://mirror.example/typescript.tgz'), /not a registry tarball/)
  assert.throws(() => publicTarballUrl('git+ssh://git@example.com/a/b.git'), /not a registry tarball/)
  assert.throws(() => publicTarballUrl('https://mirror.example/-/x-1.0.0.tgz'), /not a registry tarball/)
})

function lockfile(packages: Record<string, unknown>): string {
  return `${JSON.stringify({ name: 'demo', lockfileVersion: 3, requires: true, packages }, null, 2)}\n`
}

const MIRRORED = lockfile({
  '': { name: 'demo', workspaces: ['packages/a'] },
  'node_modules/@demo/a': { resolved: 'packages/a', link: true },
  'node_modules/typescript': {
    version: '6.0.3',
    resolved: 'https://mirror.example/typescript/-/typescript-6.0.3.tgz',
    integrity: 'sha512-abc',
    dev: true,
  },
  'node_modules/@types/node': {
    version: '26.6.11',
    resolved: `${PUBLIC}/@types/node/-/node-26.6.11.tgz`,
    integrity: 'sha512-def',
  },
  'packages/a': { name: '@demo/a' },
})

test('rewriting replaces only the mirror URLs and keeps the rest of the file byte for byte', () => {
  const rewritten = rewriteLockfile(MIRRORED)
  assert.equal(rewritten, MIRRORED.replace('https://mirror.example/', `${PUBLIC}/`))
  assert.equal(rewriteLockfile(rewritten), rewritten)
  assert.equal(rewriteMessage(MIRRORED, rewritten), 'package-lock.json rewritten to the public registry')
  assert.equal(rewriteMessage(rewritten, rewritten), 'package-lock.json already named the public registry')
})

test('the check lists every tarball URL that is not on the public registry, and ignores workspace links', () => {
  assert.deepEqual(foreignResolved(MIRRORED), ['https://mirror.example/typescript/-/typescript-6.0.3.tgz'])
  assert.deepEqual(foreignResolved(rewriteLockfile(MIRRORED)), [])
})

test('a public-looking URL on another host or scheme is still foreign', () => {
  const lock = lockfile({
    'node_modules/a': { resolved: 'http://registry.npmjs.org/a/-/a-1.0.0.tgz' },
    'node_modules/b': { resolved: 'https://registry.npmjs.org.mirror.example/b/-/b-1.0.0.tgz' },
  })
  assert.deepEqual(foreignResolved(lock), [
    'http://registry.npmjs.org/a/-/a-1.0.0.tgz',
    'https://registry.npmjs.org.mirror.example/b/-/b-1.0.0.tgz',
  ])
})

test('a file that is not a version 3 lockfile is refused', () => {
  assert.throws(() => foreignResolved('[]'), /lockfile/)
  assert.throws(() => foreignResolved('null'), /lockfile/)
  assert.throws(() => foreignResolved(JSON.stringify({ lockfileVersion: 2, packages: {} })), /lockfileVersion 3/)
  assert.throws(() => foreignResolved(JSON.stringify({ lockfileVersion: 3 })), /packages/)
  assert.throws(() => foreignResolved(lockfile({ 'node_modules/a': { resolved: 7 } })), /node_modules\/a/)
  assert.throws(() => foreignResolved(lockfile({ 'node_modules/b': 'b' })), /node_modules\/b/)
})
