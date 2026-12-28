// The `render` plugin (spec §10) at the host seam: the bridge started with the plugin itself, the `claude-code` plugin
// on its fake machine and transcripts (test/claude-code-world.ts) and the fake `feishu` service, on the real core. The
// tests do what the terminal does (transcript lines, the mod's events) and what the person does (a click), and read
// what the topic shows.

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { eventsPath, type Registration, type SessionEvent } from '@feishu-cc/mod/protocol'
import type { Json } from '../src/host/contract.ts'
import type { Card } from '../src/plugins/feishu/contract.ts'
import { RETRY_MS, THINK_MS } from '../src/plugins/render/session-cards.ts'
import { textOf } from '../src/plugins/render/turn.ts'
import { CONFIG_DIR, registrationOf, ROOT, SENDER, type World, world } from './claude-code-world.ts'
import { FAKE_FEISHU_ROOT, fakeService } from './fake-feishu-service.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { machine } from './fixtures/machine.ts'
import { transcripts } from './fixtures/transcript-files.ts'
import { topicOf, wired } from './fixtures/wired.ts'
import { logLines, scratch, sleep, standIn } from './helpers.ts'
import { Lines, readCard } from './render-turns.ts'

const T = Date.UTC(2026, 11, 9, 8, 0, 0)
const FILE = `${CONFIG_DIR}/projects/p/s-1.jsonl`
const RENDER = fileURLToPath(new URL('../src/plugins/render/', import.meta.url))
const TAKEOVER = fileURLToPath(new URL('../src/plugins/takeover/', import.meta.url))
const MAKER = fileURLToPath(new URL('fixtures/wiring-plugins/maker/', import.meta.url))
const NEXT_IN_LINE = fileURLToPath(new URL('fixtures/next-in-line-plugins/next-in-line/', import.meta.url))

/** A session taken over, with its topic unless `bound` is false, and the hands of the test on it. */
interface Desk {
  readonly w: World
  readonly lines: Lines
  /** The transcript gets `lines`. */
  readonly write: (...lines: string[]) => void
  /** The mod reports `events`, numbered. */
  readonly mod: (...events: Unnumbered[]) => Promise<void>
  readonly register: (rest?: Partial<Registration>) => Promise<void>
  /** Lets time pass until `check` holds. */
  readonly until: (check: () => boolean) => Promise<void>
}

type Unnumbered = SessionEvent extends infer E ? (E extends unknown ? Omit<E, 'seq'> : never) : never

async function desk(
  t: TestContext,
  { bound = true, before = [] as string[], settings = {}, queue = false } = {},
): Promise<Desk> {
  fakeService.reset()
  wired.making = topicOf
  const root = join(scratch(t, ''), 'p')
  mkdirSync(root)
  standIn(root, RENDER)
  standIn(root, MAKER)
  if (queue) standIn(root, NEXT_IN_LINE)
  const w = world(t, settings, [ROOT, FAKE_FEISHU_ROOT, root])
  let seq = 0
  const register = async (rest: Partial<Registration> = {}): Promise<void> => {
    await w.register(registrationOf('i-1', 101, T, { seq, ...rest }))
    await w.idle()
  }
  await w.start()
  transcripts.files.set(FILE, before)
  await register()
  w.via().takeover.set('s-1', true, 'test')
  if (bound) await w.via().bindings.ensure('s-1')
  await w.idle()
  return {
    w,
    lines: new Lines(T + before.length * 1000),
    write: (...lines) => {
      transcripts.append(FILE, ...lines)
    },
    mod: async (...events) => {
      const sent = events.map((event) => ({ ...event, seq: (seq += 1) }))
      await w.call(eventsPath('s-1'), { instanceId: 'i-1', events: sent })
      await w.idle()
    },
    register,
    until: async (check) => {
      for (let tries = 0; tries < 200; tries += 1) {
        if (check()) return
        await w.walk(400)
        await sleep(2)
      }
      assert.fail(`never came about; the topic shows:\n${topic().join('\n=====\n')}`)
    },
  }
}

/** The card the message of `messageId` shows now. */
function shownBy(messageId: string, card: Card): unknown {
  const update = fakeService.side.updates.findLast((u) => u.messageId === messageId)
  if (update !== undefined) return update.card
  const entity = textOf(card['data'], 'card_id') || undefined
  return entity === undefined ? card : fakeService.side.entity(entity).card
}

/** Every message of the topic, as a person reads it now, in order. */
function topic(): string[] {
  return fakeService.side.posted.map(({ messageId, content }) => {
    if ('text' in content) return content.text
    // The button beside it has a test of its own.
    const read = (card: unknown): string => readCard(card).replace('✻ Working…\n[中断]', '✻ Working…')
    return 'file' in content ? `文件 ${content.file}` : read(shownBy(messageId, content.card))
  })
}

/** The message that says `text` now. */
function messageOf(text: string): string {
  const at = topic().findIndex((shown) => shown.includes(text))
  const found = fakeService.side.posted[at]
  assert.ok(found, `a message says ${text}`)
  return found.messageId
}

function click(messageId: string, action: string, args: Record<string, Json>) {
  return fakeService.click({ operator: SENDER, messageId, value: { action, ...args } })
}

const STARTED: Unnumbered[] = [
  { kind: 'activity', activity: { status: 'busy' } },
  { kind: 'turn.start', turnId: 't-1', promptId: 'p-1' },
]
const ENDED: Unnumbered[] = [
  { kind: 'turn.complete', turnId: 't-1', reason: 'answer' },
  { kind: 'activity', activity: { status: 'idle' } },
]
const P1 = { sessionId: 's-1', promptId: 'p-1' }

test('a turn from the terminal: one card shows what Claude does as its terminal does, and folds into a line once the answer comes, on a card of its own', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '跑一下测试'))
  await mod(...STARTED, { kind: 'text', turnId: 't-1', text: '先跑' })
  await until(() => topic()[0] === '终端输入：跑一下测试\n先跑\n✻ Working…')
  write(lines.said('先跑测试。'), lines.called('c-1', 'Bash', { command: 'npm test' }))
  await until(() => topic()[0]?.includes('npm test') === true)
  const ran =
    '终端输入：跑一下测试\n● 先跑测试。\n▸ Running 1 shell command…\n  **Bash**(npm test)…\n⎿ $ npm test\n✻ Working…'
  assert.deepEqual(topic(), [ran])
  write(lines.returned('p-1', 'c-1', 'Error: Exit code 3', true))
  await mod({ kind: 'text', turnId: 't-1', text: '有一个' })
  await until(() => topic()[0]?.includes('● 有一个\n') === true)
  write(lines.said('有一个失败。', 'end_turn'))
  await mod(...ENDED)
  await until(() => topic().length === 2)
  assert.deepEqual(topic(), [
    [
      '终端输入：跑一下测试',
      '▸ ✻ Worked for 4s',
      '  ● 先跑测试。',
      '  ▸ Ran 1 shell command · 1 failed',
      '    **Bash**(npm test) · failed',
      '    ```plain_text',
      '    Error: Exit code 3',
      '    ```',
    ].join('\n'),
    '有一个失败。',
  ])
  assert.equal(fakeService.calls('stream').length, 1, 'the answer came whole: no card to stream')
  assert.equal([...fakeService.side.cards.values()][0]?.streaming, false, 'the process is closed')
})

test('a turn of one text is one card as it is typed, which the transcript takes over and the answer stays on', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '讲讲', 'feishu'))
  await mod(...STARTED, { kind: 'text', turnId: 't-1', text: '说来' })
  await until(() => topic()[0] === '说来\n✻ Working…')
  write(lines.said('说来话长。', 'end_turn'))
  await mod(...ENDED)
  await until(() => topic()[0]?.includes('Worked') === true)
  assert.deepEqual(topic(), ['说来话长。\n✻ Worked for 1s'])
  assert.equal([...fakeService.side.cards.values()][0]?.streaming, false)
})

test('"中断" on the header card ends the turn that runs, and says so when none does; its card shows that it was interrupted', async (t) => {
  const held = await desk(t)
  const { w, mod, until } = held
  await running(held)
  const pressed = await click('om_head', 'render.cancel', { sessionId: 's-1' })
  assert.deepEqual(pressed, { toast: { type: 'info', content: '正在中断…' } })
  await mod(
    { kind: 'turn.complete', turnId: 't-1', reason: 'aborted' },
    { kind: 'activity', activity: { status: 'idle' } },
  )
  await until(() => topic()[0]?.endsWith('\n⎿ Interrupted') === true)
  assert.equal(topic().length, 1, 'who interrupted it needs no message')
  await w.walk(11_000)
  assert.deepEqual(await click('om_head', 'render.cancel', { sessionId: 's-1' }), {
    toast: { type: 'info', content: '现在没有正在运行的回合' },
  })
  const late = await click('om_old', 'render.cancel', P1)
  assert.deepEqual(late, { toast: { type: 'warning', content: '这个回合已经结束' } }, 'the card of an earlier build')
})

test('the card of a turn that runs has "中断" beside "Working…", but not while Claude’s words are typed onto it, nor once it ended', async (t) => {
  const held = await desk(t)
  const { mod, until } = held
  await running(held)
  const labels = (): string[] =>
    fakeService.side.posted.flatMap(({ messageId, content }) =>
      'card' in content ? (readCard(shownBy(messageId, content.card)).match(/\[中断\]/g) ?? []) : [],
    )
  await until(() => labels().length === 1)
  const { messageId = '' } = fakeService.side.posted.find(({ content }) => 'card' in content) ?? {}
  const late = await click(messageId, 'render.cancel', { sessionId: 's-1', promptId: 'p-0' })
  assert.match(JSON.stringify(late), /这个回合已经结束/, 'the button of a turn before ends no other')
  const button = JSON.stringify([...fakeService.side.cards.values()].map(({ card }) => card))
  assert.match(button, /"action":"render.cancel"/)
  assert.match(button, /"promptId":"p-1"/)
  await mod({ kind: 'text', turnId: 't-1', text: '看完了，' })
  await until(() => topic()[0]?.includes('看完了') === true)
  assert.deepEqual(labels(), [], 'Feishu takes few presses on a card that is written without a pause')
  await mod(
    { kind: 'turn.complete', turnId: 't-1', reason: 'aborted' },
    { kind: 'activity', activity: { status: 'idle' } },
  )
  await until(() => topic()[0]?.endsWith('⎿ Interrupted') === true)
  assert.deepEqual(labels(), [])
})

test('"完整记录" sends the turn it names as a file, or with a session alone the whole session; "详情" of an earlier build does the same', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  write(
    lines.asked('p-1', '看看目录'),
    lines.called('c-1', 'Bash', { command: 'ls' }),
    lines.returned('p-1', 'c-1', { stdout: 'a.ts', stderr: '' }),
    lines.said('只有 a.ts。', 'end_turn'),
  )
  await mod(...STARTED, ...ENDED)
  await until(() => topic().length === 2)
  const card = messageOf('只有 a.ts。')
  assert.deepEqual(await click(card, 'render.detail', P1), {
    toast: { type: 'info', content: '正在整理，马上发到话题里' },
  })
  await until(() => topic().length === 3)
  await click(card, 'render.record', { sessionId: 's-1' })
  await until(() => topic().length === 4)
  assert.deepEqual(topic().slice(-2), ['文件 file_v3_1', '文件 file_v3_2'])
  assert.deepEqual(
    fakeService.calls('upload').map(([path]) => String(path).split('/').at(-1)),
    ['完整记录.md', '完整会话记录.md'],
  )
  await click(card, 'render.record', { sessionId: 's-1', promptId: 'gone' })
  await until(() => topic().length === 5)
  assert.equal(topic().at(-1), '读不到这段会话的记录，可能已经被清理了')
})

test('once its directory is taken out of security.dirs, the buttons of a card sent before give nothing of the session', async (t) => {
  const { lines, write, mod, until, w } = await desk(t)
  write(lines.asked('p-1', '看看目录'), lines.said('只有 a.ts。', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => topic().length === 1)
  const card = messageOf('只有 a.ts。')
  await w.reload({ admitted: [] })
  for (const [action, value] of [
    ['render.record', { sessionId: 's-1' }],
    ['render.detail', P1],
  ] as const) {
    const before = topic().length
    await click(card, action, value)
    await until(() => topic().length === before + 1)
    assert.equal(topic().at(-1), '这个会话的目录已设为不进飞书，不再发它的内容')
  }
  assert.deepEqual(fakeService.calls('upload'), [])
})

/** Everything of Feishu's side, as a person could read it. */
function everything(): string {
  return [...topic(), ...fakeService.side.updates.map(({ card }) => JSON.stringify(card))].join('\n')
}

/** A turn that runs, on its card. */
async function running({ lines, write, mod, until }: Desk, promptId = 'p-1'): Promise<void> {
  write(lines.asked(promptId, '跑一下'), lines.said('先看看。'), lines.called('c-1', 'Bash', { command: 'make' }))
  await mod(...STARTED)
  await until(() => topic()[0] === RUNS)
}

const RUNS = [
  '终端输入：跑一下',
  '● 先看看。',
  '▸ Running 1 shell command…',
  '  **Bash**(make)…',
  '⎿ $ make',
  '✻ Working…',
].join('\n')
const CUT = '⎿ 已停止接管，后面的内容不再同步'

/** Lets what waits run out, the retries of the cards too. */
async function settles(w: World): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await w.walk(4000)
    await sleep(5)
  }
}

test('its directory taken out of security.dirs as a turn runs: its card keeps what it showed and says that no more comes, and nothing written since does', async (t) => {
  const held = await desk(t)
  const { w, lines, write, mod } = held
  await running(held)
  write(lines.said('SECRET-READ'))
  await w.reload({ admitted: [] })
  assert.equal(w.via().takeover.get('s-1')?.enabled, false)
  await mod({ kind: 'text', turnId: 't-1', text: 'SECRET-TYPED' })
  write(lines.said('SECRET-END', 'end_turn'))
  await mod(...ENDED)
  await settles(w)
  assert.doesNotMatch(everything(), /SECRET/)
  assert.deepEqual(topic(), [RUNS.replace('✻ Working…', CUT)])
})

test('taken out while no bridge ran: the turn is closed at the start, and nothing written since comes', async (t) => {
  const held = await desk(t)
  const { w, lines, write, mod, register } = held
  await running(held)
  write(lines.said('SECRET-DOWN'))
  writeFileSync(w.configFile, readFileSync(w.configFile, 'utf8').replace('dirs: ["/"]', 'dirs: []'))
  await w.restart()
  await settles(w)
  assert.deepEqual(topic(), [CUT], 'what the card showed is not known any more')
  await register({ fresh: true, observedAt: w.clock.now() })
  write(lines.said('SECRET-END', 'end_turn'))
  await mod(...ENDED)
  await settles(w)
  assert.doesNotMatch(everything(), /SECRET/)
})

test('Feishu away as the directory is taken out: what waited for it does not come once it is back', async (t) => {
  const held = await desk(t)
  const { w, lines, write, until } = held
  await running(held)
  for (let i = 0; i < 3; i += 1) fakeService.next('write', new FeishuError('transient', 'away'))
  write(lines.said('SECRET-WAITS'))
  await w.walk(400)
  // The retries and the poll of config.yaml are set alike, so the one is not told from the other: time passes for both.
  writeFileSync(w.configFile, readFileSync(w.configFile, 'utf8').replace('dirs: ["/"]', 'dirs: []'))
  await until(() => w.via().takeover.get('s-1')?.enabled === false)
  await settles(w)
  await settles(w)
  assert.doesNotMatch(everything(), /SECRET/)
})

test('a card being typed as its directory is taken out keeps what it showed and says that no more comes', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  const long = '说来话长。'.repeat(70)
  write(lines.asked('p-1', '讲讲'))
  await mod(...STARTED, { kind: 'text', turnId: 't-1', text: long })
  await until(() => topic().length === 1)
  await w.reload({ admitted: [] })
  await settles(w)
  assert.deepEqual(topic(), [`终端输入：讲讲\n${long}\n${CUT}`])
  assert.equal([...fakeService.side.cards.values()][0]?.streaming, false)
})

test('the takeover stopped by hand: a last piece of text the mod sent does not open the turn again', async (t) => {
  const held = await desk(t)
  const { w, lines, write, mod, until } = held
  await running(held)
  w.via().takeover.set('s-1', false, 'test')
  await until(() => topic()[0]?.includes('已停止接管') === true)
  await mod({ kind: 'text', turnId: 't-1', text: 'SECRET-TYPED' })
  write(lines.said('SECRET-END', 'end_turn'))
  await mod(...ENDED)
  await settles(w)
  assert.doesNotMatch(everything(), /SECRET/)
})

test('an answer longer than a card goes on in the next, each part once', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  const text = Array.from({ length: 900 }, (_, n) => `第 ${String(n)} 行，写得长一点好把卡片撑满`).join('\n')
  write(lines.asked('p-1', '写长一点'), lines.said(text, 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => topic().at(-1)?.includes('Worked') === true || topic().length > 1)
  const cards = topic()
  assert.ok(cards.length > 1)
  assert.match(String(cards[0]), /未完，接下一条$/)
  assert.match(String(cards[1]), /^接上一条\n/)
  const shown = cards.join('\n').match(/第 \d+ 行/g)
  assert.deepEqual(shown, text.match(/第 \d+ 行/g))
})

test('after a restart the card goes on where it stood, and what was missed is added, nothing twice', async (t) => {
  const held = await desk(t)
  const { w, lines, register, until } = held
  await running(held)
  // While the bridge is away the turn ends, and another begins and ends.
  const missed = [
    lines.returned('p-1', 'c-1', { stdout: 'ok', stderr: '' }),
    lines.said('做完了。', 'end_turn'),
    lines.asked('p-2', '再来一个'),
    lines.said('也好了。', 'end_turn'),
  ]
  transcripts.files.set(FILE, [...(transcripts.files.get(FILE) ?? []), ...missed])
  await w.walk(60_000)
  await w.restart()
  await register()
  await until(() => topic()[2]?.includes('也好了。\n✻ Worked') === true)
  assert.match(
    String(topic()[0]),
    /^终端输入：跑一下\n▸ ✻ Worked for \d+s\n {2}● 先看看。\n {2}▸ Ran 1 shell command\n[^]*\n {4}ok\n/,
  )
  assert.equal(topic()[1], '做完了。')
  assert.match(String(topic()[2]), /^补发：[\d:–]+ 的内容\n终端输入：再来一个\n也好了。\n✻ Worked/)
  assert.equal(transcripts.sync?.get('s-1')?.lastUuid, 'u-7', 'the progress is at the last entry')
})

test('after a restart a turn that still runs goes on on its card, and ends in its answer', async (t) => {
  const held = await desk(t)
  const { w, lines, write, mod, register, until } = held
  await running(held)
  await w.restart()
  await register({ activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' } })
  write(lines.returned('p-1', 'c-1', { stdout: 'ok', stderr: '' }), lines.said('第二步。', 'end_turn'))
  await until(() => topic()[0]?.includes('\n  ok\n') === true)
  assert.equal(topic().length, 1)
  assert.match(String(topic()[0]), /\n● 第二步。\n✻ Working…$/)
  await mod(...ENDED)
  await until(() => topic().length === 2)
  assert.match(String(topic()[0]), /^终端输入：跑一下\n▸ ✻ Worked/)
  assert.equal(topic()[1], '第二步。')
})

test('a card an earlier run left open is written on by the next', async (t) => {
  const { w, lines, write, mod, register, until } = await desk(t)
  const long = '说来话长。'.repeat(70)
  write(lines.asked('p-1', '讲讲', 'feishu'), lines.said(long))
  await mod(...STARTED)
  await until(() => topic().length === 1)
  await w.restart()
  await register({ activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' } })
  await mod(...ENDED)
  await until(() => topic()[0]?.includes('Worked') === true || topic()[0]?.endsWith(long) === true)
  assert.equal(topic().length, 1)
})

test('the record an earlier build kept of a turn, of messages there are no more, is let go, and the turn is shown anew from what the progress left', async (t) => {
  const held = await desk(t)
  const { w, lines, write, register, until } = held
  await running(held)
  const db = new DatabaseSync(w.stateFile)
  const posts = [{ kind: 'process', cot: { messageId: 'om_1', cotId: 'c' }, block: 0, to: null }]
  const old = { met: T, posts, late: false, ending: null, finished: false }
  const written = db.prepare('UPDATE plugin_kv SET value = ? WHERE key = ?').run(JSON.stringify(old), 'turn/s-1/p-1')
  assert.equal(written.changes, 1)
  db.close()
  await w.restart()
  await register({ activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' } })
  write(lines.called('c-2', 'Bash', { command: 'pwd' }))
  await until(() => topic().length === 2)
  assert.match(String(topic()[1]), /Bash\*\*\(pwd\)/)
})

test('a restart that finds no record of how far the session was shown: the turn goes on on its card all the same', async (t) => {
  const held = await desk(t)
  const { w, lines, write, mod, register, until } = held
  await running(held)
  const db = new DatabaseSync(w.stateFile)
  assert.equal(db.prepare('DELETE FROM sync_cursor').run().changes, 1)
  db.close()
  await w.restart()
  await register({ activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' } })
  write(lines.returned('p-1', 'c-1', { stdout: 'ok', stderr: '' }), lines.said('跑完了。', 'end_turn'))
  await mod(...ENDED)
  await until(() => topic().length === 2)
  assert.match(String(topic()[0]), /^终端输入：跑一下\n▸ ✻ Worked/)
  assert.equal(topic()[1], '跑完了。')
})

test('when Feishu does not take the card an earlier run left, a new one marked "补发" shows the text', async (t) => {
  const { w, lines, write, mod, register, until } = await desk(t)
  const long = '说来话长。'.repeat(70)
  write(lines.asked('p-1', '讲讲'), lines.said(long))
  await mod(...STARTED)
  await until(() => topic().length === 1)
  await w.restart()
  // In none of its three forms.
  for (let form = 0; form < 3; form += 1) fakeService.refuse('patch', 230099)
  await register({ activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' } })
  await until(() => topic().length === 2 && topic()[1]?.startsWith('补发') === true)
  assert.match(String(topic()[1]), /说来话长。\n✻ Working…$/)
})

test('Feishu away as a card is written: it is written again, whole, once Feishu is back', async (t) => {
  const held = await desk(t)
  const { w, lines, write, until } = held
  await running(held)
  fakeService.next('write', new FeishuError('transient', 'network'))
  write(lines.returned('p-1', 'c-1', { stdout: 'ok', stderr: '' }), lines.called('c-2', 'Bash', { command: 'pwd' }))
  await w.walk(1000)
  assert.deepEqual(topic(), [RUNS])
  await w.walk(RETRY_MS)
  await until(() => topic()[0]?.includes('Running 2 shell commands…') === true)
  assert.equal(topic().length, 1)
})

test('its directory taken out while the first card of a turn is being sent: it is closed, and shows no more', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  const release = fakeService.hold('stream')
  write(lines.asked('p-1', '跑'), lines.called('c-1', 'Bash', { command: 'make' }))
  await mod(...STARTED)
  for (let tries = 0; tries < 50 && fakeService.calls('stream').length === 0; tries += 1) {
    w.clock.advance(400)
    await sleep(2)
  }
  write(lines.said('SECRET'))
  const reloaded = w.reload({ admitted: [] })
  release()
  await reloaded
  await until(() => [...fakeService.side.cards.values()].every(({ streaming }) => !streaming))
  await settles(w)
  assert.doesNotMatch(everything(), /SECRET/)
})

test('its directory let in again as the same turn runs: its card goes on, with all of the turn', async (t) => {
  const held = await desk(t)
  const { w, lines, write, until } = held
  await running(held)
  await w.reload({ admitted: [] })
  await until(() => topic()[0]?.endsWith(CUT) === true)
  await w.reload({})
  w.via().takeover.set('s-1', true, 'test')
  write(lines.called('c-2', 'Bash', { command: 'pwd' }))
  await until(() => topic()[0]?.includes('Running 2 shell commands…') === true)
  assert.equal(topic().length, 1)
})

test('a turn that goes on after its answer, as a hook may have it, is shown on on a card of its own after it, its new answer at the end', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '做', 'feishu'), lines.said('做好了。', 'end_turn'))
  await mod(...STARTED, { kind: 'turn.complete', turnId: 't-1', reason: 'answer' })
  await until(() => topic().length === 1)
  write(lines.called('c-1', 'Bash', { command: 'npm test' }))
  await until(() => topic()[1]?.startsWith('▸ Running 1 shell command…\n') === true)
  write(lines.returned('p-1', 'c-1', 'ok'), lines.called('c-2', 'Bash', { command: 'ls' }))
  await until(() => topic()[1]?.includes('(ls)') === true)
  write(lines.returned('p-1', 'c-2', 'ok'), lines.said('测过了。', 'end_turn'))
  await mod({ kind: 'activity', activity: { status: 'idle' } })
  await until(() => topic().length === 3)
  assert.equal(topic()[0], '做好了。', 'the answer it had stays')
  assert.match(
    String(topic()[1]),
    /^▸ ✻ Worked for \d+s\n {2}▸ Ran 1 shell command, listed 1 directory|^▸ ✻ Worked for \d+s\n {2}▸ Listed 1 directory, ran 1 shell command/,
  )
  assert.equal(topic()[2], '测过了。')
})

test('a card of the process Feishu refuses goes once more with its lines alone', async (t) => {
  const held = await desk(t)
  const { w, lines, write, until } = held
  await running(held)
  fakeService.refuse('write', 230028)
  write(lines.returned('p-1', 'c-1', '不让发的'), lines.called('c-2', 'Bash', { command: 'pwd' }))
  await until(() => topic()[0]?.includes('(pwd)') === true)
  assert.doesNotMatch(String(topic()[0]), /不让发的/)
  assert.match(String(topic()[0]), /\n {2}\*\*Bash\*\*\(make\)\n/)
  assert.ok(logLines(w.logFile).some((line) => line['event'] === 'render.refused'))
})

test('a turn Claude Code opened itself, a scheduled task’s or another session’s message, is one turn like any other', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '你好', 'feishu'), lines.said('在。', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => topic().length === 1)
  write(lines.put('p-2', 'scheduled', '看看构建'), lines.called('c-1', 'Bash', { command: 'make' }))
  await mod({ kind: 'activity', activity: { status: 'busy' } }, { kind: 'turn.start', turnId: 't-2', promptId: 'p-2' })
  await until(() => topic()[1]?.startsWith('定时任务：看看构建\n▸ Running 1 shell command…\n') === true)
  write(lines.returned('p-2', 'c-1', 'ok'), lines.said('都绿的。', 'end_turn'))
  await mod({ kind: 'turn.complete', turnId: 't-2', reason: 'answer' })
  await until(() => topic().length === 3)
  assert.match(String(topic()[1]), /^定时任务：看看构建\n▸ ✻ Worked/)
  assert.equal(topic()[2], '都绿的。')
  write(lines.put('p-3', 'peer', '<cross-session-message from="x">好了</cross-session-message>'), lines.said('收到。'))
  await mod({ kind: 'turn.start', turnId: 't-3', promptId: 'p-3' })
  await mod({ kind: 'turn.complete', turnId: 't-3', reason: 'answer' })
  await until(() => topic().length === 4)
  assert.match(String(topic()[3]), /^另一个会话发来消息，Claude 接着处理\n收到。/)
})

test('a turn that the session says runs, though it was taken for ended, is running again', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '做', 'feishu'), lines.said('长'.repeat(400), 'end_turn'))
  await mod(...STARTED, { kind: 'turn.complete', turnId: 't-1', reason: 'answer' })
  await until(() => topic()[0]?.includes('Worked') === true)
  await mod({ kind: 'activity', activity: { status: 'idle' } })
  await mod({ kind: 'activity', activity: { status: 'busy' } }, { kind: 'turn.start', turnId: 't-2', promptId: 'p-1' })
  await until(() => topic()[0]?.endsWith('✻ Working…') === true)
  await mod(
    { kind: 'turn.complete', turnId: 't-2', reason: 'answer' },
    { kind: 'activity', activity: { status: 'idle' } },
  )
  await until(() => topic()[0]?.includes('Worked') === true)
  assert.equal(topic().length, 1)
})

test('a takeover turned off and on again as a turn runs, which ends meanwhile: its answer comes all the same', async (t) => {
  const held = await desk(t)
  const { w, lines, write, mod, until } = held
  await running(held)
  w.via().takeover.set('s-1', false, 'test')
  await until(() => topic()[0]?.includes('已停止接管') === true)
  await mod(...ENDED)
  w.via().takeover.set('s-1', true, 'test')
  await w.idle()
  write(lines.returned('p-1', 'c-1', 'ok'), lines.said('好了。', 'end_turn'))
  await until(() => topic().at(-1) === '好了。')
})

test('a plan made before the takeover is counted whole in the turns after', async (t) => {
  const before = new Lines(T)
  const made = ['1', '2', '3', '4'].flatMap((id) => [
    before.called(`m-${id}`, 'TaskCreate', { subject: `第 ${id} 项` }),
    before.returned('p-0', `m-${id}`, { task: { id } }),
  ])
  const { write, mod, until } = await desk(t, {
    before: [before.asked('p-0', '列个计划'), ...made, before.said('列好了。', 'end_turn')],
  })
  write(before.asked('p-1', '做第一项', 'feishu'))
  write(before.called('c-1', 'TaskUpdate', { taskId: '1', status: 'completed' }))
  await mod(...STARTED)
  await until(() => topic()[0]?.includes('✔ 第 1 项') === true)
  assert.match(String(topic()[0]), /✔ 第 1 项\n◻ 第 2 项\n◻ 第 3 项\n◻ 第 4 项\n/)
})

test('a plan made while the takeover was off, which was turned off as a turn ran, is counted whole once it is on again', async (t) => {
  const held = await desk(t)
  const { w, lines, write, mod, until } = held
  await running(held)
  w.via().takeover.set('s-1', false, 'test')
  await until(() => topic()[0]?.includes('已停止接管') === true)
  const made = ['1', '2', '3'].flatMap((id) => [
    lines.called(`m-${id}`, 'TaskCreate', { subject: `第 ${id} 项` }),
    lines.returned('p-2', `m-${id}`, { task: { id } }),
  ])
  write(lines.said('好了。', 'end_turn'), lines.asked('p-2', '列个计划'), ...made, lines.said('列好了。', 'end_turn'))
  await mod(...ENDED)
  // As a takeover does: what came before it is not shown.
  const history = await w.via().sessions.history('s-1', null)
  w.via().sync.advance('s-1', String(history?.lastUuid), null)
  w.via().takeover.set('s-1', true, 'test')
  await w.idle()
  write(lines.asked('p-3', '做', 'feishu'), lines.called('c-9', 'TaskUpdate', { taskId: '1', status: 'completed' }))
  await mod({ kind: 'turn.start', turnId: 't-3', promptId: 'p-3' })
  await until(() => topic().at(-1)?.includes('✔ 第 1 项\n◻ 第 2 项\n◻ 第 3 项') === true)
})

test('the conversation compacted after a turn, however it ended, adds nothing to it', async (t) => {
  const held = await desk(t)
  const { w, lines, write, mod, until } = held
  await running(held)
  await mod(
    { kind: 'turn.complete', turnId: 't-1', reason: 'error' },
    { kind: 'activity', activity: { status: 'idle' } },
  )
  await until(() => topic().length === 2)
  write(lines.compacted())
  for (let tries = 0; tries < 10; tries += 1) await w.walk(400)
  assert.equal(topic().length, 2)
  assert.doesNotMatch(topic().join(), /compacted/)
})

test('a turn that began before the session had its topic is drawn from its beginning, once, when the topic is there', async (t) => {
  const { w, lines, write, mod, until } = await desk(t, { bound: false })
  write(lines.asked('p-1', '新会话的第一句'), lines.said('先看看。'), lines.called('c-1', 'Bash', { command: 'ls' }))
  await mod(...STARTED)
  await w.walk(2000)
  assert.deepEqual(topic(), [])
  await w.via().bindings.ensure('s-1')
  await until(() => topic().length === 1)
  assert.match(String(topic()[0]), /^终端输入：新会话的第一句\n● 先看看。\n▸ Listing 1 directory…\n/)
})

test('a takeover turned on in the middle of a turn shows the turn whole', async (t) => {
  const before = new Lines(T)
  const { w, write, mod, until } = await desk(t, {
    before: [before.asked('p-1', '早就开始了'), before.said('做着呢。')],
  })
  await mod(...STARTED)
  await w.walk(1000)
  write(before.called('c-1', 'Bash', { command: 'ls' }))
  await until(() => topic()[0]?.includes('(ls)') === true)
  assert.equal(topic().length, 1)
  assert.match(String(topic()[0]), /^终端输入：早就开始了\n● 做着呢。\n▸ Listing 1 directory…\n/)
})

test('while Feishu is away nothing is lost: the turn is drawn once it is back', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  fakeService.next('stream', new FeishuError('transient', 'network'))
  write(lines.asked('p-1', '你好'), lines.called('c-1', 'Bash', { command: 'ls' }))
  await mod(...STARTED)
  await w.walk(1000)
  assert.deepEqual(topic(), [])
  assert.equal(transcripts.sync?.get('s-1'), undefined, 'the progress waits for the message')
  await w.walk(RETRY_MS)
  await until(() => topic().length === 1)
  assert.equal(transcripts.sync?.get('s-1')?.lastUuid, 'u-2')
})

test('what waited for Feishu is drawn as soon as the connection is back', async (t) => {
  const { w, lines, write, mod } = await desk(t)
  fakeService.next('stream', new FeishuError('transient', 'network'))
  write(lines.asked('p-1', '你好'), lines.called('c-1', 'Bash', { command: 'ls' }))
  await mod(...STARTED)
  await w.walk(1000)
  assert.deepEqual(topic(), [])
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  // A second at most, where the retry waits 15.
  for (let tries = 0; tries < 50 && topic().length < 1; tries += 1) {
    await w.walk(20)
    await sleep(5)
  }
  assert.equal(topic().length, 1)
})

test('an error, and a refusal of the model, show on the card and in a short message that rings; with reminder.reply_notice off in the first alone', async (t) => {
  for (const replyNotice of [true, false]) {
    const { lines, write, mod, until } = await desk(t, { settings: { replyNotice } })
    write(lines.asked('p-1', '一'), lines.said('API Error: Connection lost mid-response.'))
    await mod(...STARTED, { kind: 'turn.complete', turnId: 't-1', reason: 'error' })
    await until(() => topic().length === (replyNotice ? 2 : 1))
    write(lines.asked('p-2', '二'))
    await mod(
      { kind: 'turn.start', turnId: 't-2', promptId: 'p-2' },
      { kind: 'turn.complete', turnId: 't-2', reason: 'refusal' },
    )
    await until(() => topic().length === (replyNotice ? 4 : 2) && !topic().some((shown) => shown.includes('Working')))
    const notices = replyNotice
      ? [
          '出错停下了：API Error: Connection lost mid-response.\n它不会自己恢复。回一句“继续”，它就接着做；额度或登录的问题要先处理好。',
          'Claude 拒绝了这次请求，等你输入',
        ]
      : []
    assert.deepEqual(topic(), [
      '终端输入：一\nAPI Error: Connection lost mid-response.\n⎿ 出错停下了，详情看终端',
      ...notices.slice(0, 1),
      '终端输入：二\n⎿ Claude 拒绝了这次请求',
      ...notices.slice(1),
    ])
  }
})

test('in a group only what Claude says is shown: neither what was typed on the computer nor what is done there; an error says how to go on there', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  const chatId = w.via().bindings.get('s-1')?.chatId ?? ''
  await fakeService.group({ chatId, sender: 'ou_x', text: '你好', messageId: 'om_g' })
  write(lines.asked('p-1', '看看 /home/u/secret'), lines.said('我先看看。'))
  await mod(...STARTED)
  await until(() => topic().some((shown) => shown.includes('我先看看。')))
  write(lines.called('u1', 'Bash', { command: 'cat /home/u/secret', description: '读一下' }))
  await w.walk(THINK_MS)
  write(lines.said('API Error: Overloaded'))
  await mod({ kind: 'turn.complete', turnId: 't-1', reason: 'error' })
  await until(() => topic().some((shown) => shown.startsWith('出错停下了')))
  assert.doesNotMatch(topic().join('\n'), /secret|读一下|终端输入/)
  assert.match(topic().at(-1) ?? '', /API Error: Overloaded\n它不会自己恢复。在这个话题里 @我 说“继续”/)
})

test('an answer leads back to the queue while another session waits there, and not when none does', async (t) => {
  const { w, lines, write, mod, until } = await desk(t, { queue: true })
  const answers = (): string[] => topic().filter((shown) => shown.startsWith('终端输入') && shown.includes('好的'))
  const isQueued = (sessionId: string): boolean => topic().some((shown) => shown.includes(`**work · ${sessionId}**`))
  write(lines.asked('p-1', '一'), lines.said('好的一。', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => answers().length === 1 && isQueued('s-1'))
  assert.doesNotMatch(answers()[0] ?? '', /回叫号机/)
  const other = `${CONFIG_DIR}/projects/p/s-2.jsonl`
  transcripts.files.set(other, [lines.asked('p-9', '别的'), lines.said('要不要提交？', 'end_turn')])
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2', transcriptPath: other }))
  await until(() => isQueued('s-2'))
  write(lines.asked('p-2', '二'), lines.said('好的二。', 'end_turn'))
  await mod(
    { kind: 'turn.start', turnId: 't-2', promptId: 'p-2' },
    { kind: 'turn.complete', turnId: 't-2', reason: 'answer' },
  )
  await until(() => answers().length === 2)
  assert.match(answers()[1] ?? '', /\[回叫号机，还有 1 个\]$/)
})

test('a card Feishu refuses goes once more without its Markdown', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  fakeService.refuse('reply', 230099)
  write(lines.asked('p-1', '来点格式'), lines.said('**重点**', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => topic().length === 1)
  assert.match(String(topic()[0]), /&#42;&#42;重点/)
  assert.ok(logLines(w.logFile).some((line) => line['event'] === 'render.refused'))
})

test('a takeover turned off in the middle of a turn says so; turned on again, the turn goes on on its card with what was written meanwhile', async (t) => {
  const held = await desk(t)
  const { w, lines, write, until } = held
  await running(held)
  w.via().takeover.set('s-1', false, 'test')
  await until(() => topic()[0]?.includes('已停止接管') === true)
  assert.equal(topic().length, 1)
  write(lines.returned('p-1', 'c-1', { stdout: 'ok', stderr: '' }), lines.said('没人看着时写的。'))
  await w.walk(1000)
  w.via().takeover.set('s-1', true, 'test')
  await w.idle()
  write(lines.called('c-2', 'Bash', { command: 'pwd' }))
  await until(() => topic()[0]?.includes('pwd') === true)
  assert.equal(topic().length, 1)
  assert.match(String(topic()[0]), /\n● 没人看着时写的。\n▸ Running 1 shell command…\n[^]*✻ Working…$/)
})

test('the terminal closed in the middle of a turn says so, with no short message', async (t) => {
  const held = await desk(t)
  const { w, until } = held
  await running(held)
  machine.gone.add(101)
  await until(() => topic()[0]?.endsWith('\n⎿ 会话已退出，这个回合没有跑完') === true)
  await w.walk(5000)
  assert.equal(topic().length, 1)
})

test('an end told before the first line of the turn is read still ends it; a turn taken for ended goes on when the session says so', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  await mod(...STARTED, ...ENDED)
  write(lines.asked('p-1', '很快'), lines.said('好了。', 'end_turn'))
  await until(() => topic().length === 1)
  assert.match(String(topic()[0]), /很快\n好了。\n✻ Worked/)
  write(lines.asked('p-2', '再来'), lines.called('c-1', 'Bash', { command: 'ls' }))
  await until(() => topic().length === 2)
  await mod({ kind: 'activity', activity: { status: 'busy' } }, { kind: 'activity', activity: { status: 'idle' } })
  await until(() => topic()[1]?.includes('Worked') === true)
  assert.equal(topic().length, 2, 'no short message: it wrote no answer')
  await mod({ kind: 'activity', activity: { status: 'busy' } }, { kind: 'turn.start', turnId: 't-2', promptId: 'p-2' })
  write(lines.called('c-2', 'Bash', { command: 'pwd' }))
  await until(() => topic().at(-1)?.includes('(pwd)') === true)
  assert.ok(topic().at(-1)?.endsWith('✻ Working…'))
})

test('a record that cannot be sent says so in the topic; when that cannot be sent either, the log has both', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '你好'), lines.said('在。', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => topic().length === 1)
  const card = messageOf('在。')
  fakeService.refuse('upload', 234001)
  await click(card, 'render.record', P1)
  await until(() => topic().at(-1) === '没有发成，请过 10 秒再点一次；原因记在日志里')
  // Past the time in which the core takes the same click for a repeat.
  await w.walk(11_000)
  fakeService.refuse('upload', 234001)
  fakeService.refuse('reply', 230002)
  await click(card, 'render.record', P1)
  const failed = () => logLines(w.logFile).filter((line) => line['event'] === 'render.send-failed')
  await until(() => failed().length === 3)
})

test('a card refused without its Markdown as well is logged and left, and the rest goes on', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  fakeService.refuse('reply', 230099)
  fakeService.refuse('reply', 230099)
  write(lines.asked('p-1', '你好'), lines.said('在。', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => logLines(w.logFile).some((line) => line['event'] === 'render.refused-plain'))
  write(lines.asked('p-2', '还在吗'), lines.said('还在。', 'end_turn'))
  await mod(
    { kind: 'turn.start', turnId: 't-2', promptId: 'p-2' },
    { kind: 'turn.complete', turnId: 't-2', reason: 'answer' },
  )
  await until(() => topic().some((shown) => shown.includes('还在。')))
})

test('two turns open as the bridge stops are both finished after it starts, in their order', async (t) => {
  const held = await desk(t)
  const { w, lines, write, register, until } = held
  await running(held)
  write(lines.asked('p-2', '二'), lines.called('c-2', 'Bash', { command: 'ls' }))
  for (let tries = 0; tries < 50 && topic().length < 2; tries += 1) {
    await w.walk(20)
    await sleep(2)
  }
  assert.match(String(topic()[0]), /✻ Working…$/, 'the first is open still')
  await w.restart()
  await register()
  await until(() => topic().length === 2 && topic().every((shown) => shown.includes('Worked')))
})

test('when the entry the progress names shows nothing, what is written after it was set is what was missed', async (t) => {
  const before = new Lines(T - 60_000)
  const { w, register, until } = await desk(t, { before: [before.asked('p-0', '旧的'), before.said('旧的回答')] })
  transcripts.sync?.advance('s-1', 'shows-nothing', null)
  await w.walk(10_000)
  // Entries the adapter does not hand over again, as when it did before this plugin heard it.
  const later = new Lines(T + 20_000)
  const entries = [later.asked('p-1', '新的'), later.said('新的回答', 'end_turn')]
  const own = entries.map((line) => line.replaceAll('"u-', '"n-'))
  transcripts.files.set(FILE, [...(transcripts.files.get(FILE) ?? []), ...own])
  await w.walk(60_000)
  await w.restart()
  await register()
  await until(() => topic().some((shown) => shown.includes('新的回答')))
  assert.ok(!topic().some((shown) => shown.includes('旧的')))
})

test('a session forgotten is shown no further, and its records go', async (t) => {
  const held = await desk(t)
  const { w } = held
  await running(held)
  const calls = fakeService.taken.length
  w.via().sessions.forget('s-1')
  await w.walk(5000)
  await sleep(20)
  assert.equal(fakeService.taken.length, calls)
})

test('beside the takeover plugin: a new session gets its topic at its first turn, the turn is drawn in it from its beginning, and "完整记录" on the header card sends the session', async (t) => {
  fakeService.reset()
  const root = join(scratch(t, ''), 'p')
  mkdirSync(root)
  standIn(root, RENDER)
  standIn(root, TAKEOVER)
  const w = world(t, { defaultNew: true }, [ROOT, FAKE_FEISHU_ROOT, root])
  await w.start()
  // The person's one-to-one chat, which topics are made in.
  await fakeService.message({ sender: SENDER, text: '/feishu status' })
  await w.idle()
  const lines = new Lines(T)
  transcripts.files.set(FILE, [])
  await w.register(registrationOf('i-1', 101, T, { fresh: true }))
  await w.idle()
  transcripts.append(FILE, lines.asked('p-1', '第一句话'), lines.said('好的。', 'end_turn'))
  const events = [...STARTED, ...ENDED].map((event, n) => ({ ...event, seq: n + 1 }))
  await w.call(eventsPath('s-1'), { instanceId: 'i-1', events })
  for (let tries = 0; tries < 200 && !topic().some((shown) => shown.includes('好的。\n✻ Worked')); tries += 1) {
    await w.walk(400)
    await sleep(2)
  }
  const cards = topic().filter((shown) => shown.includes('第一句话') && shown.includes('好的。'))
  assert.equal(cards.length, 1, topic().join('\n=====\n'))
  assert.notEqual(messageOf('在这个话题里发消息'), messageOf('第一句话'), 'the opening note comes first')
  assert.equal(topic().filter((shown) => shown.includes('好的。')).length, 1, 'the answer is shown once')
  const head = w.via().bindings.get('s-1')?.rootMessageId ?? ''
  await click(head, 'render.record', { sessionId: 's-1' })
  for (let tries = 0; tries < 200 && !topic().some((shown) => shown.startsWith('文件')); tries += 1) await sleep(5)
  assert.match(String(topic().at(-1)), /^文件/)
})

test('a turn that writes nothing says that it runs once it has for 3 s, and a quick answer to Feishu is that answer alone', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '想一想', 'feishu'))
  await mod(...STARTED)
  const walk = async (ms: number): Promise<void> => {
    for (let gone = 0; gone < ms; gone += 100) {
      await w.walk(100)
      await sleep(2)
    }
  }
  await walk(THINK_MS - 500)
  assert.deepEqual(topic(), [])
  await walk(1500)
  assert.deepEqual(topic(), ['✻ Working…'])
  write(lines.said('想好了。', 'end_turn'))
  await mod(...ENDED)
  await until(() => topic()[0]?.includes('想好了') === true && topic()[0]?.includes('Worked') === true)
  assert.deepEqual(topic(), ['想好了。\n✻ Worked for 1s'], 'on the same card')
})

test('an answer to Feishu that came at once is one message, with nothing of what Feishu said', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '在吗', 'feishu'), lines.said('在。', 'end_turn'))
  await mod(
    { kind: 'turn.start', turnId: 't-1', promptId: 'p-1' },
    { kind: 'turn.complete', turnId: 't-1', reason: 'answer' },
  )
  await until(() => topic().length === 1)
  assert.match(String(topic()[0]), /^在。\n✻ Worked for \ds$/)
})

test('with display.granularity text_only the process is what Claude says alone, and tools do not make a card', async (t) => {
  const { lines, write, mod, until } = await desk(t, { settings: { granularity: 'text_only' } })
  write(lines.asked('p-1', '跑', 'feishu'), lines.called('c-1', 'Bash', { command: 'make' }))
  write(lines.returned('p-1', 'c-1', 'ok'), lines.said('先看看。'), lines.called('c-2', 'Bash', { command: 'ls' }))
  await mod(...STARTED)
  await until(() => topic()[0] === '先看看。\n✻ Working…')
  write(lines.returned('p-1', 'c-2', 'ok'), lines.said('好了。', 'end_turn'))
  await mod(...ENDED)
  await until(() => topic().length === 2)
  assert.match(String(topic()[0]), /^▸ ✻ Worked for \d+s\n {2}● 先看看。$/)
  assert.equal(topic()[1], '好了。')
})

test('a card of the process Feishu refuses in every form still says how the turn stands, and the turn ends', async (t) => {
  const held = await desk(t)
  const { w, lines, write, mod, until } = held
  await running(held)
  fakeService.refuse('write', 230028)
  fakeService.refuse('write', 230028)
  write(lines.called('c-2', 'Bash', { command: 'pwd' }))
  await until(() => topic()[0]?.startsWith('这一段飞书不收') === true)
  assert.match(String(topic()[0]), /\n✻ Working…$/)
  assert.ok(logLines(w.logFile).some((line) => line['event'] === 'render.refused-plain'))
  write(lines.said('好了。', 'end_turn'))
  await mod(...ENDED)
  await until(() => topic().length === 2)
  assert.match(String(topic()[0]), /^终端输入：跑一下\n▸ ✻ Worked/)
})

test('the takeover stopped by hand: what is written right after does not come, and what was shown as it was typed stays', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '讲讲', 'feishu'), lines.called('c-1', 'Bash', { command: 'ls' }))
  await mod(...STARTED, { kind: 'text', turnId: 't-1', text: '第一点，先说背景。' })
  await until(() => topic()[0]?.includes('先说背景') === true)
  w.via().takeover.set('s-1', false, 'test')
  write(lines.returned('p-1', 'c-1', 'SECRET-OUT'), lines.said('SECRET-AFTER'))
  await until(() => topic()[0]?.endsWith(CUT) === true)
  await settles(w)
  assert.match(String(topic()[0]), /\n● 第一点，先说背景。\n/)
  assert.doesNotMatch(everything(), /SECRET/)
})

test('a card an earlier run left, refused once, shows the text without its Markdown, and no second card comes', async (t) => {
  const { w, lines, write, mod, register, until } = await desk(t)
  write(lines.asked('p-1', '讲讲'), lines.said('**第一**点。'))
  await mod(...STARTED)
  await until(() => topic().length === 1)
  await w.restart()
  fakeService.refuse('patch', 230099)
  await register({ activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' } })
  await until(() => topic()[0]?.includes('&#42;&#42;第一') === true)
  await settles(w)
  assert.equal(topic().length, 1)
})

test('the takeover stopped by hand as the turn ends: what is written after it does not come', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '讲讲', 'feishu'), lines.called('c-1', 'Bash', { command: 'ls' }))
  await mod(...STARTED)
  await until(() => topic()[0]?.includes('Listing') === true)
  w.via().takeover.set('s-1', false, 'test')
  write(lines.returned('p-1', 'c-1', 'SECRET-OUT'), lines.said('SECRET-ANSWER', 'end_turn'))
  await mod(...ENDED)
  await until(() => topic()[0]?.endsWith(CUT) === true)
  await settles(w)
  assert.doesNotMatch(everything(), /SECRET/)
})

test('a turn that goes on after its answer and is interrupted keeps what was typed since', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '讲讲', 'feishu'), lines.said('第一段答完。', 'end_turn'))
  await mod(...STARTED, { kind: 'turn.complete', turnId: 't-1', reason: 'answer' })
  await until(() => topic()[0]?.includes('Worked for') === true)
  await mod(
    { kind: 'activity', activity: { status: 'busy' } },
    { kind: 'turn.start', turnId: 't-2', promptId: 'p-1' },
    { kind: 'text', turnId: 't-2', text: '接着说到一半' },
  )
  await until(() => everything().includes('接着说到一半'))
  await mod({ kind: 'turn.complete', turnId: 't-2', reason: 'aborted' })
  await until(() => topic().at(-1)?.includes('Interrupted') === true)
  await settles(w)
  assert.match(topic().join('\n'), /接着说到一半/)
})

test('a card refused for its details, its directory taken out after: it is closed with what Feishu took', async (t) => {
  const held = await desk(t)
  const { w, lines, write, until } = held
  await running(held)
  fakeService.refuse('write', 230028)
  write(lines.said('**粗**话。'), lines.called('c-2', 'Bash', { command: 'pwd' }))
  await until(() => logLines(w.logFile).some((line) => line['event'] === 'render.refused'))
  await until(() => topic()[0]?.includes('&#42;&#42;粗') === true)
  const taken = String(topic()[0])
  await w.reload({ admitted: [] })
  await until(() => topic()[0]?.endsWith(CUT) === true)
  assert.equal(topic()[0], taken.replace(/✻ Working…$/, CUT))
})

test('an agent in the background: the turn says that it waits, and the next begins with the agent that finished; times are Claude Code’s own', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '派一个'), lines.called('c-1', 'Agent', { description: 'Run 10 seconds' }))
  write(lines.returned('p-1', 'c-1', { isAsync: true }), lines.said('派出了。', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => topic().length === 2)
  assert.match(String(topic()[0]), /✻ Worked for \ds/)
  // Claude Code writes it only once the hooks of the turn's end are done.
  write(lines.over(10_915, 1))
  await until(() => topic()[0]?.includes('✻ Waiting for 1 background agent to finish') === true)
  assert.equal(topic().length, 2, 'no turn goes on for it')
  write(lines.finished('Agent "Run 10 seconds" finished', { promptId: 'p-2' }), lines.said('它做完了。', 'end_turn'))
  write(lines.over(24_592))
  await mod({ kind: 'turn.start', turnId: 't-2', promptId: 'p-2' })
  await mod({ kind: 'turn.complete', turnId: 't-2', reason: 'answer' })
  await until(() => topic().length === 3)
  assert.equal(topic()[2], '● Agent "Run 10 seconds" finished · 14s\n它做完了。\n✻ Worked for 24s')
})

/** Lets everything that is to be drawn be drawn. */
async function settled(w: { walk(ms: number): Promise<unknown> }): Promise<void> {
  for (let second = 0; second < 20; second += 1) {
    await w.walk(1000)
    await sleep(2)
  }
}

test('a turn an earlier run showed to its end: what the transcript says late of it leaves its cards alone', async (t) => {
  const { w, lines, write, mod, register, until } = await desk(t)
  write(lines.asked('p-1', '看看'), lines.called('c-1', 'Bash', { command: 'ls' }), lines.returned('p-1', 'c-1', {}))
  write(lines.said('看完了。', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => topic().length === 2)
  const before = topic()
  await w.restart()
  await register()
  const patches = fakeService.calls('patch').length
  write(lines.over(9000), lines.compacted())
  await settled(w)
  assert.deepEqual(topic(), before)
  assert.equal(fakeService.calls('patch').length, patches)
  write(lines.asked('p-2', '再看'), lines.said('也看完了。', 'end_turn'))
  await mod({ kind: 'turn.start', turnId: 't-2', promptId: 'p-2' })
  await mod({ kind: 'turn.complete', turnId: 't-2', reason: 'answer' })
  await until(() => topic().length === 3)
})

test('a background task that ends after the answer, before Claude Code says the turn is over: the answer stays as it was, and what follows is on a new card', async (t) => {
  const { lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '看看'), lines.called('c-1', 'Bash', { command: 'ls' }), lines.returned('p-1', 'c-1', {}))
  write(lines.said('看完了。', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => topic().length === 2)
  const answer = topic()[1]
  write(lines.finished('Background command "x" completed'))
  await until(() => topic().length === 3)
  await until(() => String(topic()[2]).includes('● Background command "x" completed · 14s\n✻ Worked for'))
  assert.equal(topic()[1], answer)
})

test('a turn an earlier run showed as failed that goes on: its answer comes', async (t) => {
  const { w, lines, write, mod, register, until } = await desk(t)
  write(lines.asked('p-1', '看看'), lines.called('c-1', 'Bash', { command: 'ls' }), lines.returned('p-1', 'c-1', {}))
  await mod(...STARTED)
  await mod(
    { kind: 'turn.complete', turnId: 't-1', reason: 'error' },
    { kind: 'activity', activity: { status: 'idle' } },
  )
  await until(() => topic()[0]?.includes('出错停下了') === true)
  await w.restart()
  await register()
  write(lines.said('还是答出来了。', 'end_turn'))
  await until(() => topic().join('\n').includes('还是答出来了。'))
})

test('the conversation compacted between a turn’s end and the word of how long it took: the answer stays the answer', async (t) => {
  const { w, lines, write, mod, until } = await desk(t)
  write(lines.asked('p-1', '看看'), lines.said('看完了。', 'end_turn'))
  await mod(...STARTED, ...ENDED)
  await until(() => topic()[0]?.includes('✻ Worked for') === true)
  write(lines.compacted(), lines.over(9000))
  await w.walk(20_000)
  await until(() => topic()[0]?.includes('✻ Worked for 9s') === true)
  assert.equal(topic().length, 1)
  assert.doesNotMatch(String(topic()[0]), /compacted/)
})

test('a session given a name in its terminal: the header card has it', async (t) => {
  const { w, write } = await desk(t)
  write(JSON.stringify({ type: 'ai-title', aiTitle: '修导出' }))
  assert.equal(w.via().sessions.get('s-1')?.name, '修导出')
  write(JSON.stringify({ type: 'custom-title', customTitle: 'test|1111' }))
  write(JSON.stringify({ type: 'ai-title', aiTitle: '别的' }))
  assert.equal(w.via().sessions.get('s-1')?.name, 'test|1111')
})
