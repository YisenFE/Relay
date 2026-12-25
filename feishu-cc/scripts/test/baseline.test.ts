import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compare, lineText, numbered, pairUp, serializeList } from '../src/baseline.ts'

const id = (x: string): string => x.split(':')[0] ?? ''

test('each finding pairs with one entry of the same key; the rest are unexcused or unused', () => {
  const paired = pairUp(['a:1', 'a:2', 'b:1'], id, ['a', 'c'], (e) => e)
  assert.deepEqual(paired, { unexcused: ['a:2', 'b:1'], pairs: [['a:1', 'a']], moved: [], unused: ['c'] })
})

test('through a migration, the leftovers pair where it allows, as many as can pair at once', () => {
  // x fits both entries, y only the first: a greedy pass would give the first to x and leave y unexcused.
  const fits = (f: string, e: string): boolean => (f === 'x' ? true : e === 'first')
  const paired = pairUp(
    ['x', 'y'],
    (f) => f,
    ['first', 'second'],
    (e) => e,
    fits,
  )
  assert.deepEqual(paired.unexcused, [])
  assert.deepEqual(paired.unused, [])
  assert.deepEqual(new Set(paired.moved.map(([f, e]) => `${f}=${e}`)), new Set(['x=second', 'y=first']))
  assert.deepEqual(paired.pairs, paired.moved)
})

test('an augmenting path that fails leaves every earlier pair as it was', () => {
  // f1 fits e1 and e2, f3 only e2, f2 only e1. Placing f2 tries to move f1 to e2, which f3 holds and cannot leave:
  // f1 keeps e1 and f2 stays unexcused. e3 fits nothing and stays unused.
  const fits = (f: string, e: string): boolean =>
    ({ f1: ['e1', 'e2'], f3: ['e2'], f2: ['e1'] })[f]?.includes(e) === true
  const paired = pairUp(
    ['f1', 'f3', 'f2'],
    (f) => f,
    ['e1', 'e2', 'e3'],
    (e) => e,
    fits,
  )
  assert.deepEqual(paired.unexcused, ['f2'])
  assert.deepEqual(paired.unused, ['e3'])
  assert.deepEqual(new Set(paired.moved.map(([f, e]) => `${f}=${e}`)), new Set(['f1=e1', 'f3=e2']))
})

test('keys compare by code unit: before, after or equal', () => {
  assert.deepEqual([compare('B', 'a'), compare('a', 'B'), compare('a', 'a')], [-1, 1, 0])
})

test('a migration never pairs what an exact key already paired, nor what it does not allow', () => {
  const paired = pairUp(
    ['a', 'z'],
    (f) => f,
    ['a', 'b'],
    (e) => e,
    () => false,
  )
  assert.deepEqual(paired, { unexcused: ['z'], pairs: [['a', 'a']], moved: [], unused: ['b'] })
})

test('a baseline file lists its entries sorted by key, the same on every rewrite; no entry is no file', () => {
  const text = serializeList('items', [{ k: 'b' }, { k: 'B' }, { k: 'a' }], (item) => item.k)
  assert.equal(text, `${JSON.stringify({ items: [{ k: 'B' }, { k: 'a' }, { k: 'b' }] }, null, 2)}\n`)
  assert.equal(serializeList('items', [], String), undefined)
})

test("a line's text is the line around a byte offset, trimmed, spaces collapsed, whatever the encoding before it", () => {
  const source = Buffer.from('const é = 1\n    return  a ?? b\nlast', 'utf8')
  assert.equal(lineText(source, source.indexOf('??')), 'return a ?? b')
  assert.equal(lineText(source, 0), 'const é = 1')
  assert.equal(lineText(source, source.indexOf('=')), 'const é = 1')
  assert.equal(lineText(source, source.length - 1), 'last')
})

test('items sharing a key are numbered in order from 1', () => {
  assert.deepEqual(
    numbered(['a', 'b', 'a', 'a'], (x) => x),
    [
      ['a', 1],
      ['b', 1],
      ['a', 2],
      ['a', 3],
    ],
  )
})
