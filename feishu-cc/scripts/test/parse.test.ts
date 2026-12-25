import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  array,
  filled,
  flag,
  integer,
  number,
  object,
  oneOf,
  optionalObject,
  parseJson,
  reasons,
  strings,
  text,
  Where,
} from '../src/parse.ts'

const AT = new Where('quality/x.json')

test('a place names the file, then the key path inside it', () => {
  assert.equal(AT.toString(), 'quality/x.json')
  assert.equal(AT.key('mutator').key('run').key('flags').item(2).toString(), 'quality/x.json mutator.run.flags[2]')
  assert.throws(() => AT.key('a').fail('is wrong'), { message: 'quality/x.json a: is wrong' })
})

test('each reader returns a value of its shape and refuses any other, saying where', () => {
  assert.deepEqual(parseJson('{"a": 1}', AT), { a: 1 })
  assert.throws(() => parseJson('{', AT), { message: 'quality/x.json: is not JSON' })
  assert.deepEqual(object({ a: 1 }, AT, ['a', 'b']), { a: 1 })
  for (const bad of [null, [], 'x']) assert.throws(() => object(bad, AT), /must be an object/)
  assert.throws(() => object({ a: 1, c: 2, d: 3 }, AT, ['a']), {
    message: 'quality/x.json: "c", "d": not a key the gate reads (it reads a)',
  })
  assert.deepEqual(optionalObject(undefined, AT), {})
  assert.deepEqual(array([1], AT), [1])
  assert.throws(() => array({}, AT), /must be an array/)
  assert.equal(text('', AT), '')
  assert.throws(() => text(1, AT), /must be a string/)
  assert.equal(filled(' x ', AT), ' x ')
  assert.throws(() => filled('  ', AT), /must not be empty/)
  assert.equal(number(1.5, AT), 1.5)
  for (const bad of ['1', Number.NaN, Number.POSITIVE_INFINITY])
    assert.throws(() => number(bad, AT), /must be a number/)
  assert.equal(integer(2, AT, 2), 2)
  for (const bad of [1, 2.5]) assert.throws(() => integer(bad, AT, 2), /must be an integer of at least 2/)
  assert.equal(flag(false, AT), false)
  assert.throws(() => flag(0, AT), /must be true or false/)
  assert.deepEqual(strings(['a'], AT), ['a'])
  assert.throws(() => strings(['a', 1], AT), { message: 'quality/x.json [1]: must be a string' })
  assert.equal(oneOf('b', ['a', 'b'], AT), 'b')
  assert.throws(() => oneOf('c', ['a', 'b'], AT), /must be one of a, b/)
  assert.deepEqual(reasons({ k: 'why' }, AT), new Map([['k', 'why']]))
  assert.deepEqual(reasons(undefined, AT), new Map())
  assert.throws(() => reasons({ k: '' }, AT), { message: 'quality/x.json k: must not be empty' })
})
