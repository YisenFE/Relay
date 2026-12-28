// The `inbound` plugin (spec §11, §4.4 "在哪里提示"), as the person in Feishu sees it, on the real core and the fake
// Feishu (test/chat-world.ts): attachments and messages no session can be given, the notice of each that did not run and
// its buttons, the small card and the mark of one that waits, and recalling one. The sentences themselves are
// inbound-words.test.ts's.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AdapterRequest, SessionUpdate } from '../src/host/contract.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { GRACE_MS, MARK } from '../src/plugins/inbound/notices.ts'
import { chatWorld, quiet, seen, USER } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { wired } from './fixtures/wired.ts'
import { until } from './helpers.ts'

const PICTURE = { kind: 'image', key: 'img_1', name: null } as const
const REPORT = { kind: 'file', key: 'file_1', name: '报表.xlsx' } as const
const VOICE = { kind: 'audio', key: 'file_2', name: null } as const

test('a picture and a file, with text or alone, reach the session as their paths after the text; a prompt written // loses one /', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  for (const n of [1, 2])
    w.side().resources.set(`om_user_${String(n)}/img_1`, {
      headers: { 'Content-Type': 'image/png' },
      bytes: new Uint8Array([1]),
    })
  w.side().resources.set('om_user_1/file_1', {
    headers: { 'Content-Disposition': 'attachment; filename="r.xlsx"' },
    bytes: new Uint8Array([2]),
  })
  await w.says('看看', topic, [PICTURE, REPORT])
  await w.says('', topic, [PICTURE])
  await w.says('//compact 是什么', topic)
  await w.says('/Users/a/b.txt 帮我看看', topic)
  const cache = `${w.cacheDir}/attachments`
  assert.deepEqual(
    w
      .via()
      .delivery.listable('s1')
      .map(({ kind, text }) => [kind, text]),
    [
      ['prompt', `看看\n（附件：${cache}/om_user_1/img_1.png）\n（附件 报表.xlsx：${cache}/om_user_1/file_1.xlsx）`],
      [
        'prompt',
        `（附件：${cache}/om_user_2/img_1.png）\n（我只发了附件，还没说要做什么：先看一下内容，用一句话说收到了什么，别做别的，等我下一句。）`,
      ],
      ['prompt', '/compact 是什么'],
      ['prompt', '/Users/a/b.txt 帮我看看'],
    ],
  )
})

test('what is said after a file that is still being downloaded waits for it, and runs after it', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.side().resources.set('om_user_1/img_1', { bytes: new Uint8Array([1]) })
  const arrive = fakeService.hold('download')
  const file = w.says('', topic, [PICTURE])
  await until(() => fakeService.calls('download').length === 1)
  const words = await w.says('这张图里的报错怎么修', topic)
  const texts = () =>
    w
      .via()
      .delivery.listable('s1')
      .map(({ text }) => text.slice(0, 4))
  assert.equal(w.row(words).state, 'queued')
  assert.deepEqual(texts(), [])
  arrive()
  await file
  await until(() => w.row(words).state === 'sent')
  assert.deepEqual(texts(), ['（附件：', '这张图里'])
})

test('what a slash command did is shown once the connection is back, when Feishu did not take it at first', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const key = await w.says('/compact', topic)
  // The message is settled twice, as it goes out and as it ends.
  const down = new FeishuError('transient', '连不上飞书')
  fakeService.next('reply', down, down)
  w.via().delivery.report(w.starts(key), { outcome: 'ran' })
  await until(() => fakeService.calls('reply').length === 2)
  await quiet()
  assert.equal(w.side().posted.length, 0)
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  assert.match(w.shows(await w.posted(1)).text, /已执行。\n「\/compact」/)
  await until(() => w.row(key).noticeCard !== null)
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  await quiet()
  assert.equal(w.side().posted.length, 1)
})

test('its directory taken out of security.dirs before a slash command ended, or before its result went out: what it printed does not come', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const [first, second] = [await w.says('/context', topic), await w.says('/cost', topic)]
  const down = new FeishuError('transient', '连不上飞书')
  fakeService.next('reply', down, down, down, down)
  w.via().delivery.report(w.starts(first), { outcome: 'ran', text: 'SECRET-1' })
  await quiet()
  const attempt = w.starts(second)
  await w.reload({ allowlist: [USER], dirs: [] })
  w.via().delivery.report(attempt, { outcome: 'ran', text: 'SECRET-2' })
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  await until(() => [first, second].every((key) => w.row(key).noticeCard !== null))
  assert.doesNotMatch(JSON.stringify([w.side().posted, w.side().updates]), /SECRET/)
})

test('a voice message and one with nothing to read are not run: the topic says so, with no button, and nothing is downloaded', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  await w.says('', topic, [VOICE])
  await w.says('', topic)
  const cards = [w.shows(await w.posted(1)), w.shows(await w.posted(2))]
  assert.match(cards[0]?.text ?? '', /暂不支持语音，请用输入法的语音转文字/)
  assert.match(cards[1]?.text ?? '', /暂不支持这种消息/)
  assert.deepEqual(
    cards.map(({ buttons }) => buttons.size),
    [0, 0],
  )
  assert.deepEqual(
    w.side().posted.map(({ threadId }) => threadId),
    [topic, topic],
  )
  assert.deepEqual([fakeService.calls('download'), w.via().delivery.listable('s1')], [[], []])
})

test('an attachment that cannot be downloaded: the message is not run and says so; "重新发送" downloads it again and sends it, and the notice is closed', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  fakeService.next('download', new FeishuError('transient', '连不上飞书'))
  const key = await w.says('看看', topic, [PICTURE])
  const notice = await w.posted(1)
  assert.match(w.shows(notice).text, /附件没有下载下来，这句话没有执行。请重新发送。\n「看看」/)
  await until(() => w.row(key).noticeCard === notice)
  w.side().resources.set(`${key}/img_1`, { bytes: new Uint8Array([1]) })
  const { card } = await w.presses(notice, '重新发送')
  assert.match(card?.text ?? '', /已重新发送/)
  await until(() => w.row(key).state === 'sent')
  await w.cardSays(notice, '已重新发送')
  assert.match(w.via().delivery.listable('s1')[0]?.text ?? '', /^看看\n（附件：/)
})

test('a session not taken over: "接管并发送" moves the sync progress to the transcript’s end, takes it over and sends the message', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1', { takenOver: false })
  const asked: AdapterRequest[] = []
  wired.answer = (request) => {
    if (request.op !== 'history') return undefined
    asked.push(request)
    return { history: { updates: [], lastUuid: 'uuid-end' } }
  }
  const key = await w.says('继续', topic)
  const notice = await w.posted(1)
  assert.equal(w.shows(notice).title, '没有执行')
  assert.deepEqual([...w.shows(notice).buttons.keys()], ['接管并发送'])
  const { card } = await w.presses(notice, '接管并发送')
  assert.match(card?.text ?? '', /已接管并发送/)
  await until(() => w.row(key).state === 'sent')
  assert.equal(w.via().takeover.get('s1')?.enabled, true)
  assert.deepEqual(asked, [{ op: 'history', sessionId: 's1', promptId: null }])
  assert.equal(w.via().sync.get('s1')?.lastUuid, 'uuid-end')
})

test('"接管并发送" with a transcript that cannot be read goes on all the same; on a session taken over meanwhile the message is sent, the sync progress left as it is', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1', { takenOver: false })
  wired.answer = (request) => (request.op === 'history' ? { failed: '读不到' } : undefined)
  const key = await w.says('继续', topic)
  await w.presses(await w.posted(1), '接管并发送')
  await until(() => w.row(key).state === 'sent')
  assert.equal(w.via().sync.get('s1'), undefined)

  const other = await w.session('s2', { takenOver: false })
  const asked: AdapterRequest[] = []
  wired.answer = (request) => {
    asked.push(request)
    return undefined
  }
  await w.says('再来', other)
  const notice = await w.posted(2)
  await until(() => w.row('om_user_2').noticeCard === notice)
  w.via().sync.advance('s2', 'uuid-now', null)
  w.via().takeover.set('s2', true, 'test')
  await w.presses(notice, '接管并发送')
  await until(() => w.row('om_user_2').state === 'sent')
  assert.deepEqual(
    asked.filter(({ op }) => op === 'history'),
    [],
  )
  assert.equal(w.via().sync.get('s2')?.lastUuid, 'uuid-now')
})

test('while a turn runs each slash command gets a mark and a small card with how many are before it; as each is run its card says 已发送 and the mark goes, and the cards behind it count again', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.does('s1', 'busy')
  const first = await w.says('/one', topic)
  const second = await w.says('/two', topic)
  const [one, two] = [await w.posted(1), await w.posted(2)]
  await until(() => w.side().reactions.size === 2)
  assert.deepEqual(
    [...w.side().reactions.values()].map(({ messageId, emoji }) => [messageId, emoji]),
    [
      [first, MARK],
      [second, MARK],
    ],
  )
  assert.match(w.shows(one).text, /排队中，等当前回合结束\n「\/one」/)
  assert.match(w.shows(two).text, /排队中，前面还有 1 条\n「\/two」/)
  w.does('s1', 'idle')
  const id = w.starts(first)
  const done = await w.cardSays(one, '已发送')
  assert.equal(done.buttons.size, 0)
  w.via().delivery.report(id, { outcome: 'accepted' })
  w.does('s1', 'busy')
  await w.cardSays(two, '等当前回合结束')
  await until(() => w.side().reactions.size === 1)
})

test('a message sent while Claude works goes into the terminal: held up there for a few seconds its card says so, with "立即发送", which interrupts the turn, takes nothing back, and has it run', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.does('s1', 'busy')
  const quick = await w.says('马上看到', topic)
  w.via().delivery.report(w.starts(quick), { outcome: 'accepted' })
  const key = await w.says('换个做法', topic)
  const behind = await w.says('/compact', topic)
  const id = w.starts(key)
  await w.cardSays(await w.posted(1), '「/compact」')
  await quiet()
  assert.equal(w.side().posted.length, 1, 'nothing yet of the two the terminal took')
  await w.walk(GRACE_MS)
  const card = await w.posted(2)
  assert.match(w.shows(card).text, /Claude 做完手头这一步就看到\n「换个做法」/)
  assert.deepEqual([...w.shows(card).buttons.keys()], ['立即发送'])

  w.via().sessions.setHolding('s1', 'answering')
  const cancels: unknown[] = []
  const before = wired.answer
  wired.answer = (request) => {
    if (request.op !== 'cancel') return before(request)
    cancels.push(request)
    return true
  }
  assert.match((await w.presses(card, '立即发送')).toast ?? '', /马上执行这句话/)
  assert.deepEqual(cancels, [{ op: 'cancel', sessionId: 's1', promptId: 'p-1' }])
  w.via().sessions.setState('s1', {
    state: 'idle',
    waitingFor: null,
    promptId: 'p-1',
    ended: { interrupted: true, reason: 'aborted' },
  })
  assert.equal(w.row(behind).state, 'sent', 'what waits behind it stays')
  w.via().delivery.report(id, { outcome: 'accepted' })
  const done = await w.cardSays(card, '已发送')
  assert.equal(done.buttons.size, 0)
})

test('a message the terminal has while the session waits on the person, or no turn runs, offers no "立即发送"; one Claude saw meanwhile takes no press', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.does('s1', 'busy')
  const id = w.starts(await w.says('换个做法', topic))
  await quiet()
  await w.walk(GRACE_MS)
  const card = await w.posted(1)
  const early = w.shows(card)
  w.does('s1', 'waiting', 'permission prompt')
  assert.equal((await w.cardSays(card, '会话在等你授权或批准计划，处理完它就看到')).buttons.size, 0)
  w.via().sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: null })
  assert.equal((await w.cardSays(card, '正在交给 Claude')).buttons.size, 0)
  w.does('s1', 'busy')
  await w.cardSays(card, '做完手头这一步')
  assert.ok(early.buttons.has('立即发送'))
  w.via().delivery.report(id, { outcome: 'accepted' })
  assert.match((await w.presses(card, '立即发送')).toast ?? '', /状态已经变了/)
})

test('"取消发送" on a waiting card cancels the message: the card says so, the mark goes, and no notice is posted, nor after a restart', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.does('s1', 'busy')
  const key = await w.says('/compact', topic)
  const waiting = await w.posted(1)
  await until(() => w.side().reactions.size === 1)
  const { card } = await w.presses(waiting, '取消发送')
  assert.match(card?.text ?? '', /已取消，不会执行/)
  assert.equal(w.row(key).state, 'discarded')
  await until(() => w.side().reactions.size === 0 && w.row(key).noticeCard !== null)
  await w.restart()
  await quiet()
  assert.equal(w.side().posted.length, 1)
})

test('recalling a waiting message cancels it, on its card; recalling one that was sent says that it was sent already', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.does('s1', 'busy')
  const waiting = await w.says('/compact', topic)
  const card = await w.posted(1)
  fakeService.recall(waiting)
  await w.cardSays(card, '已取消，不会执行')
  assert.equal(w.row(waiting).state, 'discarded')
  w.does('s1', 'idle')
  const sent = await w.says('已经发了', topic)
  w.starts(sent)
  fakeService.recall(sent)
  assert.match(w.shows(await w.posted(2)).text, /这句话已经发出，撤回不影响执行。\n「已经发了」/)
  assert.equal(w.side().posted[1]?.threadId, topic)
})

test('recalling a message whose attachment is still being downloaded cancels it without a word: it is not told of as one sent offline, nor after a restart', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const download = fakeService.hold('download')
  const said = w.says('发错图了', topic, [PICTURE])
  await until(() => fakeService.calls('download').length === 1)
  fakeService.recall('om_user_1')
  download()
  const key = await said
  assert.equal(w.row(key).state, 'discarded')
  await until(() => w.row(key).noticeCard !== null)
  await w.restart()
  await quiet()
  assert.equal(w.side().posted.length, 0)
})

test('a message handed out, queued again behind a /clear sent again ahead of it, and handed out once more keeps its one card and mark', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  wired.answer = ({ op }) => (op === 'classify' ? { movesSession: true } : undefined)
  w.does('s1', 'waiting', 'permission prompt')
  const clear = await w.says('/clear', topic)
  const turnedAway = await w.posted(1)
  assert.match(w.shows(turnedAway).text, /会话在等你授权或批准计划，这句话没有执行/)
  w.does('s1', 'busy')
  const key = await w.says('接着做', topic)
  await quiet()
  await w.walk(GRACE_MS)
  const card = await w.posted(2)
  await until(() => w.side().reactions.size === 1)
  await w.presses(turnedAway, '重新发送')
  await w.cardSays(card, '等前面那条换会话的命令执行')
  assert.equal(w.row(key).state, 'queued')
  await w.posted(3)
  fakeService.recall(clear)
  await w.cardSays(card, '等终端来取')
  assert.equal(w.row(key).state, 'sent')
  await until(() => w.side().reactions.size === 1)
  await quiet()
  assert.equal(w.side().posted.length, 3, 'the notice of /clear, and a card for each message')
})

test('a message to an idle session shows no card when it runs at once; one still waiting after a few seconds does', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const quick = await w.says('快', topic)
  await quiet()
  w.via().delivery.report(w.starts(quick), { outcome: 'accepted' })
  await w.says('慢', topic)
  await quiet()
  assert.equal(w.side().posted.length, 0)
  await w.walk(GRACE_MS)
  assert.match(w.shows(await w.posted(1)).text, /等终端来取/)
})

test('a session with no process open: the card says it is being resumed; past the limit the message fails, with a notice of its own and "重新发送"', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.via().sessions.setLiveness('s1', 'detached')
  const key = await w.says('醒醒', topic)
  const waiting = await w.posted(1)
  assert.match(w.shows(waiting).text, /正在后台续接会话/)
  await w.walk(120_000)
  const notice = w.shows(await w.posted(2))
  assert.match(notice.text, /两分钟内没能在后台把会话接起来/)
  assert.deepEqual([...notice.buttons.keys()], ['重新发送'])
  await w.cardSays(waiting, '没有执行')
  assert.equal(w.row(key).state, 'failed')
})

test('an interrupted turn takes the waiting messages back: each card becomes the notice, with "重新发送", and no other is posted', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.does('s1', 'busy')
  const key = await w.says('/compact', topic)
  const card = await w.posted(1)
  w.via().sessions.setState('s1', {
    state: 'idle',
    waitingFor: null,
    promptId: 'p-1',
    ended: { interrupted: true, reason: 'esc' },
  })
  const notice = await w.cardSays(card, '回合已被中断')
  assert.deepEqual([...notice.buttons.keys()], ['重新发送'])
  await until(() => w.row(key).noticeCard === card)
  assert.equal(w.side().posted.length, 1)
})

/** The fake adapter answers `/status` itself; `wired.answer` as the world set it does the rest. */
function answersStatus(): void {
  const before = wired.answer
  const facts = [
    { label: '会话 ID', value: 's1' },
    { label: '模型', value: 'opus[1m]' },
  ]
  wired.answer = (request) =>
    request.op === 'answer' && request.text === '/status'
      ? { answer: { title: '会话状态', facts, note: '数据截至 10:32' } }
      : before(request)
}

test('a command the agent answers itself is one card in the topic, busy or not, and never reaches the terminal; the same word as a prompt does', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  answersStatus()
  w.does('s1', 'busy')
  const key = await w.says('/status', topic)
  const { title, text, buttons } = w.shows(await w.posted(1))
  assert.equal(title, '会话状态')
  assert.equal(text, '**会话 ID**：s1\n**模型**：opus[1m]\n数据截至 10:32')
  assert.equal(buttons.size, 0)
  assert.equal(w.side().posted[0]?.threadId, topic)
  await until(() => w.row(key).noticeCard !== null)
  await quiet()
  assert.equal(w.side().posted.length, 1)
  assert.equal(w.side().reactions.size, 0)
  assert.deepEqual(w.via().delivery.listable('s1'), [])
  w.does('s1', 'idle')
  await w.says('//status', topic)
  assert.deepEqual(
    w
      .via()
      .delivery.listable('s1')
      .map(({ kind, text: sent }) => [kind, sent]),
    [['prompt', '/status']],
  )
})

test('a command answered with its choices has a button for each: one pressed goes to the session as the command whole, once, and the card says which', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const before = wired.answer
  const choices = ['opus', 'sonnet'].map((label) => ({ label, command: `/model ${label}` }))
  wired.answer = (request) =>
    request.op === 'answer' && request.text === '/model'
      ? { answer: { title: '切换模型', facts: [], note: '点一个就切换', choices } }
      : before(request)
  await w.says('/model', topic)
  const cardId = await w.posted(1)
  assert.deepEqual([...w.shows(cardId).buttons.keys()], ['opus', 'sonnet'])
  const { card } = await w.presses(cardId, 'opus')
  assert.equal(card?.text, '已选：/model opus')
  await until(() => w.via().delivery.listable('s1').length === 1)
  const again = await w.presses(cardId, 'sonnet')
  assert.equal(again.toast, '这张卡片已经选过了')
  assert.equal(again.card?.text, '已选：/model opus')
  await quiet()
  const sent = w.via().delivery.listable('s1')
  assert.deepEqual(
    sent.map(({ kind, text }) => [kind, text]),
    [['slash', '/model opus']],
  )
  assert.equal(w.side().reactions.size, 0, 'it is no message of Feishu’s to mark')
  w.via().takeover.set('s1', false, 'test')
  w.clock.advance(11_000)
  const late = await w.presses(cardId, 'sonnet')
  assert.match(JSON.stringify(late), /没有接管/)
})

test('an answer Feishu did not take comes once the connection is back; not when its directory was taken out of security.dirs meanwhile', async (t) => {
  for (const dirs of [['/'], []]) {
    const w = await chatWorld(t)
    const topic = await w.session('s1')
    answersStatus()
    fakeService.next('reply', new FeishuError('transient', '连不上飞书'))
    const key = await w.says('/status', topic)
    await until(() => fakeService.calls('reply').length === 1)
    await quiet()
    assert.equal(w.row(key).noticeCard, null)
    if (dirs.length === 0) await w.reload({ allowlist: [USER], dirs })
    await fakeService.connection({ state: 'connected', at: w.clock.now() })
    await until(() => w.row(key).noticeCard !== null)
    assert.equal(w.side().posted.length, dirs.length)
  }
})

test('what the same command printed before is not taken for what it prints now', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const old = (kind: string, text: string): SessionUpdate => ({
    kind,
    uuid: kind,
    promptId: 'p1',
    committed: true,
    content: { text, at: w.clock.now() - 60_000 },
  })
  wired.history = { updates: [old('command', '/effort medium'), old('command_output', '上次的')], lastUuid: null }
  w.via().delivery.report(w.starts(await w.says('/effort medium', topic)), { outcome: 'ran' })
  for (let tries = 0; tries < 4; tries += 1) {
    await quiet()
    await w.walk(500)
  }
  assert.match(w.shows(await w.posted(1)).text, /已执行。/)
})

test('a message whose terminal went away as it ran: unknown, with "重新发送" and "不发了"; its result coming late closes the notice', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const key = await w.says('做一半', topic)
  const id = w.starts(key)
  w.via().delivery.lost('instance-1')
  const notice = await w.posted(1)
  assert.equal(w.shows(notice).title, '不确定执行了没有')
  assert.deepEqual([...w.shows(notice).buttons.keys()], ['重新发送', '不发了'])
  await until(() => w.row(key).noticeCard === notice)
  w.via().delivery.report(id, { outcome: 'accepted' })
  const closed = await w.cardSays(notice, '后来查明，这句话已经执行了')
  assert.equal(closed.buttons.size, 0)
})

test('"不发了" on a message that may have run leaves it at that; a button pressed on a card the message moved on from says the state changed', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const key = await w.says('做一半', topic)
  w.starts(key)
  w.via().delivery.lost('instance-1')
  const notice = await w.posted(1)
  const value = w.shows(notice).buttons.get('重新发送') ?? null
  const { card } = await w.presses(notice, '不发了')
  assert.match(card?.text ?? '', /好，不再发送/)
  assert.equal(w.row(key).state, 'discarded')
  const answer = await fakeService.click({ operator: USER, messageId: notice, value })
  assert.equal(answer?.toast?.content, '这条消息的状态已经变了')
  assert.equal(
    (await fakeService.click({ operator: USER, messageId: notice, value: 'no key' }))?.toast?.type,
    'warning',
  )
})

test('a waiting card that missed its message starting does not say it did not run, once it is unknown whether it did', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.does('s1', 'busy')
  const key = await w.says('/compact', topic)
  const card = await w.posted(1)
  await until(() => w.side().reactions.size === 1)
  w.does('s1', 'idle')
  await quiet()
  const down = new FeishuError('transient', '连不上飞书')
  fakeService.next('patch', down)
  w.starts(key)
  await until(() => w.side().reactions.size === 0)
  await quiet()
  w.via().delivery.lost('instance-1')
  await w.cardSays(card, '不确定执行了没有')
  assert.ok(!w.shows(card).text.includes('没有执行'))
  assert.equal(w.shows(await w.posted(2)).title, '不确定执行了没有')
})

test('a command the terminal runs long is told of in the topic, with for how long', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const id = w.starts(await w.says('/compact', topic))
  w.via().delivery.stuck(id, 305_000)
  assert.match(w.shows(await w.posted(1)).text, /终端还没执行完上一条（已 5 分钟）/)
})

test('a slash command, which opens no turn, is answered in the topic with what it did: a panel in the terminal, what it printed, or that it ran; a prompt is not', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const { delivery } = w.via()
  delivery.report(w.starts(await w.says('/cost', topic)), { outcome: 'dialog' })
  assert.match(w.shows(await w.posted(1)).text, /在终端里打开了一个界面，只能到电脑上操作.*\n「\/cost」/)
  const printed = `\u001B[1m用了 20k\u001B[0m\n${'长'.repeat(3000)}`
  delivery.report(w.starts(await w.says('/context', topic)), { outcome: 'ran', text: printed })
  assert.match(w.shows(await w.posted(2)).text, /「\/context」\n```\n用了 20k\n长+\n…（后面还有，到终端里看）/)
  delivery.report(w.starts(await w.says('/compact', topic)), { outcome: 'ran' })
  assert.match(w.shows(await w.posted(3)).text, /已执行。\n「\/compact」/)
  delivery.report(w.starts(await w.says('继续', topic)), { outcome: 'accepted' })
  await quiet()
  w.via().inbound.replayNotices()
  await quiet()
  assert.equal(w.side().posted.length, 3)
  assert.deepEqual(new Set(w.side().posted.map(({ threadId }) => threadId)), new Set([topic]))
})

test('a slash command that says nothing of what it did is shown with what the transcript has of it, and not at all when it opened a turn', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  const { delivery } = w.via()
  const update = (kind: string, promptId: string, text: string): SessionUpdate => ({
    kind,
    uuid: `${promptId}-${kind}`,
    promptId,
    committed: true,
    content: { text },
  })
  const updates = [
    update('command', 'p1', '/effort medium'),
    update('command_output', 'p1', 'Set effort level to medium'),
    update('message_chunk', 'p2', '/code-review 1'),
  ]
  // The transcript has them only at the second look.
  wired.history = { updates: [], lastUuid: null }
  delivery.report(w.starts(await w.says('/code-review 1', topic)), { outcome: 'ran' })
  delivery.report(w.starts(await w.says('/effort  medium', topic)), { outcome: 'ran' })
  await quiet()
  wired.history = { updates, lastUuid: null }
  await w.walk(500)
  assert.equal(w.shows(await w.posted(1)).text, '「/effort medium」\nSet effort level to medium')
  await quiet()
  assert.equal(w.side().posted.length, 1)
})

test('a text command of the main chat that failed is told of there', async (t) => {
  const w = await chatWorld(t)
  fakeService.refuse('send', 230001)
  await w.says('/list', null)
  const notice = await w.posted(1)
  assert.match(w.shows(notice).text, /这个命令执行时出错了/)
  assert.equal(w.side().posted[0]?.threadId, null)
})

test('a notice Feishu did not take is posted once the connection is back; one posted is not posted again', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1', { takenOver: false })
  // The message is settled twice, as it comes and as it is turned away.
  const down = new FeishuError('transient', '连不上飞书')
  fakeService.next('reply', down, down)
  const key = await w.says('在吗', topic)
  await until(() => fakeService.calls('reply').length === 2)
  await quiet()
  assert.equal(w.side().posted.length, 0)
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  const notice = await w.posted(1)
  await until(() => w.row(key).noticeCard === notice)
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  await quiet()
  assert.equal(w.side().posted.length, 1)
})

test('after a restart the card of a message that still waits is closed once it runs, and a mark Feishu refuses stops nothing', async (t) => {
  const w = await chatWorld(t)
  const topic = await w.session('s1')
  w.does('s1', 'busy')
  fakeService.refuse('react', 231001)
  const key = await w.says('/compact', topic)
  const card = await w.posted(1)
  await until(() => fakeService.calls('react').length === 1)
  await quiet()
  await w.restart()
  w.via().sessions.setLiveness('s1', 'attached')
  w.does('s1', 'idle')
  w.starts(key)
  await w.cardSays(card, '已发送')
  assert.equal(w.side().posted.length, 1)
})

test('with nobody paired nothing is sent', async (t) => {
  const w = await chatWorld(t, { paired: false })
  await w.session('s1')
  await w.says('你好', null)
  await quiet()
  assert.deepEqual(w.side().posted, [])
  assert.equal(seen({ body: { elements: [] } }).text, '')
})
