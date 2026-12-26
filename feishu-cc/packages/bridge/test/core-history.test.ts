// `sessions.history`, `sessions.answer` and `sessions.ask` at the core seam: a transcript read back, a slash command
// answered without the terminal, and something asked of a model beside the session, through the adapter of the session's
// agent, as the plugins ask for them.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coreWorld, registration } from './core-world.ts'

test('sessions.history answers what the adapter of the session’s agent read back', async (t) => {
  const { via } = await coreWorld(t)
  via.sessions.upsert(registration('s1'))
  assert.deepEqual(await via.sessions.history('s1', null), { updates: [], lastUuid: null })
})

test('sessions.history is undefined when no adapter answers for the agent, and rejects for a session not registered', async (t) => {
  const { via } = await coreWorld(t)
  via.sessions.upsert({ ...registration('s1'), agent: 'nobody' })
  assert.equal(await via.sessions.history('s1', 'p1'), undefined)
  await assert.rejects(via.sessions.history('gone', null))
})

test('sessions.answer is what the adapter answers the command with; undefined for one it leaves to the terminal, one it fails on, and when no adapter answers', async (t) => {
  const { via } = await coreWorld(t)
  via.sessions.upsert(registration('s1'))
  assert.deepEqual(await via.sessions.answer('s1', '/who'), {
    title: '谁',
    facts: [{ label: '名字', value: '甲' }],
    note: '现在',
  })
  assert.equal(await via.sessions.answer('s1', '/compact'), undefined)
  assert.equal(await via.sessions.answer('s1', '/broken'), undefined)
  via.sessions.upsert({ ...registration('s2'), agent: 'nobody' })
  assert.equal(await via.sessions.answer('s2', '/who'), undefined)
  await assert.rejects(via.sessions.answer('gone', '/who'))
})

test('sessions.ask is what the model said, told how to take the text; undefined when the adapter fails, and when none answers', async (t) => {
  const { via } = await coreWorld(t)
  via.sessions.upsert(registration('s1'))
  assert.equal(await via.sessions.ask('s1', '一句话', '全文'), '一句话：全文')
  assert.equal(await via.sessions.ask('s1', '一句话', '/broken'), undefined)
  via.sessions.upsert({ ...registration('s2'), agent: 'nobody' })
  assert.equal(await via.sessions.ask('s2', '一句话', '全文'), undefined)
  await assert.rejects(via.sessions.ask('gone', '一句话', '全文'))
})
