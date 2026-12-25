import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseTail, readFirstPrompt, readTail } from '../src/transcript.ts'

let n = 0
const line = (entry: object): string => JSON.stringify({ uuid: `u${++n}`, timestamp: '2026-12-25T01:00:00.000Z', ...entry })
const human = (content: unknown, origin: object = { kind: 'human' }): string => line({ type: 'user', origin, message: { role: 'user', content } })
const says = (id: string, ...content: object[]): string => line({ type: 'assistant', message: { id, content } })
const text = (words: string): object => ({ type: 'text', text: words })

test('what it said last is the whole last message, not an earlier line of the same turn', () => {
  const tail = parseTail([human('改一下'), says('m1', text('我先看看'), { type: 'tool_use', name: 'Bash', input: {} }), line({ type: 'user', message: { content: [{ type: 'tool_result' }] } }), says('m2', text('改好了。')), says('m2', text('要推吗？'))].join('\n'))
  assert.equal(tail.said, '改好了。\n要推吗？')
  assert.equal(tail.approval, undefined)
  assert.deepEqual(tail.told, ['改一下'])
})

test('a word sent from Feishu counts as the user; a notice of a background task does not', () => {
  const tail = parseTail([human('从飞书说的', { kind: 'plugin', plugin: 'feishu-cc' }), human('<task-notification>', { kind: 'task-notification' }), says('m', text('好'))].join('\n'))
  assert.deepEqual(tail.told, ['从飞书说的'])
})

test('a slash command after the answer leaves the answer standing', () => {
  const tail = parseTail([human('改一下'), says('m', text('改好了')), human('<command-name>/model</command-name><command-args>opus</command-args>'), human('<local-command-stdout>ok</local-command-stdout>')].join('\n'))
  assert.equal(tail.said, '改好了')
  assert.deepEqual(tail.told, ['/model opus', '改一下'])
})

test('held up on a question it shows the question and its options; on a tool, what is to be approved', () => {
  const asked = parseTail([human('做'), says('m', { type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: '留几天？', options: [{ label: '7 天' }, { label: '30 天' }] }] } })].join('\n'))
  assert.deepEqual(asked.question, { text: '留几天？', options: ['7 天', '30 天'] })
  const tool = parseTail([human('做'), says('m', { type: 'tool_use', name: 'Bash', input: { command: 'git push', description: 'Push' } })].join('\n'))
  assert.equal(tool.approval, 'Bash Push')
})

test('a subagent and a half-written last line are not read as the session', () => {
  const tail = parseTail(['ut off first line"}', human('做'), says('m', text('做完了')), line({ type: 'assistant', isSidechain: true, message: { id: 's', content: [text('子代理的话')] } }), '{"type":"assis'].join('\n'))
  assert.equal(tail.said, '做完了')
})

test('it reads further back when the end of the file is all tool output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'next-in-line-'))
  try {
    const path = join(dir, 't.jsonl')
    const bulk = line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(900_000) }] } })
    writeFileSync(path, [human('第一句'), says('m1', text('好')), human('改一下'), says('m2', text('改好了')), bulk].join('\n'))
    assert.equal(readTail(path).said, '改好了')
    assert.equal(readTail(path).told[0], '改一下')
    assert.equal(readFirstPrompt(path), '第一句')
  } finally {
    rmSync(dir, { recursive: true })
  }
})
