// How Claude Code's terminal words a tool call (src/plugins/claude-code/look.ts), against what 2.1.358 drew in
// disposable sessions on 2026-12-24.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Json } from '../src/host/contract.ts'
import { advisedLook, advisingLook, cameOf as cameIn, lookOf, refusedLook } from '../src/plugins/claude-code/look.ts'

function cameOf(name: string, input: Json, result: Json): string {
  return cameIn(name, input, result, '/work')
}

/** The call's line, and how it counts: `Read(a.ts) · Read file`. */
function read(name: string, input: Json, cwd = '/work'): string | null {
  const look = lookOf(name, input, cwd)
  if (look === null) return null
  const { tally } = look
  return `${look.name}${look.rest}${tally === null ? '' : ` · ${tally.done} ${tally.one} · ${tally.now}`}`
}

test('a shell command counts as a search, a read or a listing only when that is all it does', () => {
  const kinds = Object.entries({
    'cat words3/a.txt': 'Read',
    'head -1 words3/c.txt': 'Read',
    'find words3 -name a.txt': 'Searched for',
    'wc -l words3/a.txt': 'Read',
    'cat words3/a.txt | grep one': 'Searched for',
    'rg -n one words3; echo ok': 'Searched for',
    'ls words1': 'Listed',
    "grep 'a && b' x": 'Searched for',
    'sed -n 1p words3/a.txt': 'Ran',
    'cd words3 && ls': 'Ran',
    'git status --short': 'Ran',
    'sleep 5; cat words4/a.txt': 'Ran',
    'echo a': 'Ran',
    'cat words5/a.txt > words5/b.txt': 'Ran',
    'find words5 -name zz -delete': 'Ran',
    'cat words5/a.txt 2>/dev/null': 'Read',
    'sort words5/a.txt': 'Read',
    'jq .a words5/j.json': 'Read',
    'awk "{print}" words5/a.txt': 'Read',
    'stat words5/a.txt': 'Read',
    'diff words5/a.txt words5/a.txt': 'Ran',
    pwd: 'Ran',
    'grep one words5/a.txt & wait': 'Ran',
    'ls words5 && cat words5/a.txt': 'Listed',
    'tail -n 1 words5/a.txt | wc -l': 'Read',
    'find words5 -type f -exec cat {} +': 'Searched for',
    'cut -c1 words5/a.txt': 'Read',
    'du -sh words5': 'Listed',
    'which node': 'Searched for',
    'printf hi | cat': 'Read',
    // Not measured: what deletes or writes is never shown as a look.
    'find . -exec rm {} +': 'Ran',
    'cat a >> b': 'Ran',
    'sort -o a a': 'Ran',
    'uniq a b': 'Ran',
    'uniq -c a | head': 'Read',
    'cat $(make)': 'Ran',
    'cat "$(make)"': 'Ran',
    "grep '$(x)' a": 'Searched for',
    'awk \'{print > "f"}\' a': 'Ran',
    'grep x a 2>&1 | head': 'Searched for',
    '': 'Ran',
  })
  for (const [command, kind] of kinds) assert.equal(lookOf('Bash', { command }, '/')?.tally?.done, kind, command)
})

test('each tool has its line in the words of the terminal', () => {
  const lines = [
    read('Bash', { command: 'npm test', description: 'Run the tests' }),
    read('Read', { file_path: '/work/src/a.ts' }),
    read('Read', { file_path: '/etc/hosts' }),
    read('Grep', { pattern: 'a*' }),
    read('Glob', { pattern: '**/*.ts' }),
    read('Edit', { file_path: '/work/a.ts' }),
    read('MultiEdit', { file_path: '/work/a.ts' }),
    read('NotebookEdit', { notebook_path: '/work/a.ipynb' }),
    read('Write', { file_path: '/work/b.ts', content: 'x' }, ''),
    read('Agent', { description: 'count lines' }),
    read('Task', {}),
    read('Agent', {
      description: 'x',
      subagent_type: 'web-fetch',
      prompt: 'Fetch https://example.com and say its title',
    }),
    read('Agent', { description: 'x', subagent_type: 'web-fetch', prompt: 'the page' }),
    read('Skill', { skill: 'dataviz' }),
    read('WebSearch', { query: 'example' }),
    read('WebFetch', { url: 'https://example.com' }),
    read('AskUserQuestion', { questions: [{ question: '用哪个？' }] }),
    read('AskUserQuestion', {}),
    read('ExitPlanMode', { plan: '…' }),
    read('ToolSearch', { query: 'x' }),
    read('mcp__github__search', { q: 'x' }),
    read('mcp__github__list', { n: 3 }),
    read('Other', null),
  ]
  assert.deepEqual(lines, [
    'Bash(npm test) · Ran shell command · $ npm test',
    'Read(src/a.ts) · Read file · src/a.ts',
    'Read(/etc/hosts) · Read file · /etc/hosts',
    'Search("a*") · Searched for pattern · "a*"',
    'Search("**/*.ts") · Searched for pattern · "**/*.ts"',
    'Update(a.ts)',
    'Update(a.ts)',
    'Update(a.ipynb)',
    'Write(/work/b.ts)',
    'Agent(count lines)',
    'Agent',
    'Fetch(https://example.com)',
    'Agent(x)',
    'Skill(dataviz)',
    'Web Search("example")',
    'Fetch(https://example.com)',
    'Question(用哪个？)',
    'Question',
    'Plan',
    null,
    'github - search (MCP)(x)',
    'github - list (MCP)(3)',
    'Other',
  ])
})

test('what came of a call is what the terminal says under its line', () => {
  const patch = { structuredPatch: [{ lines: ['-two', '+2', ' three'] }, { lines: ['+4', '+5'] }] }
  const came = [
    cameOf('Edit', {}, patch),
    cameOf('Edit', {}, { structuredPatch: [{ lines: ['-a'] }, null] }),
    cameOf('Edit', {}, 'done'),
    cameOf('Write', { file_path: '/work/b.txt', content: 'x\ny\n' }, { type: 'create' }),
    cameOf('Write', { file_path: '/b.txt', content: '' }, { type: 'create' }),
    cameOf('Write', { content: 'x' }, { type: 'update', ...patch }),
    cameOf('Agent', {}, { status: 'async_launched' }),
    cameOf('Agent', {}, { status: 'completed', totalToolUseCount: 3, totalDurationMs: 65_000 }),
    cameOf('Agent', {}, { status: 'completed', totalToolUseCount: 1, totalDurationMs: 2000 }),
    cameOf('Agent', {}, { status: 'completed' }),
    cameOf('Agent', { subagent_type: 'web-fetch' }, { content: [{ type: 'text', text: 'Example Domain' }, {}] }),
    cameOf('Agent', { subagent_type: 'web-fetch' }, {}),
    cameOf('Skill', {}, { success: true }),
    cameOf('WebSearch', {}, { searchCount: 1, durationSeconds: 4.2 }),
    cameOf('WebSearch', {}, { searchCount: 2 }),
    cameOf('WebSearch', {}, {}),
    cameOf('WebFetch', {}, { bytes: 14 }),
    cameOf('WebFetch', {}, { bytes: 2048 }),
    cameOf('WebFetch', {}, {}),
    cameOf('Bash', {}, { stdout: 'x' }),
  ]
  assert.deepEqual(came, [
    'Added 3 lines, removed 1 line',
    'Removed 1 line',
    '',
    'Wrote 2 lines to b.txt',
    'Wrote 0 lines to /b.txt',
    'Added 3 lines, removed 1 line',
    'Backgrounded agent',
    'Done (3 tool uses · 1m 5s)',
    'Done (1 tool use · 2s)',
    'Done',
    'Received 14 bytes',
    'Done',
    'Loaded skill',
    'Did 1 search in 4s',
    'Did 2 searches',
    '',
    'Received 14 bytes',
    'Received 2.0KB',
    '',
    '',
  ])
})

test('asking the advisor names its model', () => {
  const named = ['claude-opus-5-6[1m]', 'claude-haiku-4-5-20251001', 'gateway/other', ''].map((model) => {
    const { name, rest } = advisingLook(model)
    return `${name}${rest}`
  })
  assert.deepEqual(named, [
    'Advising using Opus 5.6',
    'Advising using Haiku 4.5',
    'Advising using gateway/other',
    'Advising',
  ])
  assert.notEqual(advisedLook(true), advisedLook(false))
})

test('a call the person refused, or stopped as it ran, says so; any other failure is told by its output', () => {
  const refusal = "The user doesn't want to proceed with this tool use. The tool use was rejected."
  const stopped = `${refusal} Correction to the text above: this call was stopped while running, not refused before it ran.`
  assert.deepEqual([refusal, stopped, 'Exit code 1'].map(refusedLook), ['Rejected', 'Interrupted', ''])
})

test('a long command with a quote left open is told in no time', () => {
  const started = performance.now()
  assert.equal(lookOf('Bash', { command: `cat '${'"a\\\''.repeat(40_000)}` }, '/')?.name, 'Bash')
  assert.ok(performance.now() - started < 200)
})
