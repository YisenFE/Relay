import assert from 'node:assert/strict'
import { test } from 'node:test'
import { enclosing, functionName, type ScoredFunction } from '../src/functions.ts'

const fn = (name: string, startLine: number, endLine: number, startByte: number): ScoredFunction => ({
  file: 'src/a.ts',
  name,
  startLine,
  endLine,
  startByte,
  endByte: startByte + 100,
})

test('the function enclosing a line is the innermost one holding it, its first and last lines included', () => {
  const outer = fn('outer', 1, 20, 0)
  const inner = fn('inner', 5, 9, 40)
  for (const order of [
    [outer, inner],
    [inner, outer],
  ]) {
    assert.equal(enclosing(order, 'src/a.ts', 7), inner)
    assert.equal(enclosing(order, 'src/a.ts', 5), inner)
    assert.equal(enclosing(order, 'src/a.ts', 9), inner)
    assert.equal(enclosing(order, 'src/a.ts', 10), outer)
  }
  assert.equal(enclosing([outer], 'src/a.ts', 21), undefined)
  assert.equal(enclosing([outer], 'src/b.ts', 7), undefined)
})

test("a function's name drops the module, keeps the class, and keeps a namespace from another module whole", () => {
  assert.equal(functionName('src/runtime.ts', 'runtime', 'createKernel'), 'createKernel')
  assert.equal(functionName('src/runtime.ts', 'runtime.Runtime', 'validate'), 'Runtime.validate')
  assert.equal(functionName('src/main/gate-reporter.ts', 'main.gate-reporter', 'gateReporter'), 'gateReporter')
  assert.equal(functionName('src/a.ts', 'other.B', 'm'), 'other.B.m')
})
