import assert from 'node:assert/strict'
import { test } from 'node:test'
import { meetsNodeRequirement } from '../src/index.ts'

test('by default the requirement is the engines field of the bridge package.json: Node 26 or later', () => {
  for (const version of ['v26.0.0', 'v26.13.0', 'v27.1.2', 'v100.0.0']) {
    assert.equal(meetsNodeRequirement(version), true, version)
  }
  for (const version of ['v25.9.9', 'v2.60.0', 'v6.26.0']) assert.equal(meetsNodeRequirement(version), false, version)
})

test('an unreadable version fails', () => {
  for (const version of ['26.13.0', 'v26', '', 'node v26.0.0']) {
    assert.equal(meetsNodeRequirement(version), false, version)
  }
})

test('the requirement is read from the range it is given', () => {
  assert.equal(meetsNodeRequirement('v24.0.0', '>=24'), true)
  assert.equal(meetsNodeRequirement('v23.11.0', '>=24'), false)
  assert.equal(meetsNodeRequirement('v30.0.0', '>=30'), true)
})

test('a range other than >=N is refused rather than guessed at', () => {
  for (const range of ['^26', '>=26.1', '26', ''])
    assert.throws(() => meetsNodeRequirement('v26.0.0', range), /engines/)
})

test('the Node running these tests passes', () => {
  assert.equal(meetsNodeRequirement(process.version), true)
})
