import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Counter, grade, isAdult, sumEven, sumOdd } from '../src/sample.ts'

test('grade', () => {
  const cases: [number, string][] = [
    [95, 'A'],
    [85, 'B'],
    [75, 'C'],
    [65, 'D'],
    [55, 'E'],
    [45, 'F'],
    [35, 'G'],
    [25, 'H'],
    [15, 'I'],
    [5, 'J'],
  ]
  for (const [score, expected] of cases) assert.equal(grade(score), expected)
  for (const [score, expected] of [
    [91, 'A'],
    [90, 'B'],
    [81, 'B'],
    [80, 'C'],
    [71, 'C'],
    [70, 'D'],
    [61, 'D'],
    [60, 'E'],
    [51, 'E'],
    [50, 'F'],
    [41, 'F'],
    [40, 'G'],
    [31, 'G'],
    [30, 'H'],
    [21, 'H'],
    [20, 'I'],
    [11, 'I'],
    [10, 'J'],
  ] as const) {
    assert.equal(grade(score), expected)
  }
})

test('isAdult, away from the boundary', () => {
  assert.equal(isAdult(30), true)
  assert.equal(isAdult(5), false)
})

test('sums', () => {
  assert.equal(sumOdd([1, 2, 3]), 4)
  assert.equal(sumEven([1, 2, 4]), 6)
  assert.equal(sumOdd([]), 0)
})

test('counter', () => {
  const counter = new Counter()
  assert.equal(counter.next(), 1)
  assert.equal(counter.next(), 2)
})
