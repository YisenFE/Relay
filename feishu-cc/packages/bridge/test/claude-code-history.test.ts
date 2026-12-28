// The `history` op of the `claude-code` adapter (M7): what it reads back of a transcript, a turn or the whole session,
// on ticket 24's fixtures, and asked through `agent.adapter` as the plugins that show output ask.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { historyOf } from '../src/plugins/claude-code/history.ts'
import { CONFIG_DIR, registrationOf, world } from './claude-code-world.ts'
import { transcripts } from './fixtures/transcript-files.ts'

const T = Date.UTC(2026, 11, 9, 8, 0, 0)

function fixture(name: string): string[] {
  return readFileSync(new URL(`fixtures/transcripts/${name}.jsonl`, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line !== '')
}

function turns(lines: readonly string[], promptId: string | null = null): string[] {
  return [...new Set(historyOf(lines, promptId).updates.map((update) => update.promptId.slice(0, 8)))]
}

test('the whole session is every turn of the current branch, without those a rewind left behind; lastUuid is its last entry', () => {
  assert.deepEqual(turns(fixture('terminal')), ['560b7ee0', '60b3f5d2'])
  assert.deepEqual(turns(fixture('rewind')), ['60b3f5d2'])
  assert.equal(historyOf(fixture('terminal'), null).lastUuid?.slice(0, 8), 'e20fa31f')
  assert.deepEqual(historyOf([], null), { updates: [], lastUuid: null })
})

test('one turn is its own updates in order: the question, the tool call, its result, the answer, its end', () => {
  const whole = historyOf(fixture('terminal'), null).updates
  const promptId = whole.at(-1)?.promptId ?? ''
  const { updates } = historyOf(fixture('terminal'), promptId)
  assert.deepEqual(
    updates.map((update) => update.kind),
    ['message_chunk', 'tool_call', 'tool_call_update', 'message_chunk', 'turn_ended'],
  )
})

test('asked through agent.adapter, it answers what the file of the session holds, or that there is no such session', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  transcripts.files.set(`${CONFIG_DIR}/projects/p/s-1.jsonl`, fixture('terminal'))
  const answer = await w.adapter('claude-code', { op: 'history', sessionId: 's-1', promptId: null })
  assert.deepEqual(answer, { history: historyOf(fixture('terminal'), null) })
  assert.deepEqual(await w.adapter('claude-code', { op: 'history', sessionId: 'gone', promptId: null }), {
    failed: '这个会话没有登记',
  })
})

test('how the latest turn ended: with Claude’s answer, interrupted by Esc, on an API error, or none of them, as while it runs; a slash command after it changes nothing', () => {
  const user = (uuid: string, content: unknown, rest: object = {}): object => ({
    type: 'user',
    uuid,
    promptId: 'p1',
    message: { content },
    ...rest,
  })
  const said = (uuid: string, block: object, model = 'claude-haiku-4-5'): object => ({
    type: 'assistant',
    uuid,
    message: { model, content: [block] },
  })
  const text = { type: 'text', text: '好了' }
  const asked = user('a', '你好', { turnOrigin: 'human' })
  const answered = [asked, said('b', text)]
  const called = said('c', { type: 'tool_use', id: 't', name: 'Bash', input: {} })
  const stopped = user('d', [{ type: 'text', text: '[Request interrupted by user for tool use]' }])
  const endedOf = (...entries: object[]) =>
    historyOf(
      entries.map((entry) => JSON.stringify(entry)),
      null,
    ).ended
  assert.equal(endedOf(...answered), 'answer')
  assert.equal(endedOf(...answered, user('e', '<command-name>/effort</command-name>')), 'answer')
  assert.equal(endedOf(asked, called, stopped), 'interrupted')
  assert.equal(endedOf(...answered, stopped, { ...asked, uuid: 'f' }), undefined, 'the next turn runs')
  assert.equal(endedOf(...answered, called), undefined, 'a tool runs')
  const failed = { ...said('b', text, '<synthetic>'), isApiErrorMessage: true }
  assert.equal(endedOf(asked, failed), 'error')
  assert.equal(endedOf(asked, failed, { ...asked, uuid: 'f' }), undefined, 'gone on with')
  assert.equal(endedOf(asked, said('b', text, '<synthetic>')), undefined, 'something else Claude Code wrote')
  assert.equal(endedOf(user('a', '[Request interrupted by user]', { turnOrigin: 'human' })), undefined, 'typed')
  assert.equal(endedOf(...answered, { ...stopped, isSidechain: true }), 'answer', 'a subagent’s')
})

test('what came after the latest turn, a slash command and what it printed, is of the session too; before any turn as well', () => {
  const entry = (uuid: string, parentUuid: string | null, content: string): object => {
    const from = { promptId: 'p2', origin: { kind: 'plugin', name: 'feishu-cc' } }
    return { type: 'user', uuid, parentUuid, ...from, message: { content } }
  }
  const command = [
    entry('c', 'b', '<command-name>/effort</command-name>\n<command-args>medium</command-args>'),
    entry('d', 'c', '<local-command-stdout>Set effort level to medium</local-command-stdout>'),
  ]
  const turn = [
    { type: 'user', uuid: 'a', parentUuid: null, promptId: 'p1', turnOrigin: 'human', message: { content: '你好' } },
    { type: 'assistant', uuid: 'b', parentUuid: 'a', message: { content: [{ type: 'text', text: '在' }] } },
  ]
  const kinds = (entries: object[]): string[] => {
    const lines = entries.map((each) => JSON.stringify(each))
    return historyOf(lines, null).updates.map(({ kind }) => kind)
  }
  assert.deepEqual(kinds([...turn, ...command]), ['message_chunk', 'message_chunk', 'command', 'command_output'])
  assert.deepEqual(kinds(command), ['command', 'command_output'])
  // Rewound to before the turn: it is on another branch.
  const [first = {}, ...rest] = command
  assert.deepEqual(kinds([...turn, { ...first, parentUuid: null }, ...rest]), ['command', 'command_output'])
})
