// The `main-chat` plugin (spec §15.3) as the person in the one-to-one chat sees it, on the real core and the fake
// Feishu (test/chat-world.ts): its commands, the selector of any other message, and the notices of the host.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLICK_REPEAT_MS } from '../src/core/inbound.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { PAGE, stateOf, statusCard } from '../src/plugins/main-chat/cards.ts'
import { CHOOSE_FIRST, SETTLE_MS } from '../src/plugins/takeover/follow.ts'
import { chatWorld, linkTo, quiet, registration, seen, USER } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { wired } from './fixtures/wired.ts'
import { logLines, until } from './helpers.ts'

const DAY_MS = 86_400_000

test('/list shows each session on a line: "接管" for one not taken over; for one that is, the way straight into its topic, and "停止接管"', async (t) => {
  const w = await chatWorld(t)
  await w.session('s1', { name: '修登录' })
  await w.session('s2', { name: '写文档', takenOver: false })
  w.does('s1', 'busy')
  await w.says('/list', null)
  const { title, text, buttons } = w.shows(await w.posted(1))
  assert.equal(title, '会话')
  assert.match(text, /\*\*修登录\*\*（接管中）\nproject · s1 · 正在执行/)
  assert.match(text, /\*\*写文档\*\*\nproject · s2 · 开着/)
  assert.deepEqual(buttons.get('接管'), { action: 'takeover.on', sessionId: 's2' })
  assert.deepEqual(buttons.get('停止接管'), { action: 'takeover.off', sessionId: 's1' })
  assert.equal(buttons.get('查看话题'), linkTo('s1'))
})

test('/list with no session says how to get one; with many it shows them a page at a time, those open first, then those used last', async (t) => {
  const w = await chatWorld(t)
  await w.says('/list', null)
  assert.match(w.shows(await w.posted(1)).text, /还没有会话/)
  for (let i = 0; i < 2 * PAGE + 1; i += 1) {
    w.via().sessions.upsert(registration(`n-${String(i)}`, `第${String(i)}个`))
    await w.walk(1)
  }
  w.via().sessions.setLiveness('n-0', 'attached')
  await w.says('/list', null)
  const list = await w.posted(2)
  const names = (): string[] => w.shows(list).text.match(/第\d+个/g) ?? []
  assert.deepEqual(names(), ['第0个', '第10个', '第9个', '第8个', '第7个'])
  assert.match(w.shows(list).text, /第 1 页，共 3 页，11 个会话/)
  assert.equal(w.shows(list).buttons.has('上一页'), false)
  await w.turns(list, '下一页')
  assert.deepEqual(names(), ['第6个', '第5个', '第4个', '第3个', '第2个'])
  await w.walk(1)
  await w.turns(list, '下一页')
  assert.deepEqual(names(), ['第1个'])
  assert.equal(w.shows(list).buttons.has('下一页'), false)
  await w.walk(1)
  await w.turns(list, '上一页')
  await w.walk(1)
  await w.turns(list, '下一页')
  assert.deepEqual(names(), ['第1个'], 'pressed again within 10 s, the button of a page drawn anew works')
})

test('"查看话题" of a session taken over whose topic is not there makes it; on a list of before there was a link, it brings the link', async (t) => {
  const w = await chatWorld(t)
  w.via().sessions.upsert(registration('s1', '修登录'))
  w.via().takeover.set('s1', true, 'test')
  await w.says('/list', null)
  const list = await w.posted(1)
  assert.match((await w.presses(list, '查看话题')).toast ?? '', /正在建它的话题/)
  await until(() => w.shows(list).buttons.get('查看话题') === linkTo('s1'))
  const click = { operator: USER, messageId: list }
  const again = await fakeService.click({ ...click, value: { action: 'main-chat.topic', sessionId: 's1' } })
  assert.match(again?.toast?.content ?? '', /再点一次“查看话题”/)
  assert.equal(seen(again?.card?.data).buttons.get('查看话题'), linkTo('s1'))
  const gone = await fakeService.click({ ...click, value: { action: 'main-chat.topic', sessionId: 'gone' } })
  assert.equal(gone?.toast?.content, '这条消息的状态已经变了')
})

test('the topic of a session on the second page is made: the list stays on that page', async (t) => {
  const w = await chatWorld(t)
  for (let i = 0; i <= PAGE; i += 1) {
    w.via().sessions.upsert(registration(`n-${String(i)}`, `第${String(i)}个`))
    w.via().takeover.set(`n-${String(i)}`, true, 'test')
    await w.walk(1)
  }
  await w.says('/list', null)
  const list = await w.posted(1)
  await w.turns(list, '下一页')
  await w.presses(list, '查看话题')
  await until(() => w.shows(list).buttons.get('查看话题') === linkTo('n-0'))
  assert.match(w.shows(list).text, /第 2 页，共 2 页/)
})

test('two sessions of one directory with a long name, neither given one: the start of the ID tells them apart', async (t) => {
  const w = await chatWorld(t)
  for (const id of ['aaaaaaaa-1', 'bbbbbbbb-2'])
    w.via().sessions.upsert({ ...registration(id), cwd: '/work/a-worktree-whose-name-says-all-that-is-done-in-it' })
  await w.says('/list', null)
  const { text } = w.shows(await w.posted(1))
  assert.match(text, /a-worktree-whose-name-says-all-… · aaaaaaaa/)
  assert.match(text, /· bbbbbbbb/)
})

test('/status says the bridge runs, the sessions and the plugins; /help says what can be done', async (t) => {
  const w = await chatWorld(t)
  await w.session('s1')
  await w.says('/status', null)
  const { title, text } = w.shows(await w.posted(1))
  assert.equal(title, '状态')
  assert.match(text, /桥接程序在运行/)
  assert.match(text, /会话：1 个，接管中 1 个/)
  assert.match(text, /插件：都正常/)
  await w.says('/help', null)
  assert.match(w.shows(await w.posted(2)).text, /\/list：列出电脑上的会话/)
})

test('/status names each plugin that does not run as it should, with why, and the latest five problems', () => {
  const plugin = { version: '1', reason: null, held: null, report: null }
  const { text } = seen(
    statusCard(
      {
        bridge: { version: '1', pid: 1, startedAt: '2026-01-01T00:00:00.000Z', stalled: null },
        plugins: [
          { ...plugin, name: 'core', state: 'active' },
          { ...plugin, name: 'feishu', state: 'failed', reason: '读不到密钥' },
          { ...plugin, name: 'render', state: 'disabled' },
        ],
        problems: [1, 2, 3, 4, 5, 6].map((n) => ({
          time: '2026-01-01T00:00:00.000Z',
          event: 'x',
          message: `问题${String(n)}`,
        })),
      },
      [],
    ),
  )
  assert.match(text, /飞书：连接情况未知/)
  assert.match(text, /插件：\nfeishu：启动失败（读不到密钥）\nrender：已停用/)
  assert.ok(!text.includes('问题1') && text.includes('问题2') && text.includes('问题6'))
})

test('what a session is doing, or why it cannot be reached, in words', () => {
  const told = (['attached', 'detached', 'blocked', null] as const).map((liveness) =>
    stateOf({ liveness, state: null }),
  )
  assert.deepEqual(told, ['开着', '终端已关，发消息会在后台接上', '开着的终端没在用 feishu-cc', '还不知道状态'])
  assert.equal(stateOf({ liveness: 'attached', state: 'waiting' }), '在等你操作')
})

test('any other text waits on a selector of the sessions taken over; the one picked gets it, and the card says so', async (t) => {
  const w = await chatWorld(t)
  await w.session('s1', { name: '修登录' })
  await w.session('s2', { name: '写文档', takenOver: false })
  const key = await w.says('帮我看看', null)
  const selector = await w.posted(1)
  const shown = w.shows(selector)
  assert.equal(shown.title, '发给哪个会话？')
  assert.deepEqual([...shown.buttons.keys()], ['发给它', '新建会话', '刷新'])
  assert.match(shown.text, /\*\*修登录\*\*\nproject · s1 · 开着/)
  await until(() => w.row(key).noticeCard === selector)
  const { card } = await w.presses(selector, '发给它')
  assert.match(card?.text ?? '', /已发给“修登录”，回复在它的话题里。\n「帮我看看」/)
  assert.equal(card?.buttons.get('去它的话题'), linkTo('s1'))
  await until(() => w.row(key).state === 'sent')
  assert.equal(w.row(key).sessionId, 's1')
  await w.walk(CLICK_REPEAT_MS)
  assert.equal((await w.presses(selector, '发给它')).toast, '这条消息的状态已经变了')
})

test('with no session taken over the selector says to take one over; "刷新" shows it once it is', async (t) => {
  const w = await chatWorld(t)
  await w.says('帮我看看', null)
  const selector = await w.posted(1)
  assert.match(w.shows(selector).text, /还没有接管中的会话。点“新建会话”开一个，或者发 \/list 接管一个/)
  await w.session('s1', { name: '修登录' })
  const { card } = await w.presses(selector, '刷新')
  assert.deepEqual([...(card?.buttons.keys() ?? [])], ['发给它', '新建会话', '刷新'])
})

test('a session picked whose topic cannot be made: the message still waits, and the selector comes back saying so', async (t) => {
  const w = await chatWorld(t)
  w.via().sessions.upsert(registration('s1', '修登录'))
  w.via().sessions.setLiveness('s1', 'attached')
  w.via().takeover.set('s1', true, 'test')
  const key = await w.says('帮我看看', null)
  const selector = await w.posted(1)
  wired.making = () => undefined
  await w.presses(selector, '发给它')
  await w.cardSays(selector, '没能打开这个会话的话题')
  assert.equal(w.row(key).state, 'awaiting_pick')
  assert.ok(w.shows(selector).buttons.has('发给它'))
})

test('a selector nobody uses closes after 24 hours, one whose message is recalled at once', async (t) => {
  const w = await chatWorld(t)
  await w.session('s1', { name: '修登录' })
  const recalled = await w.says('撤回我', null)
  const first = await w.posted(1)
  await until(() => w.row(recalled).noticeCard === first)
  fakeService.recall(recalled)
  await w.cardSays(first, '消息已撤回，不会执行')
  const late = await w.says('忘了选', null)
  const second = await w.posted(2)
  await until(() => w.row(late).noticeCard === second)
  await w.walk(DAY_MS)
  await w.cardSays(second, '已过期')
  assert.equal(w.side().posted.length, 2)
})

test('a message recalled while its selector is being posted: the selector is closed as it lands', async (t) => {
  const w = await chatWorld(t)
  const post = fakeService.hold('send')
  const key = await w.says('撤回我', null)
  await until(() => fakeService.calls('send').length === 1)
  fakeService.recall(key)
  post()
  await w.cardSays(await w.posted(1), '消息已撤回，不会执行')
  assert.equal(w.side().posted.length, 1)
})

test('"查看话题" whose topic cannot be made is logged, and the list stays', async (t) => {
  const w = await chatWorld(t)
  w.via().sessions.upsert(registration('s1'))
  w.via().takeover.set('s1', true, 'test')
  await w.says('/list', null)
  const list = await w.posted(1)
  wired.making = () => undefined
  await w.presses(list, '查看话题')
  await until(() => logLines(w.logFile).some(({ event }) => event === 'topic.not-made'))
  assert.equal(w.side().updates.length, 0)
})

test('many sessions taken over: the selector has pages too; one picked from the second gets the message, and the way to its topic once that is made', async (t) => {
  const w = await chatWorld(t)
  for (let i = 0; i <= PAGE; i += 1) {
    w.via().sessions.upsert(registration(`n-${String(i)}`, `第${String(i)}个`))
    w.via().sessions.setLiveness(`n-${String(i)}`, 'attached')
    w.via().takeover.set(`n-${String(i)}`, true, 'test')
    await w.walk(1)
  }
  const key = await w.says('帮我看看', null)
  const selector = await w.posted(1)
  assert.match(w.shows(selector).text, /第 1 页，共 2 页，6 个会话/)
  const second = await w.turns(selector, '下一页')
  assert.match(second.text, /「帮我看看」\n\*\*第0个/)
  const picked = await w.turns(selector, '发给它')
  assert.match(picked.text, /已发给“第0个”/)
  assert.equal(picked.buttons.size, 0, 'it has no topic yet')
  await until(() => w.shows(selector).buttons.get('去它的话题') === linkTo('n-0'))
  assert.equal(w.row(key).sessionId, 'n-0')
})

test('a voice message in the main chat is told it is not supported, with nothing to pick', async (t) => {
  const w = await chatWorld(t)
  await w.session('s1')
  await w.says('', null, [{ kind: 'audio', key: 'file_1', name: null }])
  const card = w.shows(await w.posted(1))
  assert.match(card.text, /暂不支持语音/)
  assert.equal(card.buttons.size, 0)
})

test('a selector Feishu did not take is posted at the next start', async (t) => {
  const w = await chatWorld(t)
  const down = new FeishuError('transient', '连不上飞书')
  fakeService.next('send', down, down)
  await w.says('帮我看看', null)
  await until(() => fakeService.calls('send').length > 0)
  await quiet()
  await w.restart()
  await until(() => w.side().posted.length === 1)
})

test('a notice of the host Feishu did not take is sent when it is raised again', async (t) => {
  const w = await chatWorld(t)
  fakeService.next('send', new FeishuError('transient', '连不上飞书'))
  await w.reload({ allowlist: [USER], power: false })
  await until(() => fakeService.calls('send').length === 1)
  await quiet()
  await w.reload({ allowlist: [USER] })
  await w.reload({ allowlist: [USER], power: false })
  assert.match(w.shows(await w.posted(1)).text, /power/)
})

test('a notice of the host is sent to the main chat, the same one not again within the hour', async (t) => {
  const w = await chatWorld(t)
  await w.reload({ allowlist: [USER], power: false })
  const card = w.shows(await w.posted(1))
  assert.equal(card.title, 'feishu-cc 提示')
  assert.match(card.text, /power/)
  await w.reload({ allowlist: [USER] })
  await w.reload({ allowlist: [USER], power: false })
  await quiet()
  assert.equal(w.side().posted.length, 1)
})

test('with the takeover plugin: "接管" in /list takes the session over and makes its topic; what is said there before choosing whether the topic follows its terminal has one notice, that plugin’s sentence', async (t) => {
  const w = await chatWorld(t, { takeover: true })
  wired.history = { updates: [], lastUuid: 'u-1' }
  const open = (sessionId: string) => {
    w.via().sessions.upsert(registration(sessionId, sessionId))
    w.via().sessions.setLiveness(sessionId, 'attached')
  }
  open('s1')
  await w.says('/list', null)
  await w.presses(await w.posted(1), '接管')
  await until(() => w.via().bindings.get('s1') !== undefined && w.via().takeover.get('s1')?.enabled === true)
  const topic = w.via().bindings.get('s1')?.threadId
  assert.ok(topic !== undefined)
  open('s2')
  w.via().sessions.moved({ from: 's1', to: 's2', instances: ['i-1'] })
  await quiet()
  w.via().sessions.setLiveness('s1', 'detached')
  await w.walk(SETTLE_MS)
  const inTopic = () => w.side().posted.filter(({ threadId }) => threadId === topic)
  await until(() =>
    inTopic().some(({ messageId, content }) => 'card' in content && w.shows(messageId).buttons.size === 2),
  )
  const before = inTopic().length
  const key = await w.says('接着做', topic)
  await until(() => w.row(key).noticeCard !== null)
  await quiet()
  assert.equal(inTopic().length, before + 1)
  assert.match(w.shows(w.row(key).noticeCard ?? '').text, new RegExp(`${CHOOSE_FIRST}。\\n「接着做」`))
})
