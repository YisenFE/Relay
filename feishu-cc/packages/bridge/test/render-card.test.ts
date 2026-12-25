// A turn as its messages (src/plugins/render/posts.ts): the cards of what Claude did (process-card.ts) and of its answer
// (turn-card.ts), and what goes into them: the turn read from its updates (turn.ts), Claude's Markdown as a card takes it
// (text.ts) and the record (record.ts). All pure functions: updates in, cards out, read as a person sees them. The words
// of the tool calls are Claude Code's own (look.ts), as they come from its adapter.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Json, SessionUpdate } from '../src/host/contract.ts'
import { cameOf, lookOf } from '../src/plugins/claude-code/look.ts'
import type { Card } from '../src/plugins/feishu/contract.ts'
import { endOf, extend, type Plan, type Post } from '../src/plugins/render/posts.ts'
import { processCard, type ProcessView } from '../src/plugins/render/process-card.ts'
import { recordText } from '../src/plugins/render/record.ts'
import { bytesOf, cutText, headline, safeMarkdown, shownText, unmarked } from '../src/plugins/render/text.ts'
import { cutOffCard, type Ending, pageOf, type View } from '../src/plugins/render/turn-card.ts'
import { tasksAfter, turnOf, Typing } from '../src/plugins/render/turn.ts'
import { readCard } from './render-turns.ts'

const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** One turn's updates as they are told, one after another. */
class Told {
  readonly updates: SessionUpdate[] = []

  asked(text: string, source = 'terminal'): this {
    return this.add('message_chunk', { role: 'user', text, source, sentAtMs: T })
  }

  said(text: string, stopReason: string | null = null): this {
    return this.add('message_chunk', { role: 'assistant', text, stopReason, at: T + 65_000 })
  }

  noted(text: string): this {
    return this.add('progress_note', { text, at: T + 60_000 })
  }

  called(name: string, input: Json, result?: Json, status = 'completed', output = ''): this {
    const toolUseId = `c-${String(this.updates.length)}`
    this.add('tool_call', { toolUseId, name, input, look: lookOf(name, input, '/work') as unknown as Json })
    if (result === undefined) return this
    const came = status === 'completed' ? cameOf(name, input, result, '/work') : ''
    return this.add('tool_call_update', { toolUseId, status, result, output, came })
  }

  compacted(): this {
    return this.add('notice', { notice: 'compact' })
  }

  private add(kind: string, content: Json): this {
    this.updates.push({ kind, uuid: `u-${String(this.updates.length)}`, promptId: 'p', committed: true, content })
    return this
  }
}

/** How a turn stands: what the tests vary of it. */
interface Stand {
  readonly ending?: Ending | undefined
  readonly typed?: string
  readonly granularity?: ProcessView['granularity']
  readonly late?: string
  readonly due?: boolean
  readonly bare?: boolean
}

/** The turn's messages from nothing, as a person reads them. */
function shown(told: Told, stand: Stand = {}): string[] {
  return cards(told, stand).map((card) => readCard(card))
}

function cards(told: Told, stand: Stand = {}): Card[] {
  const { ending, typed = '', due = false } = stand
  const turn = turnOf(told.updates, typed)
  const posts: Post[] = []
  extend(posts, { turn, ended: ending !== undefined, answered: ending === 'answer', due })
  return drawn(posts, turn, stand)
}

function drawn(posts: readonly Post[], turn: Plan['turn'], stand: Stand = {}): Card[] {
  const { ending, granularity = 'summary', late, bare = false } = stand
  return posts.map((post, index) => {
    const next = posts[index + 1]
    const opens = index === 0
    if (post.kind === 'process') {
      const later = posts.slice(index + 1)
      const rest = later.some(({ kind }) => kind === 'process') ? 'process' : 'answer'
      const followedBy = later.length === 0 ? 'nothing' : rest
      const to = post.to ?? turn.blocks.length
      return processCard({ turn, from: post.block, to, ending, opens, followedBy, late, granularity, bare })
    }
    const view: View = { turn, ending, opens, closes: next === undefined, late, bare }
    return pageOf(view, post, endOf(turn, post, next))
  })
}

test('what Claude does is one card with the lines of the terminal; it folds into one line as the answer comes, on a card of its own', () => {
  const told = new Told()
    .asked('跑一下测试')
    .said('先看 `package.json`，**再跑**。')
    .called('Read', { file_path: '/work/package.json' }, { file: { content: '{\n}' } })
    .called('Bash', { command: 'cd /work\nnpm test' }, 'Error: Exit code 1', 'failed')
    .called('Edit', { file_path: '/work/a.ts' }, { structuredPatch: [{ lines: ['-a', '+b'] }] })
    .called('mcp__x__find', { q: '甲', n: 3 }, '乙')
  const lines = [
    '● 先看 `package.json`，**再跑**。',
    '▸ Read 1 file, ran 1 shell command · 1 failed',
    '  **Read**(package.json)',
    '  ```plain_text',
    '  {',
    '  }',
    '  ```',
    '  **Bash**(cd /work npm test) · failed',
    '  ```plain_text',
    '  $ cd /work',
    '  npm test',
    '  Error: Exit code 1',
    '  ```',
    '▸ ● **Update**(a.ts)',
    '  ```plain_text',
    '  -a',
    '  +b',
    '  ```',
    '⎿ Added 1 line, removed 1 line',
    '▸ ● **x - find (MCP)**(甲)',
    '  ```plain_text',
    '  q: 甲',
    '  n: 3',
    '  乙',
    '  ```',
  ]
  assert.deepEqual(shown(told), [['终端输入：跑一下测试', ...lines, '✻ Working…'].join('\n')])
  assert.deepEqual(shown(told.said('有一个**失败**。', 'end_turn'), { ending: 'answer' }), [
    ['终端输入：跑一下测试', '▸ ✻ Worked for 1m 5s', ...lines.map((line) => `  ${line}`)].join('\n'),
    '有一个**失败**。',
  ])
})

test('calls beside each other are one line, each kind once in the order of the terminal, the same file once', () => {
  const told = new Told()
    .called('Bash', { command: 'echo a' }, {})
    .called('Read', { file_path: '/work/a.ts' }, {})
    .called('ToolSearch', { query: 'x' }, {})
    .called('Read', { file_path: '/work/a.ts' }, {})
    .called('Bash', { command: 'ls' }, {})
    .called('Grep', { pattern: 'x' }, {})
    .called('Grep', { pattern: 'x' }, {})
  const line = 'Searched for 2 patterns, read 1 file, listed 1 directory, ran 1 shell command'
  assert.match(String(shown(told)[0]), new RegExp(`^▸ ${line}\n`))
  told.called('Bash', { command: 'npm test' })
  assert.match(
    String(shown(told)[0]),
    /^▸ Searching for 2 patterns, reading 1 file, listing 1 directory, running 2 shell commands…\n[^]*\*\*Bash\*\*\(npm test\)…\n⎿ \$ npm test\n✻ Working…$/i,
  )
  told.called('Agent', { description: '核对' })
  assert.match(String(shown(told)[0]), /\n▸ ● \*\*Agent\*\*\(核对\)…\n/, 'one with a line of its own ends the count')
})

test('a tool the adapter says nothing of has its name on a line', () => {
  const updates = [
    { kind: 'tool_call', uuid: 'u', promptId: 'p', committed: true, content: { toolUseId: 'c', name: 'Other' } },
  ]
  const turn = turnOf(updates)
  const posts: Post[] = []
  extend(posts, { turn, ended: false, answered: false, due: false })
  assert.equal(readCard(drawn(posts, turn)[0]), '● **Other**…\n✻ Working…')
})

test('a turn of one text is one card from the first word to the last; once a tool follows, that card goes on as the process', () => {
  const told = new Told().asked('x', 'feishu')
  assert.deepEqual(shown(told), [])
  assert.deepEqual(shown(told, { typed: '在' }), ['在\n✻ Working…'], 'no echo of what Feishu said')
  assert.deepEqual(shown(told.said('在。', 'end_turn'), { ending: 'answer' }), ['在。\n✻ Worked for 1m 5s'])
  const posts: Post[] = []
  const step = (stand: Partial<Plan> = {}): string[] => {
    const turn = turnOf(told.updates)
    extend(posts, { turn, ended: false, answered: false, due: false, ...stand })
    for (const [index, post] of posts.entries()) post.messageId ??= `om_${String(index)}`
    const ending = stand.ended === true ? 'answer' : undefined
    return drawn(posts, turn, { ending }).map((card, index) => `${String(posts[index]?.messageId)} ${readCard(card)}`)
  }
  assert.deepEqual(step(), ['om_0 在。\n✻ Working…'])
  told.called('Bash', { command: 'pwd' }, {})
  assert.deepEqual(step(), [
    'om_0 ● 在。\n▸ Ran 1 shell command\n  **Bash**(pwd)\n  ```plain_text\n  {}\n  ```\n✻ Working…',
  ])
  told.said('好了。', 'end_turn')
  const [process, answer] = step({ ended: true, answered: true })
  assert.match(String(process), /^om_0 ▸ ✻ Worked for 1m 5s\n {2}● 在。\n/)
  assert.equal(answer, 'om_1 好了。')
})

test('a turn that writes nothing for long says that it runs, on the card its first words then go on', () => {
  const told = new Told().asked('x', 'feishu')
  const posts: Post[] = []
  extend(posts, { turn: turnOf(told.updates), ended: false, answered: false, due: true })
  assert.deepEqual(
    drawn(posts, turnOf(told.updates)).map((card) => readCard(card)),
    ['✻ Working…'],
  )
  const [first] = posts
  assert.ok(first)
  first.messageId = 'om_0'
  told.said('想好了。')
  extend(posts, { turn: turnOf(told.updates), ended: false, answered: false, due: true })
  assert.deepEqual(posts, [{ kind: 'text', messageId: 'om_0', block: 0, offset: 0, kept: false }])
})

test('how a turn ended shows on its last line: interrupted, failed, refused, cut off', () => {
  const told = new Told().called('Bash', { command: 'sleep 60' })
  const last = (ending: Ending): string => String(shown(told, { ending })[0]?.split('\n').at(-1))
  assert.deepEqual((['aborted', 'error', 'refusal', 'left', 'ended'] as const).map(last), [
    '⎿ Interrupted',
    '⎿ 出错停下了，详情看终端',
    '⎿ Claude 拒绝了这次请求',
    '⎿ 会话已退出，这个回合没有跑完',
    '✻ Worked for 1s',
  ])
  assert.deepEqual(shown(new Told().asked('x', 'feishu'), { ending: 'aborted' }), ['⎿ Interrupted'])
  assert.match(String(shown(told, { ending: 'aborted' })[0]), /^▸ Ran 1 shell command\n {2}\*\*Bash\*\*\(sleep 60\)\n⎿/)
  const half = shown(told.said('做到一半'), { ending: 'aborted' })
  assert.equal(half.length, 1)
  assert.match(String(half[0]), /\n● 做到一半\n⎿ Interrupted$/)
})

test('a card cut off as its takeover ends keeps what it showed, and says so in place of that it runs', () => {
  const told = new Told().called('Agent', { description: '查' })
  const [running] = cards(told)
  assert.ok(running)
  const cut = cutOffCard(running)
  assert.equal(readCard(cut), String(shown(told)[0]).replace('✻ Working…', '⎿ 已停止接管，后面的内容不再同步'))
})

test('the plan is one list at the end, however often it changes, from TaskCreate and TaskUpdate, or TodoWrite', () => {
  const told = new Told()
    .called('Bash', { command: 'ls' })
    .called('TaskCreate', { subject: '读代码' }, { task: { id: '7' } })
    .called('TaskCreate', { subject: '改代码' }, 'Task #8 created')
    .called('TaskCreate', { subject: '多余的' }, { task: { id: '9' } })
    .called('TaskList', {}, {})
    .called('TaskUpdate', { taskId: '7', status: 'completed' }, {})
    .called('TaskUpdate', { taskId: '8', status: 'in_progress' }, {})
    .called('TaskUpdate', { taskId: '9', status: 'deleted' }, {})
    .called('Bash', { command: 'ls src' })
  assert.match(String(shown(told)[0]), /^▸ Listing 2 directories…\n[^]*\n✔ 读代码\n\*\*◼ 改代码\*\*\n✻ Working…$/)
  const todos = new Told().called('TodoWrite', { todos: [{ content: '甲', status: 'pending' }] }, {})
  assert.deepEqual(shown(todos), ['◻ 甲\n✻ Working…'])
  const many = Array.from({ length: 33 }, (_, n) => ({ content: String(n), status: 'pending' }))
  assert.match(String(shown(new Told().called('TodoWrite', { todos: many }, {}))[0]), /\n◻ 29\n… \+3\n/)
  const later = new Told().called('TaskUpdate', { taskId: '1', status: 'completed' }, {})
  assert.equal(
    turnOf(later.updates, '', new Map([['1', { id: '1', subject: '早先建的', status: 'pending' }]])).tasks[0]?.subject,
    '早先建的',
  )
  assert.equal(turnOf(later.updates).tasks[0]?.subject, '任务 1')
})

test('a plan goes on in the next turn, counted whole, until all of it is done', () => {
  const four = new Told()
  for (const id of ['1', '2', '3', '4']) four.called('TaskCreate', { subject: `第 ${id} 项` }, { task: { id } })
  const before = tasksAfter(turnOf(four.updates), new Map())
  const next = turnOf(new Told().called('TaskUpdate', { taskId: '2', status: 'completed' }, {}).updates, '', before)
  const statuses = next.tasks.map(({ status }) => status)
  assert.deepEqual(statuses, ['pending', 'completed', 'pending', 'pending'])
  const done = new Map([...before].map(([id, task]) => [id, { ...task, status: 'completed' as const }]))
  const fresh = turnOf(new Told().called('TaskCreate', { subject: '新的' }, { task: { id: '5' } }).updates, '', done)
  const subjects = fresh.tasks.map(({ subject }) => subject)
  assert.deepEqual(subjects, ['新的'])
  assert.equal(tasksAfter(turnOf([]), done), done, 'a turn without a plan leaves it')
})

/** The elements of a card, those folded in it among them. */
function elementsOf(card: Card): number {
  return JSON.stringify(card).match(/"tag":/g)?.length ?? 0
}

test('no card of the process is over what Feishu takes, however much was done and whatever has to be escaped in it', () => {
  const long = '😀"\\\n_*'.repeat(1200)
  const kinds: ((told: Told) => void)[] = [
    (told) => told.called('Bash', { command: long }, { stdout: long, stderr: '' }),
    (told) => told.called('Write', { file_path: `/work/${'深_'.repeat(500)}`, content: long }, { type: 'create' }),
    (told) => told.called('Agent', { description: long }, long, 'failed', long),
    (told) => told.said(long),
    (told) => told.said('<b>x</b> |'.repeat(60)),
    (told) => told.called('TodoWrite', { todos: Array.from({ length: 80 }, () => ({ content: long })) }, {}),
  ]
  for (const granularity of ['summary', 'verbose'] as const)
    for (const [index, kind] of [...kinds, undefined].entries()) {
      const told = new Told()
      for (let n = 0; n < 90; n += 1) (kind ?? kinds[n % kinds.length])?.(told)
      for (const ending of [undefined, 'answer', 'aborted'] as const)
        for (const card of cards(told, { granularity, ending })) {
          assert.ok(bytesOf(card) <= 28_000, `${String(index)}: ${String(bytesOf(card))} bytes`)
          assert.ok(elementsOf(card) <= 190, `${String(index)}: ${String(elementsOf(card))} elements`)
          assert.doesNotMatch(JSON.stringify(card), /\\ud83d(?!\\ude00)/i, 'no half character')
        }
    }
})

test('a process too long for a card goes on in the next, the one before folded, each call once', () => {
  const told = new Told()
  for (let n = 0; n < 200; n += 1) told.called('Agent', { description: `第 ${String(n)} 个` }, {})
  const shownCards = shown(told)
  assert.ok(shownCards.length > 1)
  for (const card of shownCards.slice(0, -1)) assert.match(card, /^▸ ✻ Earlier steps\n/)
  assert.deepEqual(
    shownCards.join('\n').match(/第 \d+ 个\)/g),
    Array.from({ length: 200 }, (_, n) => `第 ${String(n)} 个)`),
  )
})

test('a plan of which every task was deleted says so, and the next begins anew', () => {
  const told = new Told()
    .called('TaskCreate', { subject: '甲' }, { task: { id: '1' } })
    .called('TaskUpdate', { taskId: '1', status: 'deleted' }, {})
  assert.deepEqual(shown(told), ['（计划已清空）\n✻ Working…'])
  const before = new Map([['1', { id: '1', subject: '甲', status: 'pending' }]] as const)
  assert.equal(tasksAfter(turnOf(told.updates, '', before), before).size, 0)
})

test('the first message says where the turn came from, unless that was Feishu, and that it is shown late', () => {
  const first = (told: Told, stand: Stand = {}): string =>
    String(shown(told.said('好'), { ending: 'answer', ...stand })[0])
  assert.match(first(new Told().asked('*你好* <at id=all>')), /^终端输入：&#42;你好&#42; &#60;at/)
  for (const source of ['task-notification', 'task_notification'])
    assert.match(first(new Told().asked('<task-notification>', source)), /^后台任务有了结果/)
  assert.match(first(new Told().asked('x', 'constructor')), /^自动开始：x/)
  assert.match(first(new Told().asked('x', 'scheduled')), /^定时任务：x/)
  assert.match(first(new Told().asked('x', 'sdk'), { late: '08:00 的内容' }), /^补发：08:00 的内容\n程序输入：x\n好/)
  assert.match(
    first(new Told().asked('x').compacted(), { late: '08:00 的内容' }),
    /补发：08:00 的内容\n终端输入：x\n▸ ✻ Worked for 1m 5s\n {2}✻ Conversation compacted$/,
  )
})

test('verbose shows more of what went in and came out', () => {
  const stdout = Array.from({ length: 600 }, (_, n) => String(n)).join('\n')
  const told = new Told().called('Bash', { command: 'ls' }, { stdout, stderr: '' })
  assert.match(String(shown(told)[0]), /\n {2}9\n[^]*…\n/)
  assert.doesNotMatch(String(shown(told)[0]), /\n {2}400\n/)
  assert.match(String(shown(told, { granularity: 'verbose' })[0]), /\n {2}400\n/)
})

test('as Claude types, only the content of one element changes, so that the card shows it typed', () => {
  const told = new Told().asked('x')
  const typing = (id: string): void => {
    const [a, b] = ['先', '先看'].map((typed) => JSON.stringify(cards(told, { typed })[0]))
    assert.equal(a?.replace('先"', '先看"'), b)
    assert.match(String(b), new RegExp(`看","element_id":"${id}"`))
  }
  typing('text')
  told.called('Bash', { command: 'ls' }, {})
  typing('t1')
})

test('a long answer goes on card by card, a code block cut in two closed and opened again, at most three tables a card', () => {
  const pages = (text: string): string[] => {
    const made = cards(new Told().said(text), { ending: 'answer' })
    for (const card of made) assert.ok(bytesOf(card) <= 27_000, 'a card stays under its limit')
    return made.map((card) => readCard(card))
  }
  const code = Array.from({ length: 900 }, (_, n) => `const line${String(n)} = "一行代码"`)
  const parts = pages(`开头\n\n\`\`\`ts\n${code.join('\n')}\n\`\`\`\n结尾`)
  assert.ok(parts.length > 1)
  for (const card of parts) assert.equal((card.match(/^```/gm) ?? []).length % 2, 0, 'fences pair up')
  assert.match(String(parts[0]), /未完，接下一条$/)
  assert.match(String(parts[1]), /^接上一条\n```ts\nconst line/)
  assert.deepEqual(
    parts.join('\n').match(/line\d+/g),
    code.map((_, n) => `line${String(n)}`),
  )
  const table = '| a | b |\n|---|---|\n| 1 | 2 |\n\n'
  assert.deepEqual(
    pages(table.repeat(5)).map((card) => (card.match(/\|---\|---\|/g) ?? []).length),
    [3, 2],
  )
  const packed = pages('一句\n| a | b |\n|---|---|\n| 1 | 2 |\n'.repeat(4))
  assert.match(String(packed[1]), /^接上一条\n\| a \| b \|\n\|---\|---\|/, 'a table goes over with its head')
  assert.equal(pages('长'.repeat(20_000)).join('').match(/长/g)?.length, 20_000, 'one line longer than a card')
})

test('messages planned as the turn runs are those planned at its end, and none is taken back', () => {
  const told = new Told().asked('x')
  const posts: Post[] = []
  const step = (ended = false): void => {
    extend(posts, { turn: turnOf(told.updates), ended, answered: ended, due: false })
  }
  const kinds = (): unknown[] => posts.map(({ kind, block }) => [kind, block])
  step()
  told.said('先看').called('Bash', { command: 'ls' }, '1')
  step()
  told.said('长'.repeat(400))
  step()
  told.called('Bash', { command: 'pwd' }, '2').said('好了', 'end_turn')
  step()
  assert.deepEqual(kinds(), [['process', 0]])
  step(true)
  assert.deepEqual(kinds(), [
    ['process', 0],
    ['text', 4],
  ])
  // Taken for ended too soon: what comes goes on after it.
  for (const post of posts) if (post.kind === 'text') post.kept = true
  told.called('Bash', { command: 'id' }, '3')
  step()
  assert.deepEqual(kinds().at(-1), ['process', 5])
  assert.equal(posts.length, 3)
})

test("Claude's Markdown is made what a card takes: no tags, no pictures by address, no links but http ones; code as it is", () => {
  assert.equal(safeMarkdown('<at id=all></at> a < b'), '&#60;at id=all>&#60;/at> a < b')
  assert.equal(safeMarkdown('`<b>` ``a ` <c>`` <d>'), '`<b>` ``a ` <c>`` &#60;d>')
  assert.equal(
    safeMarkdown('![图](https://x.y/a.png) ![](https://x.y/b.png) [文档](https://x.y) [a.ts](src/a.ts:3)'),
    '[图](https://x.y/a.png) [图片](https://x.y/b.png) [文档](https://x.y) a.ts',
  )
  assert.equal(safeMarkdown('```html\n<b>\n```\n<b>'), '```html\n<b>\n```\n&#60;b>')
})

test('a text is cut at a blank line when one is near, else after a line', () => {
  const text = `${'a'.repeat(50)}\n${'b'.repeat(50)}\n\n${'c'.repeat(50)}\n`
  assert.equal(cutText(text, 0, { bytes: 1000, tables: 3 }), text.length)
  assert.equal(text.slice(0, cutText(text, 0, { bytes: 120, tables: 3 })), `${'a'.repeat(50)}\n${'b'.repeat(50)}\n\n`)
  assert.equal(cutText(text, 0, { bytes: 60, tables: 3 }), 51)
  assert.equal(cutText(text, 0, { bytes: 10, tables: 3 }), 0, 'no room worth a cut')
  assert.equal(shownText('```\na\nb\n```', 0, 6), '```\na\n```')
})

test('a headline is the first line that says something, without its Markdown, a heading only for want of any other', () => {
  assert.equal(headline('## 结论\n\n- **改好了**：见 [文档](https://x.y)'), '改好了：见 文档')
  assert.equal(headline('```\ncode\n```\n1. 第一'), '第一')
  assert.equal(headline('# 标题\n---\n'), '标题')
  assert.equal(headline(''), '')
})

test('what is typed gives way to the transcript, whichever of the two is ahead', () => {
  const typing = new Typing()
  typing.typed('甲乙')
  typing.committed('甲乙丙')
  typing.typed('丙')
  assert.equal(typing.text, '', 'the end of a text the transcript has already')
  typing.typed('丁')
  typing.committed('别的')
  assert.equal(typing.text, '')
  typing.typed('戊己')
  typing.committed('戊')
  assert.equal(typing.text, '己')
})

test('the record holds every turn whole', () => {
  const told = new Told()
    .asked('看看')
    .called('Bash', { command: 'ls' }, { stdout: 'a\n```\nb', stderr: '' })
    .said('好')
  const planned = new Told()
    .called('Grep', { pattern: 'x', '-n': true }, {})
    .called('ToolSearch', {}, {})
    .called('TodoWrite', {
      todos: [
        { content: '甲', status: 'completed' },
        { content: '乙', status: 'pending' },
      ],
    })
  const plan = recordText('记录', planned.updates)
  assert.match(plan, /pattern: x\n-n: true/)
  assert.match(plan, /（没有输出）|\{\}/)
  assert.match(plan, /### ToolSearch\n/, 'one the terminal does not show, too')
  assert.match(plan, /### 计划\n\n- \[x\] 甲\n- \[ \] 乙\n$/)
  const text = recordText('记录', told.updates)
  assert.match(
    text,
    /^# 记录\n\n## 终端输入 · [\d:]+\n\n看看\n\n## Claude\n\n### Bash\(ls\)\n\n\*\*输入\*\*\n```\nls\n```\n\*\*输出\*\*\n````\n/,
  )
  assert.match(text, /\n\n好\n$/)
  assert.match(recordText('记录', new Told().asked('x').compacted().updates), /（已压缩前面的对话）/)
})

test('without Markdown the text is as written', () => {
  assert.match(
    String(shown(new Told().said('**最后**'), { ending: 'answer', bare: true })[0]),
    /&#42;&#42;最后&#42;&#42;/,
  )
})

test('where Markdown is not shown its marks go, and what only looks like them stays', () => {
  assert.equal(
    unmarked('## 看 `**/*.ts`，**先**改 a*b*c\n- ~~旧~~ [文档](https://x.y)'),
    '看 **/*.ts，先改 a*b*c\n- 旧 文档',
  )
})

test('a long text between two calls, a plan to be read before a question, has a card of its own, whole; the process goes on after it', () => {
  const plan = Array.from({ length: 120 }, (_, n) => `第 ${String(n)} 步：把这一段写清楚一点`).join('\n')
  const told = new Told().asked('x', 'feishu').called('Bash', { command: 'ls' }, 'a').said(plan)
  const [before, whole] = shown(told)
  assert.match(String(before), /^▸ ✻ Worked for/)
  assert.equal(whole, `${plan}\n✻ Working…`)
  told.called('AskUserQuestion', { questions: [{ question: '可以吗？' }] })
  const asked = shown(told)
  assert.equal(asked.length, 3)
  assert.match(String(asked[0]), /^▸ ✻ Earlier steps/)
  assert.equal(asked[1], plan)
  assert.match(String(asked[2]), /Question\*\*\(可以吗？\)/)
})

test('an answer typed after a call moves to its own card once it is long, and stays there; none of it is ever missing', () => {
  const told = new Told().called('Bash', { command: 'ls' }, 'a')
  const posts: Post[] = []
  const lines = Array.from({ length: 400 }, (_, n) => `第${String(n)}段，写到这里`)
  const at = (count: number, ended = false): string[] => {
    const text = lines.slice(0, count).join('\n')
    const turn = ended ? turnOf(told.said(text, 'end_turn').updates) : turnOf(told.updates, text)
    extend(posts, { turn, ended, answered: ended, due: false })
    return drawn(posts, turn, { ending: ended ? 'answer' : undefined }).map((card) => readCard(card))
  }
  for (const count of [1, 20, 60, 200, 400]) {
    const told = at(count).join('\n')
    assert.equal(told.match(/第\d+段/g)?.length, count, `${String(count)} lines are all there, once`)
  }
  const kinds = posts.map(({ kind, block }) => [kind, block])
  assert.equal(
    at(400, true)
      .join('\n')
      .match(/第\d+段/g)?.length,
    400,
  )
  assert.deepEqual(
    posts.map(({ kind, block }) => [kind, block]),
    kinds,
  )
})

test('a card of the process has at most three tables, those over go to the next; a text of more has a card of its own', () => {
  const table = '| a | b |\n|---|---|\n| 1 | 2 |'
  const count = (told: Told): number[] =>
    shown(told, { ending: 'aborted' }).map((card) => (card.match(/\|---\|---\|/g) ?? []).length)
  const told = new Told()
  for (let n = 0; n < 5; n += 1) told.said(table).called('Bash', { command: 'ls' }, 'a')
  assert.deepEqual(count(told), [3, 2])
  const four = Array.from({ length: 4 }, () => table).join('\n\n')
  assert.deepEqual(
    count(new Told().called('Bash', { command: 'ls' }, 'a').said(four).called('Bash', {}, 'a')),
    [0, 3, 1, 0],
  )
})

test('the dot of a text that begins with a heading, a list, a table or code stands on a line of its own', () => {
  const first = (text: string, bare = false): string =>
    String(shown(new Told().called('Bash', { command: 'ls' }).said(text), { bare })[0]).split('\n● ')[1] ??
    String(shown(new Told().called('Bash', { command: 'ls' }).said(text), { bare })[0]).slice(-60)
  for (const text of [
    '## 计划',
    '- 一',
    '1. 一',
    '> 一',
    '| a | b |\n|---|---|',
    'a | b\n--- | ---',
    '```ts\n<b>\n```',
    '---',
  ])
    assert.ok(first(text).includes(`\n●\n${text}\n✻ Working…`), first(text))
  assert.match(first('**先**看'), /^\*\*先/)
  assert.match(first('| a |', true), /^&#124; a &#124;/, 'without its Markdown it is words')
})

test('what went in and came out gives way before the card does: the latest calls open on it, each has its line', () => {
  for (const granularity of ['summary', 'verbose'] as const)
    for (const edits of [28, 31, 45, 60]) {
      const told = new Told()
      for (let n = 0; n < edits; n += 1)
        told.called(
          'Edit',
          { file_path: `/work/${String(n)}.ts` },
          { structuredPatch: [{ lines: [`+line ${String(n)}`, `+${'x'.repeat(600)}`] }] },
        )
      const all = shown(told, { granularity })
      const [only = ''] = all
      assert.equal(all.length, 1, String(edits))
      assert.equal(only.match(/Update\**\(\d+\.ts\)/g)?.length, edits)
      const opened = [...only.matchAll(/\+line (\d+)/g)].map(([, n]) => Number(n))
      assert.ok(opened.length >= 5 && opened.length < edits, `${String(opened.length)} of ${String(edits)} open`)
      assert.deepEqual(
        opened,
        Array.from({ length: opened.length }, (_, n) => edits - opened.length + n),
      )
    }
})

/** `edits` calls that run at once, on the cards they are on then, once all of them failed with `said`. */
function failedAtOnce(edits: number, said: string): number[] {
  const told = new Told()
  for (let n = 0; n < edits; n += 1) told.called('Edit', { file_path: `/work/${String(n)}.ts` })
  const posts: Post[] = []
  extend(posts, { turn: turnOf(told.updates), ended: false, answered: false, due: false })
  const came = told.updates.map(({ content }, n) => {
    const { toolUseId } = content as { toolUseId: string }
    const failed = { toolUseId, status: 'failed', result: null, output: said, came: '' }
    return { kind: 'tool_call_update', uuid: `came-${String(n)}`, promptId: 'p', committed: true, content: failed }
  })
  return drawn(posts, turnOf([...told.updates, ...came])).map(bytesOf)
}

test('a card full of calls that run has room for what comes of them, whatever it is', () => {
  for (const said of ['*'.repeat(400), '😀'.repeat(400), '"\\'.repeat(400), '失败'.repeat(400)])
    for (const edits of [20, 26, 28, 30, 90])
      for (const bytes of failedAtOnce(edits, said))
        assert.ok(bytes <= 25_000, `${said.slice(0, 2)} ${String(edits)}: ${String(bytes)}`)
})

test('calls counted on one line stay on one card while they run, as they do once they came', () => {
  const told = new Told()
  for (let n = 0; n < 50; n += 1) told.called('Read', { file_path: `/work/${String(n)}.ts` })
  assert.equal(shown(told).length, 1)
})

test('a card of notes has room for their tables and their length; of one that is too much it has the beginning', () => {
  const table = '| a | b |\n| - | - |\n| 1 | 2 |'
  const noted = new Told()
  for (let n = 0; n < 6; n += 1) noted.noted(table)
  assert.equal(cards(noted).length, 2, 'three tables a card')
  const [many = ''] = shown(new Told().noted(Array.from({ length: 5 }, () => table).join('\n\n')))
  assert.equal(many.match(/\| - \| - \|/g)?.length, 3)
  assert.match(many, /…/)
  for (const card of cards(new Told().noted('长'.repeat(12_000)))) assert.ok(bytesOf(card) <= 5000)
})

test('a turn of the length people see every day is on one card: thirty commands with long output, in fifteen runs', () => {
  const told = new Told()
  for (let n = 0; n < 15; n += 1)
    told
      .said(`第 ${String(n)} 步，先看一眼再改。`)
      .called('Bash', { command: `node a.js ${'x'.repeat(900)}` }, { stdout: 'y'.repeat(3000), stderr: '' })
      .called('Bash', { command: 'node b.js' }, { stdout: 'y'.repeat(3000), stderr: '' })
  assert.equal(shown(told).length, 1)
  assert.equal(shown(told.said('好了。', 'end_turn'), { ending: 'answer' }).length, 2, 'and its answer')
})

test('a note on the way has a line of its own between the calls, which are counted on each side of it; it is no answer', () => {
  const told = new Told()
  for (let n = 0; n < 3; n += 1) told.called('Bash', { command: 'make' }, 'ok')
  told.noted('请求头里带有会话信息，接下来实测。').called('Bash', { command: 'make' }, 'ok')
  const [card = ''] = shown(told)
  assert.match(card, /Ran 3 shell commands[\s\S]*● 请求头里带有会话信息，接下来实测。[\s\S]*Ran 1 shell command/)
  const last = new Told().called('Bash', { command: 'make' }, 'ok').noted('接下来再看一眼。')
  assert.equal(shown(last, { ending: 'answer' }).length, 1, 'no card of an answer')
  assert.match(recordText('记录', last.updates), /接下来再看一眼。/)
})

test('texts alone are not spread over cards for the calls that are not shown between them', () => {
  const told = new Told()
  for (let n = 0; n < 60; n += 1) told.said(n % 20 === 0 ? '短话' : '').called('Bash', { command: 'ls' }, 'a')
  const turn = turnOf(told.updates)
  const texts = {
    ...turn,
    blocks: turn.blocks.map((b) => (b.kind === 'text' ? b : { kind: 'text' as const, text: '' })),
  }
  const posts: Post[] = []
  extend(posts, { turn: texts, ended: false, answered: false, due: false })
  assert.equal(posts.length, 1)
})

test('many calls that run at once: each has its line and the latest open, though the cards were full before any of it came', () => {
  const told = new Told()
  const files = Array.from({ length: 60 }, (_, n) => `/work/${'long/'.repeat(40)}${String(n)}.ts`)
  const both = files.map((file, n) =>
    new Told()
      .called(
        'Edit',
        { file_path: file },
        { structuredPatch: [{ lines: [`+line ${String(n)}`, `+${'x'.repeat(600)}`] }] },
      )
      .updates.map((update) => ({
        ...update,
        uuid: `${update.uuid}-${String(n)}`,
        content: { ...(update.content as Record<string, Json>), toolUseId: `e-${String(n)}` },
      })),
  )
  const posts: Post[] = []
  const plan = { ended: false, answered: false, due: false }
  told.updates.push(...both.flatMap(([call]) => (call === undefined ? [] : [call])))
  extend(posts, { ...plan, turn: turnOf(told.updates) })
  told.updates.push(...both.flatMap(([, result]) => (result === undefined ? [] : [result])))
  const turn = turnOf(told.updates)
  extend(posts, { ...plan, turn })
  const all = drawn(posts, turn)
    .map((card) => readCard(card))
    .join('\n')
  assert.equal(all.match(/Update\**\(/g)?.length, 60)
  assert.match(all, /\+line 59/)
})

test('the dot of a call has the colour of the terminal: green once done, red when it failed; blue while it runs; that of a text is light grey', () => {
  const told = new Told()
    .called('Edit', { file_path: '/work/a.ts' }, {})
    .called('Edit', { file_path: '/work/b.ts' }, 'no such file', 'failed')
    .called('Edit', { file_path: '/work/c.ts' })
    .said('好')
  const written = JSON.stringify(cards(told)[0])
  assert.deepEqual(written.match(/<font color='([\w-]+)'>●<\/font> \*\*Update\*\*\([abc]/g), [
    "<font color='cus-done'>●</font> **Update**(a",
    "<font color='red'>●</font> **Update**(b",
    "<font color='blue'>●</font> **Update**(c",
  ])
  assert.match(written, /"<font color='grey-400'>●<\/font> 好"/)
})

test('what was done is a size smaller than the answer, how the turn stands smaller still; each card names its green', () => {
  /** The words and the size of every text on a card, the lines others are folded under among them. */
  const sizesOf = (made: Card | undefined): string[] =>
    [...JSON.stringify(made).matchAll(/"tag":"markdown","content":"((?:[^"\\]|\\.)*)"([^}]*)/g)].map(
      ([, words = '', rest = '']) =>
        `${words.replace(/<[^>]*>/g, '').slice(0, 8)} ${/"text_size":"([\w-]+)"/.exec(rest)?.[1] ?? 'normal'}`,
    )
  const told = new Told()
    .said('先看看')
    .called('Read', { file_path: '/work/a.ts' }, {})
    .called('Edit', { file_path: '/work/b.ts' }, {})
  const running = cards(told)
  const small = sizesOf(running[0])
  assert.equal(small.at(-1), '✻ Workin x-small')
  assert.ok(small.length > 3 && small.slice(0, -1).every((line) => line.endsWith(' notation')), small.join())
  const [done, answer] = cards(told.said('好了。', 'end_turn'), { ending: 'answer' })
  assert.equal(sizesOf(done)[0], '✻ Worked x-small')
  assert.deepEqual(sizesOf(answer), ['好了。 normal'])
  const green = { light_mode: 'rgba(79,186,101,1)', dark_mode: 'rgba(79,186,101,1)' }
  for (const made of [...running, done, answer, ...running.map(cutOffCard)])
    assert.deepEqual((made?.['config'] as Record<string, Json> | undefined)?.['style'], {
      color: { 'cus-done': green },
    })
})

test('a call that failed with nothing said of it has the red dot alone, as in the terminal', () => {
  const told = new Told().called('Bash', { command: 'ls' }, null, 'failed')
  const updates = told.updates.map((update) => {
    const content = update.content as Record<string, Json>
    const look = { name: 'Advising', rest: ' using Fable 5.2', tally: null }
    return {
      ...update,
      content: update.kind === 'tool_call' ? { ...content, input: null, look } : { ...content, came: null },
    }
  })
  told.updates.splice(0, told.updates.length, ...updates)
  const [made] = cards(told)
  assert.match(JSON.stringify(made), /<font color='red'>●<\/font> \*\*Advising\*\* using Fable 5\.2/)
  assert.doesNotMatch(readCard(made), /⎿|…\n/)
})

test('what follows a name in words stands apart from it', () => {
  const told = new Told().called('Bash', { command: 'ls' })
  const look = { name: 'Advising', rest: ' using Opus 5.6', tally: null }
  const updates = told.updates.map((update) => ({
    ...update,
    content: { ...(update.content as Record<string, Json>), look },
  }))
  told.updates.splice(0, told.updates.length, ...updates)
  assert.match(String(shown(told)[0]), /^● \*\*Advising\*\* using Opus 5\.6…/)
})
