import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Serial } from '../src/serial.ts'
import { settle } from './fakes.ts'

test('tasks run one at a time, in order, and a failure stops none after it', async () => {
  const serial = new Serial()
  const log: string[] = []
  let release: () => void = () => undefined
  const first = serial.run(
    () =>
      new Promise<string>((resolve) => {
        log.push('first starts')
        release = () => {
          resolve('one')
        }
      }),
  )
  const second = serial.run(() => Promise.reject(new Error('two')))
  const third = serial.run(() => {
    log.push('third starts')
    return Promise.resolve('three')
  })
  await settle()
  assert.deepEqual(log, ['first starts'])
  release()
  assert.equal(await first, 'one')
  await assert.rejects(second, /two/)
  assert.equal(await third, 'three')
  assert.deepEqual(log, ['first starts', 'third starts'])
})
