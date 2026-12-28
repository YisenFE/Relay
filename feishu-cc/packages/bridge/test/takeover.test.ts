// The `takeover` plugin (M7; spec §9, §8.4) driven through its hooks, buttons and commands: a bridge on the real core
// with the plugin itself, the fake agent adapter (test/fixtures/wiring-plugins/adapter), and the fake `feishu` service;
// one run at the end goes through the real `feishu` plugin at the local fake Feishu. What the person sees is read on
// Feishu's side: the messages posted and the cards put in place of sent ones.

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Json, SessionUpdate } from '../src/host/contract.ts'
import type { Card } from '../src/plugins/feishu/contract.ts'
import { KEPT_MS, KEPT_TAKEN_MS } from '../src/plugins/takeover/forget.ts'
import { CHOOSE_FIRST, CHOOSE_SOON, SETTLE_MS } from '../src/plugins/takeover/follow.ts'
import { TOPIC_WAIT_MS } from '../src/plugins/takeover/switch.ts'
import { FAKE_FEISHU_ROOT, fakeService } from './fake-feishu-service.ts'
import type { FeishuSide } from './fake-feishu-side.ts'
import { fakeFeishu } from './fake-feishu-ws.ts'
import { SECRET, type Settings, world } from './feishu-world.ts'
import { keychain } from './fixtures/keychain.ts'
import { realFeishu } from './fixtures/real-feishu.ts'
import { WIRED_AGENT, wired } from './fixtures/wired.ts'
import { APP_ID, scratch, standIn, until } from './helpers.ts'

const USER = 'ou_takeover_user'
const ADAPTER = fileURLToPath(new URL('fixtures/wiring-plugins/adapter/', import.meta.url))
const TAKEOVER = fileURLToPath(new URL('../src/plugins/takeover/', import.meta.url))
const REAL_ROOT = fileURLToPath(new URL('fixtures/feishu-real-plugins/', import.meta.url))

/** What the assistant said last in every session's transcript, and its last entry. */
const ANSWER: SessionUpdate = {
  kind: 'message_chunk',
  uuid: 'u-2',
  promptId: 'p-0',
  committed: true,
  content: { role: 'assistant', text: '测试都通过了' },
}

function via() {
  assert.ok(wired.via, 'the fake adapter has started')
  return wired.via
}

/** A bridge with the plugin, started; and what a test does to it. */
async function started(t: TestContext, settings: Settings = {}, feishuRoot = FAKE_FEISHU_ROOT) {
  wired.found = new Map()
  wired.moves = undefined
  wired.history = { updates: [ANSWER], lastUuid: 'u-3' }
  const root = join(scratch(t, ''), 'plugins')
  mkdirSync(root)
  standIn(root, ADAPTER)
  standIn(root, TAKEOVER)
  const w = world(t, { allowlist: [USER], ...settings }, [feishuRoot, root])
  await w.start()
  return w
}

type World = Awaited<ReturnType<typeof started>>

/** A terminal opened on `sessionId`, as the adapter registers it. */
function open(sessionId: string): void {
  via().sessions.upsert({
    sessionId,
    agent: WIRED_AGENT,
    configDir: '/config',
    cwd: '/work/my_app',
    transcriptPath: `/config/${sessionId}.jsonl`,
    kind: 'terminal',
    name: null,
    capabilities: [],
  })
  via().sessions.setLiveness(sessionId, 'attached')
}

/** The line `/feishu <args>` shows in the terminal of `sessionId`. */
async function typed(sessionId: string, args: string): Promise<string> {
  const outcome = await via().inbound.terminalCommand({ sessionId, args })
  assert.ok(outcome.outcome === 'handled', outcome.outcome)
  return outcome.result
}

/** The terminal of `from` goes to `to`, as the adapter tells it: who else has `from` open it finds only later. */
function moves(from: string, to: string): void {
  open(to)
  via().sessions.moved({ from, to, instances: ['i-1'] })
}

/** The bridge's work, and what the plugin started on the side, has run. */
async function quiet(w: World): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await w.walk(0)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/** The card the message `messageId` shows now, as text. */
function shown(messageId: string, side: FeishuSide = fakeService.side): string {
  const put = side.updates.findLast((update) => update.messageId === messageId)?.card
  const posted = side.posted.find((message) => message.messageId === messageId)?.content
  return JSON.stringify(put ?? posted)
}

/** The value of the button `text` of the card of `messageId`, as Feishu would send it back. */
function buttonOf(messageId: string, text: string, side: FeishuSide = fakeService.side): Json {
  const put = side.updates.findLast((update) => update.messageId === messageId)?.card
  const posted = side.posted.find((message) => message.messageId === messageId)?.content
  const card: Card | undefined = put ?? (posted !== undefined && 'card' in posted ? posted.card : undefined)
  const found = buttons(card ?? {}).find((button) => JSON.stringify(button['text']).includes(`"${text}"`))
  assert.ok(found, `no button ${text} on ${JSON.stringify(card)}`)
  const [behavior] = found['behaviors'] as { readonly value: Json }[]
  assert.ok(behavior)
  return behavior.value
}

function buttons(node: unknown): Record<string, unknown>[] {
  if (typeof node !== 'object' || node === null) return []
  const own = 'tag' in node && node.tag === 'button' ? [node as Record<string, unknown>] : []
  return [...own, ...Object.values(node).flatMap(buttons)]
}

/** The person presses the button `text` of the card of `messageId`; the toast it gives. */
async function press(messageId: string, text: string): Promise<string | undefined> {
  const answer = await fakeService.click({ operator: USER, messageId, value: buttonOf(messageId, text) })
  return answer?.toast?.content
}

/** The header card of the session's topic. */
function headerOf(sessionId: string): string {
  const binding = via().bindings.get(sessionId)
  assert.ok(binding, `${sessionId} has a topic`)
  return binding.rootMessageId
}

/** What was said in the topic of the header card `root`, in order, as text: cards as they show now. */
function said(root: string): string[] {
  return fakeService.side.posted.filter(({ replyTo }) => replyTo === root).map(({ messageId }) => shown(messageId))
}

/** The message ID of the latest card asking whether the topic of `root` follows. */
function asked(root: string): string {
  const card = fakeService.side.posted.findLast(
    ({ replyTo, content }) => replyTo === root && JSON.stringify(content).includes('takeover.follow'),
  )
  assert.ok(card, 'the card was sent')
  return card.messageId
}

/** The person sends `text` in the topic of `sessionId`; the message's key, and when it was routed. */
function sending(sessionId: string, text: string): { readonly key: string; readonly routed: Promise<unknown> } {
  const binding = via().bindings.get(sessionId)
  assert.ok(binding)
  const { chatId, threadId } = binding
  const key = `om_said_${text}`
  return { key, routed: fakeService.message({ sender: USER, messageId: key, chatId, threadId, text }) }
}

/** `sending`, once it was routed. */
async function send(w: World, sessionId: string, text: string): Promise<string> {
  const { key, routed } = sending(sessionId, text)
  await routed
  await quiet(w)
  return key
}

/** Past the time in which the adapter finds nobody has `from` open any more, so that the card is sent. */
async function settles(w: World, from: string): Promise<void> {
  await quiet(w)
  via().sessions.setLiveness(from, 'detached')
  await w.walk(SETTLE_MS)
  await quiet(w)
}

function syncedTo(w: World, sessionId: string): unknown {
  const db = new DatabaseSync(w.store, { readOnly: true })
  try {
    return db.prepare('SELECT last_uuid FROM sync_cursor WHERE session_id = ?').get(sessionId)?.['last_uuid']
  } finally {
    db.close()
  }
}

/** Every session with no process on it has had none for `ms`: days on the fake clock take minutes, so the store is written. */
function detachedFor(w: World, ms: number): void {
  const db = new DatabaseSync(w.store)
  try {
    db.prepare("UPDATE sessions SET detached_since = ? WHERE liveness = 'detached'").run(w.clock.now() - ms)
  } finally {
    db.close()
  }
}

test('/feishu on: a header card in the main chat, the takeover note opening a topic under it, one line in the terminal', async (t) => {
  const w = await started(t)
  open('s-1')
  assert.equal(await typed('s-1', 'status'), '飞书：没有接管，还没有话题，飞书没连上')
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  assert.equal(await typed('s-1', 'on'), '飞书：已接管，话题在你和机器人的单聊里')
  const [header, note, ...more] = fakeService.side.posted
  assert.deepEqual(more, [])
  assert.ok(header !== undefined && note !== undefined)
  assert.equal(header.chatId, fakeService.side.chatOf(USER))
  assert.equal(header.threadId, null)
  assert.match(shown(headerOf('s-1')), /已接管.*终端开着/)
  assert.match(shown(headerOf('s-1')), /my_app · s-1/)
  assert.equal(note.replyTo, header.messageId)
  assert.equal(via().bindings.get('s-1')?.threadId, note.threadId)
  assert.match(JSON.stringify(note.content), /测试都通过了/)
  assert.doesNotMatch(JSON.stringify(note.content), /目录|button/, 'the header has the rest')
  assert.deepEqual(buttonOf(header.messageId, '完整记录'), { action: 'render.record', sessionId: 's-1' })
  assert.equal(syncedTo(w, 's-1'), 'u-3', 'what was there before is not sent')
  assert.equal(await typed('s-1', 'status'), '飞书：已接管，话题已建，飞书连着')
  assert.match(await typed('s-1', 'on'), /本来就接管着/)
  assert.equal(fakeService.side.posted.length, 2, 'the topic stays one')
})

test('the takeover note has the whole latest answer, as it is written; without its Markdown when Feishu refuses that; cut where a card ends', async (t) => {
  const w = await started(t)
  const says = (text: string): void => {
    wired.history = { updates: [{ ...ANSWER, content: { role: 'assistant', text } }], lastUuid: 'u-3' }
  }
  const noteOf = async (sessionId: string): Promise<string> => {
    open(sessionId)
    await typed(sessionId, 'on')
    await quiet(w)
    const threadId = via().bindings.get(sessionId)?.threadId
    return shown(fakeService.side.posted.find((message) => message.threadId === threadId)?.messageId ?? '')
  }
  const long = `${'前面的话。'.repeat(100)}\n\n还差一件事：**要不要提交**？`
  says(long)
  assert.ok((await noteOf('s-1')).includes(JSON.stringify(long).slice(1, -1)))
  fakeService.refuse('reply', 230099)
  assert.match(await noteOf('s-2'), /&#42;&#42;要不要提交&#42;&#42;/)
  says('一行话。\n'.repeat(4000))
  assert.match(await noteOf('s-3'), /没放完，后面的点上面那张卡片的“完整记录”看/)
  // Each mark made harmless takes the room of several: it still fits the 30 KB Feishu takes.
  says('| `a_b` | **x** | [c] |\n'.repeat(900))
  fakeService.refuse('reply', 230099)
  assert.match(await noteOf('s-4'), /没放完/)
  // Refused either way, the topic comes without it.
  says('**要不要提交**？')
  fakeService.refuse('reply', 230099)
  fakeService.refuse('reply', 230099)
  assert.match(await noteOf('s-5'), /在这个话题里发消息，就是对它说话/)
})

test('/feishu off, 停止接管 and 重新接管: the header card shows the state, the topic stays the same', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  const root = headerOf('s-1')
  assert.equal(await press(root, '停止接管'), '已停止接管')
  w.clock.advance(1000)
  await quiet(w)
  assert.equal(via().takeover.get('s-1')?.enabled, false)
  assert.match(shown(root), /已停止接管.*重新接管/)
  assert.equal(await press(root, '重新接管'), '已接管')
  await quiet(w)
  assert.equal(via().takeover.get('s-1')?.enabled, true)
  assert.match(shown(root), /已接管.*停止接管/)
  assert.equal(headerOf('s-1'), root)
  w.clock.advance(1000)
  assert.equal(await press(root, '停止接管'), '已停止接管', 'pressed again within 10 s, it is no repeated click')
  await quiet(w)
  assert.equal(via().takeover.get('s-1')?.enabled, false)
  await typed('s-1', 'on')
  assert.equal(await typed('s-1', 'off'), '飞书：已停止接管')
  assert.equal(await typed('s-1', 'off'), '飞书：这个会话没有接管')
})

test('the line in the message list begins with what tells the sessions apart: no state before the name, its label last', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  const root = headerOf('s-1')
  const listed = (): string | undefined => /"summary":\{"content":"(.*?)"\}/.exec(shown(root))?.[1]
  const named = async (name: string): Promise<string | undefined> => {
    via().sessions.rename('s-1', name)
    await quiet(w)
    return listed()
  }
  assert.equal(listed(), 'my_app · s-1')
  assert.equal(await named('修登录'), '修登录')
  assert.equal(await named('doing|兜底加重试按钮-2'), '兜底加重试按钮-2|doing')
  assert.match(shown(root), /"content":"doing\|兜底加重试按钮-2"/, 'the card itself has the name as it is')
  assert.equal(await named('a|b|c'), 'b|c|a')
  assert.equal(await named('修登录|doing'), '修登录|doing', 'a label at the end stays there')
  assert.equal(await named('doing|'), 'doing|', 'a label with nothing after it is the name')
  assert.equal(await named('fix the a | b case'), 'fix the a | b case', 'a bar within words marks no label')
  await named('doing|修登录')
  await typed('s-1', 'off')
  await quiet(w)
  assert.equal(listed(), '修登录|doing（已停止接管）')
})

test('the header card follows the terminal: open, closed, not using feishu-cc', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  const root = headerOf('s-1')
  for (const [liveness, says] of [
    ['detached', /终端已关闭，发消息会在后台继续/],
    ['blocked', /没在用 feishu-cc/],
    ['attached', /终端开着"?/],
  ] as const) {
    via().sessions.setLiveness('s-1', liveness)
    await quiet(w)
    assert.match(shown(root), says)
  }
  const { length } = fakeService.side.updates
  open('s-1')
  await quiet(w)
  assert.equal(fakeService.side.updates.length, length, 'a registration that changes nothing patches nothing')
  await typed('s-1', 'off')
  for (const [liveness, says] of [
    ['detached', /已停止接管\*\* · 终端已关闭"/],
    ['blocked', /已停止接管\*\* · 终端开着，但没在用 feishu-cc"/],
  ] as const) {
    via().sessions.setLiveness('s-1', liveness)
    await quiet(w)
    assert.match(shown(root), says, 'turned off, it promises nothing of a message sent now')
  }
})

test('接管 on another card, as the session list’s: the topic is made; a session gone from the list is refused', async (t) => {
  const w = await started(t)
  open('s-1')
  const click = (sessionId: string, messageId: string) =>
    fakeService.click({ operator: USER, messageId, value: { action: 'takeover.on', sessionId } })
  assert.deepEqual(await click('s-1', 'om_list'), { toast: { type: 'success', content: '已接管' } })
  await quiet(w)
  assert.match(shown(headerOf('s-1')), /已接管/)
  assert.match((await click('gone', 'om_list_2'))?.toast?.content ?? '', /不在列表里/)
  assert.match(await typed('gone', 'on'), /还不认识这个会话/)
})

test('Feishu out of reach: the takeover is on all the same, and the topic is made once it is back', async (t) => {
  const w = await started(t)
  open('s-1')
  fakeService.next('send', new Error('no network'))
  assert.match(await typed('s-1', 'on'), /已接管，但话题暂时没建成/)
  assert.equal(via().takeover.get('s-1')?.enabled, true)
  assert.equal(via().bindings.get('s-1'), undefined)
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  await quiet(w)
  assert.match(shown(headerOf('s-1')), /已接管/)
})

test('a send that takes long does not hold the terminal: it is answered after TOPIC_WAIT_MS, the topic coming later', async (t) => {
  const w = await started(t)
  open('s-1')
  const release = fakeService.hold('send')
  const line = typed('s-1', 'on')
  await until(() => w.clock.pending(TOPIC_WAIT_MS) === 1)
  await w.walk(TOPIC_WAIT_MS)
  assert.match(await line, /暂时没建成/)
  release()
  await quiet(w)
  assert.ok(via().bindings.get('s-1'))
})

test('a header card that could not be changed is changed once Feishu is back', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  fakeService.next('patch', new Error('no network'))
  await typed('s-1', 'off')
  await quiet(w)
  assert.doesNotMatch(shown(headerOf('s-1')), /已停止接管/)
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  await quiet(w)
  assert.match(shown(headerOf('s-1')), /已停止接管/)
})

test('before pairing nothing is sent; the topic comes once the allowlist names someone', async (t) => {
  const w = await started(t, { allowlist: [] })
  open('s-1')
  assert.match(await typed('s-1', 'on'), /还没有和飞书配对/)
  await via()
    .bindings.ensure('s-1')
    .catch(() => undefined)
  assert.deepEqual(fakeService.side.posted, [])
  open('s-2')
  await typed('s-2', 'on')
  await w.reload({ allowlist: [USER] })
  await quiet(w)
  assert.ok(via().bindings.get('s-2'))
})

test('takeover.default_new: a new session is taken over as it registers, its topic made at its first turn; one turned off stays off', async (t) => {
  const w = await started(t, { defaultNew: true })
  open('s-1')
  await quiet(w)
  assert.equal(via().takeover.get('s-1')?.enabled, true)
  assert.deepEqual(fakeService.side.posted, [], 'no empty topic')
  via().sessions.setState('s-1', { state: 'busy', waitingFor: null, promptId: 'p-1' })
  await quiet(w)
  assert.match(shown(headerOf('s-1')), /已接管/)
  await typed('s-1', 'off')
  open('s-1')
  await quiet(w)
  assert.equal(via().takeover.get('s-1')?.enabled, false)
})

test('without takeover.default_new a new session is left alone', async (t) => {
  const w = await started(t)
  open('s-1')
  via().sessions.setState('s-1', { state: 'busy', waitingFor: null, promptId: 'p-1' })
  await quiet(w)
  assert.equal(via().takeover.get('s-1'), undefined)
  assert.deepEqual(fakeService.side.posted, [])
})

test('/clear sent from Feishu: the topic goes along, says so with the old conversation’s ID, and its header names the new one', async (t) => {
  const w = await started(t)
  wired.moves = true
  open('s-1')
  await typed('s-1', 'on')
  const root = headerOf('s-1')
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  await w.walk(5000)
  await send(w, 's-1', '/clear')
  const [listed] = via().delivery.listable('s-1')
  assert.ok(listed)
  via().delivery.confirm(listed.id, 'i-1', true)
  via().delivery.report(listed.id, { outcome: 'ran' })
  moves('s-1', 's-2')
  await quiet(w)
  assert.equal(headerOf('s-2'), root)
  assert.match(said(root).at(-1) ?? '', /已开始新对话.*s-1/)
  assert.match(shown(root), /已接管.*会话 ID：s-2/)
})

test('typed at the computer: the card asks; what is sent before choosing is turned away; 继续用本话题 takes the topic along', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  const root = headerOf('s-1')
  moves('s-1', 's-2')
  await quiet(w)
  assert.equal(said(root).length, 1, 'not asked before it is known who has the old conversation open')
  await settles(w, 's-1')
  const card = asked(root)
  assert.match(shown(card), /要继续跟着它吗/)
  const key = await send(w, 's-1', 'hello')
  assert.deepEqual(via().inbound.get(key)?.reason, { code: 'vetoed', text: CHOOSE_FIRST })
  moves('s-2', 's-3')
  await quiet(w)
  const value = buttonOf(card, '继续用本话题')
  assert.equal(await press(card, '继续用本话题'), '本话题已跟到新对话')
  await quiet(w)
  assert.equal(headerOf('s-3'), root, 'the conversation the terminal is on as the button is pressed')
  assert.equal(via().bindings.get('s-1'), undefined)
  assert.equal(via().takeover.get('s-3')?.enabled, true)
  assert.equal(via().takeover.get('s-1')?.enabled, false)
  assert.equal(syncedTo(w, 's-3'), 'u-3')
  assert.match(shown(root), /会话 ID：s-3/)
  const again = await fakeService.click({ operator: USER, messageId: card, value: { ...(value as object), n: 2 } })
  assert.match(again?.toast?.content ?? '', /已经处理过/)
  assert.equal(via().inbound.get(await send(w, 's-3', 'go on'))?.state, 'sent')
})

test('a card that could not be sent is tried again with the next message, which is turned away saying one comes', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  fakeService.next('reply', new Error('refused'))
  moves('s-1', 's-2')
  await settles(w, 's-1')
  const key = await send(w, 's-1', 'hello')
  assert.deepEqual(via().inbound.get(key)?.reason, { code: 'vetoed', text: CHOOSE_SOON })
  await w.walk(SETTLE_MS)
  await quiet(w)
  assert.match(shown(asked(headerOf('s-1'))), /要继续跟着它吗/)
})

test('不用: the topic stays with the old conversation, and what is sent goes there', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  const root = headerOf('s-1')
  moves('s-1', 's-2')
  await settles(w, 's-1')
  assert.equal(await press(asked(root), '不用'), '本话题仍对应原来的对话')
  await quiet(w)
  assert.equal(headerOf('s-1'), root)
  assert.equal(via().takeover.get('s-2'), undefined)
  assert.notEqual(via().inbound.get(await send(w, 's-1', 'hello'))?.state, 'rejected')
})

test('a message right after the move waits for the card and is turned away; another terminal on the old conversation, and it goes on', async (t) => {
  const w = await started(t)
  for (const [from, to, elsewhere] of [
    ['s-1', 's-2', false],
    ['s-3', 's-4', true],
  ] as const) {
    open(from)
    await typed(from, 'on')
    moves(from, to)
    await quiet(w)
    const { key, routed } = sending(from, `to ${from}`)
    await quiet(w)
    assert.equal(via().inbound.get(key)?.state, 'received')
    if (!elsewhere) via().sessions.setLiveness(from, 'detached')
    await w.walk(SETTLE_MS)
    await routed
    await quiet(w)
    assert.equal(via().inbound.get(key)?.state, elsewhere ? 'sent' : 'rejected')
    assert.equal(said(headerOf(from)).length, elsewhere ? 1 : 2)
  }
})

test('the card holds no more once the terminal is gone, is back, or its conversation has a topic of its own', async (t) => {
  const w = await started(t)
  const ends: [string, (to: string, from: string) => Promise<unknown> | undefined, RegExp][] = [
    [
      'gone',
      (to) => {
        via().sessions.setLiveness(to, 'detached')
        return undefined
      },
      /终端已经退出/,
    ],
    [
      'back',
      (to, from) => {
        moves(to, from)
        return undefined
      },
      /回到了原来的对话/,
    ],
    ['own', (to) => typed(to, 'on'), /已有自己的话题/],
    [
      'other',
      async (to) => {
        open('bound')
        await typed('bound', 'on')
        moves(to, 'bound')
      },
      /已有自己的话题/,
    ],
  ]
  for (const [name, end, says] of ends) {
    open(name)
    await typed(name, 'on')
    moves(name, `${name}-2`)
    await settles(w, name)
    const card = asked(headerOf(name))
    await end(`${name}-2`, name)
    await quiet(w)
    assert.match(shown(card), says)
    assert.doesNotMatch(shown(card), /button/)
  }
})

test('one card stands for a topic: a later move from the old conversation replaces it', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  const root = headerOf('s-1')
  moves('s-1', 's-2')
  await settles(w, 's-1')
  const first = asked(root)
  open('s-1')
  moves('s-1', 's-3')
  await settles(w, 's-1')
  assert.notEqual(asked(root), first)
  assert.match(shown(first), /看下面新的卡片/)
})

test('to a conversation with a topic of its own no card is sent, only a line naming it', async (t) => {
  const w = await started(t)
  for (const id of ['s-1', 's-2']) {
    open(id)
    await typed(id, 'on')
  }
  moves('s-1', 's-2')
  await settles(w, 's-1')
  assert.match(said(headerOf('s-1')).at(-1) ?? '', /换到了另一个会话“my_app · s-2”/)
  assert.notEqual(headerOf('s-1'), headerOf('s-2'))
})

test('with default_new, the conversation asked about gets no topic of its own before the choice; after 不用, it does', async (t) => {
  const w = await started(t, { defaultNew: true })
  open('s-1')
  await typed('s-1', 'on')
  moves('s-1', 's-2')
  await settles(w, 's-1')
  via().sessions.setState('s-2', { state: 'busy', waitingFor: null, promptId: 'p-1' })
  await quiet(w)
  assert.equal(via().bindings.get('s-2'), undefined)
  await press(asked(headerOf('s-1')), '不用')
  await quiet(w)
  assert.notEqual(headerOf('s-2'), headerOf('s-1'))
})

test('a choice outlives the plugin’s generation: its card not sent yet goes out after a reload', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  moves('s-1', 's-2')
  via().sessions.setLiveness('s-1', 'detached')
  await quiet(w)
  await w.reload({ allowlist: [USER], defaultNew: true })
  await quiet(w)
  await w.walk(SETTLE_MS)
  await quiet(w)
  assert.match(shown(asked(headerOf('s-1'))), /要继续跟着它吗/)
})

test('sessions nobody uses are forgotten: a week without a takeover, 30 days with one, which its topic is told', async (t) => {
  const w = await started(t)
  for (const id of ['plain', 'taken', 'open']) open(id)
  await typed('taken', 'on')
  const listed = () =>
    via()
      .sessions.list()
      .map(({ sessionId }) => sessionId)
  for (const id of ['plain', 'taken']) via().sessions.setLiveness(id, 'detached')
  const after = async (ms: number) => {
    detachedFor(w, ms)
    w.clock.runNow(3_600_000)
    await quiet(w)
  }
  await after(KEPT_MS - 1)
  assert.deepEqual(listed(), ['open', 'plain', 'taken'])
  await after(KEPT_MS)
  assert.deepEqual(listed(), ['open', 'taken'])
  await after(KEPT_TAKEN_MS)
  assert.deepEqual(listed(), ['open'])
  assert.equal(via().takeover.get('taken')?.enabled, false)
  assert.match(said(headerOf('taken')).at(-1) ?? '', /已自动停止接管/)
  assert.match(shown(headerOf('taken')), /已从会话列表移除/)
})

test('through the real feishu plugin at the local fake Feishu: on, the topic there, off, the header changed', async (t) => {
  const { domain, http } = await fakeFeishu(t)
  realFeishu.domain = domain
  const putSecret = t.mock.method(keychain, 'empty', () => {
    keychain.put(APP_ID, SECRET)
  })
  const w = await started(t, {}, REAL_ROOT)
  putSecret.mock.restore()
  open('s-1')
  const line = typed('s-1', 'on')
  await until(() => http.side.posted.length === 2)
  assert.match(await line, /已接管/)
  await typed('s-1', 'off')
  await until(() => {
    w.clock.advance(1000)
    return http.side.updates.length > 0
  })
  assert.match(shown(headerOf('s-1'), http.side), /已停止接管/)
})

test('the header card has the name the session is given, and keeps it as the session registers again', async (t) => {
  const w = await started(t)
  open('s-1')
  await typed('s-1', 'on')
  const root = headerOf('s-1')
  via().sessions.rename('s-1', 'test|1111')
  await quiet(w)
  assert.match(shown(root), /test\|1111/)
  assert.doesNotMatch(shown(root), /my_app · s-1/)
  open('s-1')
  await quiet(w)
  assert.match(shown(root), /test\|1111/)
})
