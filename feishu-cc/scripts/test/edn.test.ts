import assert from 'node:assert/strict'
import { test } from 'node:test'
import { field, isList, keyword, parseEdn } from '../src/edn.ts'

test('scalars', () => {
  assert.equal(parseEdn('nil'), null)
  assert.equal(parseEdn('true'), true)
  assert.equal(parseEdn('false'), false)
  assert.equal(parseEdn('42'), 42)
  assert.equal(parseEdn('-3.5'), -3.5)
  assert.equal(parseEdn('97.8723'), 97.8723)
  assert.equal(parseEdn('1e3'), 1000)
  assert.equal(parseEdn('"a \\"quoted\\" \\\\ path\\n"'), 'a "quoted" \\ path\n')
  assert.deepEqual(parseEdn(':survived'), keyword('survived'))
  assert.deepEqual(parseEdn(':start-line'), keyword('start-line'))
})

test('vectors, lists and maps, with commas as whitespace and comments skipped', () => {
  assert.deepEqual(parseEdn('[1, 2 ,3]'), [1, 2, 3])
  assert.deepEqual(parseEdn('(1 2)'), [1, 2])
  assert.deepEqual(parseEdn('[]'), [])
  assert.deepEqual(parseEdn('{:a 1, "b" [nil]} ; trailing note'), {
    entries: [
      [keyword('a'), 1],
      ['b', [null]],
    ],
  })
})

test('a crapper snapshot reads back field by field', () => {
  const edn = parseEdn(`{:entries [
  {:name "validate", :namespace "runtime.Runtime", :complexity 54, :coverage 100.0, :crap 54.0}
  {:name "isJSON", :namespace "runtime", :complexity 10, :coverage nil, :crap nil}
]}`)
  const entries = field(edn, 'entries')
  assert.ok(isList(entries))
  assert.equal(entries.length, 2)
  assert.equal(field(entries[0], 'name'), 'validate')
  assert.equal(field(entries[0], 'crap'), 54)
  assert.equal(field(entries[1], 'coverage'), null)
  assert.equal(field(entries[1], 'missing'), undefined)
})

test('field looks keys up by keyword only, and only in maps', () => {
  const map = parseEdn('{"name" 1 :name 2}')
  assert.equal(field(map, 'name'), 2)
  assert.equal(field([1], 'name'), undefined)
  assert.equal(field('name', 'name'), undefined)
})

test('malformed text is refused with the offset', () => {
  assert.throws(() => parseEdn(''), /end of input/)
  assert.throws(() => parseEdn('[1 2'), /end of input/)
  assert.throws(() => parseEdn('{:a}'), /odd number/)
  assert.throws(() => parseEdn('"open'), /unterminated string/)
  assert.throws(() => parseEdn('1 2'), /unexpected text at 2/)
  assert.throws(() => parseEdn('[1 }'), /unexpected } at 3/)
  assert.throws(() => parseEdn('symbol'), /unsupported value at 0/)
  assert.throws(() => parseEdn(':'), /unsupported value at 0/)
  assert.throws(() => parseEdn('"\\q"'), /unsupported escape/)
})
