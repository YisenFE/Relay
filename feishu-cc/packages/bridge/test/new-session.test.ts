// The `new-session` plugin (spec §15.1) as the person in the one-to-one chat sees it, on the real core, with `inbound`
// and `main-chat` beside it, a fake agent adapter and the fake Feishu (test/chat-world.ts): the form, from `/new` and
// from the session selector, what is wrong with one submitted, and what its card says until the session is there.

import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { FactoryInput } from '../src/host/contract.ts'
import { directories, directoryOf, LISTED } from '../src/plugins/new-session/form.ts'
import { plugin as shipped } from '../src/plugins/new-session/index.ts'
import { INPUT_LIMIT } from '../src/ui/card.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { CHAT, chatWorld, linkTo, quiet, registration, USER } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { WIRED_AGENT, wired } from './fixtures/wired.ts'
import { defaultConfig, logLines, scratch, until } from './helpers.ts'

const PLUGIN = fileURLToPath(new URL('fixtures/new-session-plugins/new-session', import.meta.url))

/** The chat with the plugin, `work` configured and a session's directory `used` lately, both there. */
async function newWorld(t: TestContext, { takeover = false } = {}) {
  const home = scratch(t, '')
  const [work, used] = [join(home, 'work'), join(home, 'used')]
  mkdirSync(work)
  mkdirSync(used)
  const w = await chatWorld(t, { takeover, beside: [PLUGIN], newDirs: [work] })
  w.via().sessions.upsert({ ...registration('old'), cwd: used })
  /** The session the adapter was asked for last registers, as Claude Code's mod does. */
  const registers = (sessionId: string) => {
    const launch = wired.launches.at(-1)
    assert.ok(launch)
    const { name, cwd } = launch
    w.via().sessions.upsert({ ...registration(sessionId, name), cwd, ticket: `job-${name}` })
    w.via().sessions.setLiveness(sessionId, 'attached')
  }
  return { ...w, home, work, used, registers }
}

test('/new shows a form: the configured directories, then those used lately; submitted, the session opens there, the card says so, and the first message goes to it', async (t) => {
  const w = await newWorld(t)
  await w.says('/new 修登录', null)
  const card = await w.posted(1)
  const { title, fields } = w.shows(card)
  assert.equal(title, '新建会话')
  assert.deepEqual(fields.get('dir'), { value: w.work, options: [w.work, w.used] })
  assert.equal(fields.get('text')?.value, '修登录')
  const { toast } = await w.presses(card, '开始', { dir: w.used, path: '', text: '修登录\n先看测试' })
  assert.equal(toast, '正在开新会话')
  await w.cardSays(card, '正在开新会话，开好就发送')
  assert.deepEqual(
    wired.launches.map(({ cwd }) => cwd),
    [w.used],
  )
  w.registers('s1')
  const key = `spawn:${card}`
  await until(() => w.row(key).state === 'sent')
  assert.equal(w.row(key).sessionId, 's1')
  assert.equal(w.row(key).sendText, '修登录\n先看测试')
  assert.equal(w.via().takeover.get('s1')?.enabled, true)
  w.via().delivery.report(w.starts(key), { outcome: 'accepted' })
  await w.cardSays(card, '新会话开好了，回复在它的话题里')
  assert.deepEqual([...w.shows(card).buttons], [['去它的话题', linkTo('s1')]])
})

test('a form with no directory, one that is not there, a relative one or no words comes back saying so, as it was filled in; corrected at once, it goes', async (t) => {
  const w = await newWorld(t)
  await w.says('/new', null)
  const card = await w.posted(1)
  const cases: [Readonly<Record<string, string>>, RegExp][] = [
    [{ text: '你好' }, /还没有选目录/],
    [{ dir: w.work, path: '/no/such/dir', text: '你好' }, /电脑上找不到这个目录：\/no\/such\/dir/],
    [{ dir: w.work, path: 'work', text: '你好' }, /以 \/ 或 ~\/ 开头：work/],
    [{ dir: w.used, path: '', text: '  ' }, /还没有写第一句话/],
  ]
  for (const [form, says] of cases) {
    const back = await w.turns(card, '开始', form)
    assert.match(back.text, says)
    assert.equal(back.fields.get('path')?.value, form['path'] ?? '')
    assert.equal(back.fields.get('dir')?.value, form['dir'] ?? '')
    assert.equal(back.fields.get('text')?.value, form['text']?.trim())
  }
  assert.deepEqual(wired.launches, [])
  await w.presses(card, '开始', { dir: w.used, path: w.work, text: '你好' })
  await until(() => wired.launches.length === 1)
  const cwds = wired.launches.map(({ cwd }) => cwd)
  assert.deepEqual(cwds, [w.work], 'a typed directory goes before a chosen one')
})

test('"新建会话" on the selector puts the form in its place, the message written in; its session gets that very message, and "改选已有的会话" goes back', async (t) => {
  const w = await newWorld(t)
  const key = await w.says('帮我看看这张图', null, [{ kind: 'image', key: 'img_1', name: null }])
  const card = await w.posted(1)
  w.side().resources.set(`${key}/img_1`, { bytes: new Uint8Array([1]) })
  assert.equal((await w.turns(card, '新建会话')).fields.get('text')?.value, '帮我看看这张图')
  await w.walk(1)
  assert.equal((await w.turns(card, '改选已有的会话')).title, '发给哪个会话？')
  await w.turns(card, '新建会话')
  await w.presses(card, '开始', { dir: w.work, path: '', text: '看看这张图' })
  await w.cardSays(card, '正在开新会话')
  w.registers('s1')
  await until(() => w.row(key).state === 'sent')
  assert.match(w.row(key).sendText ?? '', /^看看这张图\n（附件：.*img_1/)
})

test('a picture sent without a word opens a session by itself: the form asks for no words', async (t) => {
  const w = await newWorld(t)
  const key = await w.says('', null, [{ kind: 'image', key: 'img_1', name: null }])
  w.side().resources.set(`${key}/img_1`, { bytes: new Uint8Array([1]) })
  const card = await w.posted(1)
  await w.turns(card, '新建会话')
  await w.presses(card, '开始', { dir: w.work, path: '', text: '' })
  await w.cardSays(card, '正在开新会话')
  w.registers('s1')
  await until(() => w.row(key).state === 'sent')
  assert.match(w.row(key).sendText ?? '', /^（附件：.*img_1/)
})

/** A form submitted with `text`, the session opening. */
async function opening(t: TestContext, text = '你好') {
  const w = await newWorld(t, { takeover: true })
  await w.says('/new', null)
  const card = await w.posted(1)
  await w.presses(card, '开始', { dir: w.work, path: '', text })
  await w.cardSays(card, '正在开新会话')
  const key = `spawn:${card}`
  const main = (): string[] =>
    w
      .side()
      .posted.filter(({ threadId }) => threadId === null)
      .map(({ messageId }) => messageId)
  return { w, card, key, main }
}

test('with the takeover plugin: the form’s card becomes the header card of the new session, its topic under it, and nothing is written on it after', async (t) => {
  const { w, card, key, main } = await opening(t, '修登录\n先看测试')
  w.registers('s1')
  await until(() => w.row(key).state === 'sent')
  w.starts(key)
  await quiet()
  assert.equal(w.via().bindings.get('s1')?.rootMessageId, card)
  assert.equal(w.via().bindings.get('s1')?.chatId, CHAT)
  assert.deepEqual(main(), [card], 'no other card')
  const { text, buttons } = w.shows(card)
  assert.match(text, /^\*\*已接管/)
  assert.deepEqual([...buttons.keys()], ['中断', '完整记录', '停止接管'])
  assert.match(w.shows(await w.posted(2)).text, /\*\*第一句话\*\*\n修登录 先看测试/)
  assert.equal(w.side().posted.length, 2)
})

test('the form’s card Feishu refuses to change: a new header card is sent, and the form’s says where the session is', async (t) => {
  const { w, card, key, main } = await opening(t)
  fakeService.refuse('patch', 230031)
  w.registers('s1')
  await until(() => w.row(key).state === 'sent')
  w.via().delivery.report(w.starts(key), { outcome: 'accepted' })
  const { buttons } = await w.cardSays(card, '新会话开好了，回复在它的话题里')
  const topic = w.via().bindings.get('s1')
  assert.ok(topic !== undefined && topic.rootMessageId !== card)
  assert.deepEqual(main(), [card, topic.rootMessageId])
  const link = buttons.get('去它的话题')
  assert.ok(typeof link === 'string' && link.endsWith(`open_thread_id=${topic.threadId}`))
})

test('"取消发送" as the topic is being made: the card is still the header card in the end, and the message does not run', async (t) => {
  const { w, card, key, main } = await opening(t)
  const discard = w.shows(card).buttons.get('取消发送')
  assert.ok(discard !== undefined)
  const release = fakeService.hold('reply')
  w.registers('s1')
  await until(() => fakeService.calls('reply').length === 1)
  await fakeService.click({ operator: USER, messageId: card, value: discard })
  await quiet()
  release()
  await until(() => w.via().bindings.get('s1') !== undefined)
  await quiet()
  assert.equal(w.row(key).state, 'discarded')
  assert.match(w.shows(card).text, /^\*\*已接管/)
  assert.deepEqual(main(), [card])
})

test('the first message that did not run as the topic was being made: the form’s card is the header card, and the topic says so, with "重新发送"; once, a restart or not', async (t) => {
  const { w, card, key } = await opening(t)
  await w.walk(115_000)
  const release = fakeService.hold('reply')
  w.registers('s1')
  await until(() => fakeService.calls('reply').length === 1)
  await w.walk(6_000)
  await w.cardSays(card, '没有执行')
  release()
  await until(() => w.via().bindings.get('s1') !== undefined)
  await quiet()
  await until(() => w.side().posted.length === 3)
  await quiet()
  assert.match(w.shows(card).text, /^\*\*已接管/)
  const told = String(w.side().posted[2]?.messageId)
  assert.match(w.shows(told).text, /没有执行/)
  assert.equal(w.row(key).noticeCard, told)
  await w.restart()
  await quiet()
  assert.equal(w.side().posted.length, 3)
  w.via().sessions.setLiveness('s1', 'attached')
  await w.presses(told, '重新发送')
  await until(() => w.row(key).state === 'sent')
  assert.equal(w.row(key).sessionId, 's1')
  assert.equal(wired.launches.length, 1, 'to the session that is there')
})

test('the bridge gone as the header card took the place of what it said: told in the topic at the next start', async (t) => {
  const { w, card, key } = await opening(t)
  w.registers('s1')
  await until(() => w.row(key).state === 'sent')
  await quiet()
  const before = w.side().posted.length
  const db = new DatabaseSync(w.store)
  db.exec(
    `UPDATE inbound SET state = 'failed', reason = '{"code":"timed-out","waitingFor":"spawn"}', notice_card = '${card}'`,
  )
  db.prepare(`INSERT OR REPLACE INTO plugin_kv (plugin, key, value, updated_at) VALUES ('inbound', ?, ?, 0)`).run(
    `card:${key}`,
    JSON.stringify({ cardId: card, state: 'failed', attempt: w.row(key).attempt, line: null, reactionId: null }),
  )
  db.close()
  await w.restart()
  await until(() => w.side().posted.length === before + 1)
  assert.match(w.shows(String(w.side().posted.at(-1)?.messageId)).text, /没有执行/)
  assert.match(w.shows(card).text, /^\*\*已接管/)
})

test('a message of the main chat taken back as its session’s topic is being made, its mark slow to go: the header card stays', async (t) => {
  const w = await newWorld(t, { takeover: true })
  await w.says('帮我修', null)
  const card = await w.posted(1)
  await w.turns(card, '新建会话')
  await w.presses(card, '开始', { dir: w.work, path: '', text: '帮我修' })
  await w.cardSays(card, '正在开新会话')
  await until(() => w.shows(card).buttons.has('取消发送'))
  const discard = w.shows(card).buttons.get('取消发送')
  assert.ok(discard !== undefined)
  await quiet()
  const [release, free] = [fakeService.hold('reply'), fakeService.hold('unreact')]
  w.registers('s1')
  await until(() => fakeService.calls('reply').length === 1)
  await fakeService.click({ operator: USER, messageId: card, value: discard })
  await until(() => fakeService.calls('unreact').length === 1)
  release()
  await until(() => w.via().bindings.get('s1') !== undefined)
  await quiet()
  free()
  await quiet()
  assert.match(w.shows(card).text, /^\*\*已接管/)
})

test('the mark Feishu is slow to put on a message of the main chat, whose session’s topic is made meanwhile, is taken off', async (t) => {
  const w = await newWorld(t, { takeover: true })
  await w.says('帮我修', null)
  const card = await w.posted(1)
  await w.turns(card, '新建会话')
  const put = fakeService.hold('react')
  await w.presses(card, '开始', { dir: w.work, path: '', text: '帮我修' })
  await until(() => fakeService.calls('react').length === 1)
  w.registers('s1')
  await until(() => w.via().bindings.get('s1') !== undefined)
  await quiet()
  put()
  await until(() => fakeService.calls('unreact').length === 1)
  await quiet()
  assert.equal(fakeService.side.reactions.size, 0)
})

test('"取消发送" pressed on a card that has become the header: only a toast, the card stays', async (t) => {
  const { w, card, key } = await opening(t)
  const discard = w.shows(card).buttons.get('取消发送')
  assert.ok(discard !== undefined)
  w.registers('s1')
  await until(() => w.row(key).state === 'sent')
  const answer = await fakeService.click({ operator: USER, messageId: card, value: discard })
  assert.equal(answer?.card, undefined)
  await quiet()
  assert.match(w.shows(card).text, /^\*\*已接管/)
})

test('the topic that cannot be made: the form’s card says so, and "重新发送" makes it there', async (t) => {
  const { w, card, key, main } = await opening(t)
  fakeService.next('reply', new FeishuError('transient', '连不上飞书'))
  w.registers('s1')
  await w.cardSays(card, '没有执行')
  assert.equal(w.row(key).state, 'failed')
  await w.presses(card, '重新发送')
  await until(() => w.via().bindings.get('s1') !== undefined && w.row(key).state === 'sent')
  await quiet()
  assert.deepEqual(main(), [card])
  assert.match(w.shows(card).text, /^\*\*已接管/)
})

test('the bridge gone between the header card and its topic: started again, it goes on on the same card, and the opening note goes under the uuid Feishu knows it by', async (t) => {
  const { w, card, key, main } = await opening(t)
  w.registers('s1')
  await until(() => w.row(key).state === 'sent')
  // As a crash leaves it: the note sent, and nothing of the topic written.
  const db = new DatabaseSync(w.store)
  db.exec('DELETE FROM bindings')
  db.prepare('DELETE FROM plugin_kv WHERE key = ?').run(`header:${card}`)
  db.exec(`UPDATE inbound SET state = 'queued', waiting_for = 'spawn', waiting_since = ${String(w.clock.now())},
             spawn = json_set(spawn, '$.progress', 'arrived')`)
  db.close()
  await w.restart()
  await until(() => w.via().bindings.get('s1') !== undefined)
  await quiet()
  assert.equal(w.via().bindings.get('s1')?.rootMessageId, card)
  assert.deepEqual(main(), [card])
  const uuids = fakeService.calls('reply').map(([, , , options]) => (options as { uuid: string }).uuid)
  assert.deepEqual(uuids, [`topic-${card}`, `topic-${card}`])
  assert.match(w.shows(card).text, /^\*\*已接管/)
})

test('words too long for an input are quoted, and sent whole', async (t) => {
  const w = await newWorld(t)
  const words = '长'.repeat(INPUT_LIMIT + 1)
  const key = await w.says(words, null)
  const card = await w.posted(1)
  const form = await w.turns(card, '新建会话')
  assert.equal(form.fields.has('text'), false)
  assert.match(form.text, /太长，原样发送/)
  await w.presses(card, '开始', { dir: w.work, path: '' })
  await until(() => wired.launches.length === 1)
  assert.equal(w.row(key).text, words)
})

test('a directory Claude Code does not trust: the card says what to do, and "重新发送" opens the session again', async (t) => {
  const w = await newWorld(t)
  const refusal = '这个目录还没被 Claude Code 信任：先在电脑终端里进入它运行一次 claude'
  wired.answer = (request) => (request.op === 'spawn' ? { failed: refusal } : undefined)
  await w.says('/new', null)
  const card = await w.posted(1)
  await w.presses(card, '开始', { dir: w.work, path: '', text: '你好' })
  await w.cardSays(card, refusal)
  wired.answer = () => undefined
  await w.presses(card, '重新发送')
  await until(() => wired.launches.length === 1)
  w.registers('s1')
  await until(() => w.row(`spawn:${card}`).state === 'sent')
})

test('"取消发送" while the session opens: the card says it was cancelled, by the plugin that posted it alone', async (t) => {
  const w = await newWorld(t)
  await w.says('/new', null)
  const card = await w.posted(1)
  await w.presses(card, '开始', { dir: w.work, path: '', text: '你好' })
  await w.cardSays(card, '正在开新会话')
  await w.presses(card, '取消发送')
  await until(() => w.row(`spawn:${card}`).noticeCard === card)
  assert.match(w.shows(card).text, /已取消，不会执行/)
})

test('a form whose message was recalled, or sent elsewhere, opens nothing', async (t) => {
  const w = await newWorld(t)
  const key = await w.says('撤回我', null)
  const card = await w.posted(1)
  await until(() => w.row(key).noticeCard === card)
  const click = { operator: USER, messageId: card }
  const [open, start] = ['new-session.open', 'new-session.submit'].map((action) => ({ action, key, at: 1 }))
  assert.ok(open !== undefined && start !== undefined)
  fakeService.recall(key)
  const answers = [
    await fakeService.click({ ...click, value: open }),
    await fakeService.click({ ...click, value: start, form: { dir: w.work, text: '你好' } }),
  ]
  for (const answer of answers) assert.equal(answer?.toast?.content, '这条消息的状态已经变了')
  assert.deepEqual(wired.launches, [])
})

test('the directories to offer: the configured ones first, ~ the home, those of the sessions the latest first, none twice, none that is gone', (t) => {
  const home = scratch(t, '')
  for (const dir of ['a', 'b', 'c']) mkdirSync(join(home, dir))
  writeFileSync(join(home, 'file'), '')
  const session = (cwd: string, lastSeen: number) => ({
    ...registration(cwd),
    agent: WIRED_AGENT,
    cwd: join(home, cwd),
    lastSeen,
    liveness: null,
    detachedSince: null,
    state: null,
    waitingFor: null,
    promptId: null,
    forgottenAt: null,
    holding: null,
    holdingSince: null,
  })
  const sessions = [session('b', 1), session('c', 3), session('a', 2), session('gone', 4), session('file', 5)]
  const computer = { home, admits: () => true }
  const names = (dirs: readonly string[]) => dirs.map((dir) => dir.slice(home.length + 1))
  assert.deepEqual(names(directories(['~/a'], sessions, computer)), ['a', 'c', 'b'])
  const many = Array.from({ length: LISTED + 3 }, (_, i) => `~/${String(i)}`)
  assert.equal(directories(many, sessions, computer).length, LISTED)
  assert.deepEqual(directoryOf({ dir: '', path: '~/a', text: '' }, computer), { cwd: join(home, 'a') })
  assert.deepEqual(directoryOf({ dir: '', path: '~', text: '' }, computer), { cwd: home })
  assert.ok('trouble' in directoryOf({ dir: '', path: '~/file', text: '' }, computer))
})

test('a form the core failed to take comes back, and is logged', async (t) => {
  const w = await newWorld(t)
  await w.says('/new', null)
  const card = await w.posted(1)
  const db = new DatabaseSync(w.store)
  db.exec("CREATE TRIGGER no_spawn BEFORE INSERT ON inbound BEGIN SELECT RAISE(ABORT, 'full'); END")
  db.close()
  await w.presses(card, '开始', { dir: w.work, path: '', text: '你好' })
  await w.cardSays(card, '新会话没有开成')
  assert.ok(logLines(w.logFile).some(({ event }) => event === 'new-session.failed'))
})

test('the bot’s menu shows the same form, empty; clicked while the computer was offline, nothing', async (t) => {
  const w = await newWorld(t)
  await fakeService.menu(USER, 'new_session', w.clock.now() - 15_000)
  assert.equal(w.side().posted.length, 0)
  await fakeService.menu(USER, 'new_session')
  const { title, fields } = w.shows(await w.posted(1))
  assert.equal(title, '新建会话')
  assert.equal(fields.get('text')?.value, '')
})

test('the plugin as it ships goes by its directory’s name, and declares the two sections it reads', () => {
  const input = { config: defaultConfig() } as unknown as FactoryInput<'security' | 'new_session'>
  assert.deepEqual(shipped.sections, ['security', 'new_session'])
  assert.equal(shipped.factory(input).name, 'new-session')
})
