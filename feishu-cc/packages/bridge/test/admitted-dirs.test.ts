// Which directories' sessions Feishu is told of (`security.dirs`, spec §17): the rule itself, the core, which takes over
// no session outside them whoever asks and ends a takeover once its directory is out, and what the person sees.

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Session, SessionUpdate } from '../src/host/contract.ts'
import { expandHome, isWithin } from '../src/host/dirs.ts'
import { openedIn } from '../src/plugins/claude-code/opened.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { SETTLE_MS } from '../src/plugins/takeover/follow.ts'
import { SETTLE_MS as STOP_MS, SOON_MS } from '../src/plugins/next-in-line/queue.ts'
import { chatWorld, quiet, registration as chatRegistration, USER } from './chat-world.ts'
import { AGENT, coreWorld, message, readySession, registration, SENDER, type World } from './core-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { wired } from './fixtures/wired.ts'
import { scratch, until } from './helpers.ts'

const NEW_SESSION = fileURLToPath(new URL('fixtures/new-session-plugins/new-session', import.meta.url))
const [WORK, OWN] = ['/home/u/work/app', '/home/u/own/diary']

test('a directory is in another by whole names and wherever links lead, one that is not there too; ~ is the home', (t) => {
  const home = scratch(t, '')
  mkdirSync(join(home, 'work', 'app'), { recursive: true })
  mkdirSync(join(home, 'own'))
  symlinkSync(join(home, 'work'), join(home, 'link'))
  symlinkSync(join(home, 'own'), join(home, 'work', 'out'))
  const within = (cwd: string, dir: string) => isWithin(join(home, cwd), dir, home)
  assert.deepEqual(
    [within('work', '~/work'), within('work/app', '~/work/'), within('work/gone/x', '~/work'), within('own', '~')],
    [true, true, true, true],
  )
  assert.deepEqual([within('link/app', '~/work'), within('work/app', join(home, 'link'))], [true, true], 'a link')
  assert.equal(within('work/out', '~/work'), false, 'a link that leads out of it')
  assert.deepEqual([within('work2', '~/work'), within('', '~/work'), within('own', '~/work')], [false, false, false])
  assert.equal(within('..work', '~'), true, 'a name that starts with two dots')
  assert.equal(isWithin('/anything', '/', home), true)
  assert.deepEqual([expandHome('~', home), expandHome('~/a/', home)], [home, join(home, 'a')])
})

/** Lets only `dirs` into Feishu from now on, and tells the core, as the host does after a reload. */
function admit(w: World, ...dirs: string[]): void {
  w.config = { ...w.config, security: { allowlist: [SENDER], dirs } }
}

test('with no directory, or another, the core takes no session over whoever asks, and lists none', async (t) => {
  const w = await coreWorld(t)
  admit(w)
  w.via.sessions.upsert({ ...registration('s1'), cwd: OWN })
  const from = w.commits.length
  assert.equal(w.via.takeover.set('s1', true, 'button').enabled, false)
  admit(w, '~/work')
  assert.equal(w.via.takeover.set('s1', true, 'button').enabled, false)
  assert.equal(w.via.takeover.get('s1'), undefined, 'never set, so takeover.default_new still counts once it is let in')
  assert.equal(w.commits.length, from, 'nothing is told')
  assert.deepEqual([w.via.sessions.list().length, w.via.sessions.all().length], [0, 1])
  admit(w, '~/own')
  assert.equal(w.via.takeover.set('s1', true, 'button').enabled, true)
  assert.equal(w.via.sessions.list().length, 1)
})

test('a session taken over is so no more once it opens in a directory not let in, or one never seen registers there', async (t) => {
  const w = await coreWorld(t)
  admit(w, '~/work')
  w.via.sessions.upsert({ ...registration('s1'), cwd: WORK })
  w.via.takeover.set('s1', true, 'button')
  w.via.takeover.set('unseen', true, 'button')
  w.via.sessions.upsert({ ...registration('s1'), cwd: OWN })
  w.via.sessions.upsert({ ...registration('unseen'), cwd: OWN })
  for (const id of ['s1', 'unseen']) {
    const { enabled, source } = w.via.takeover.get(id) ?? {}
    assert.deepEqual([enabled, source], [false, 'dirs'], id)
  }
})

test('"接管并发送" of a session whose directory is out sends nothing', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  w.via.takeover.set('s1', false, 'test')
  await w.via.inbound.claim(message(w, 'om_1', 'omt_s1'))
  assert.equal(w.via.inbound.get('om_1')?.state, 'rejected')
  admit(w, '~/work')
  await w.via.delivery.takeoverAndSend('om_1', 1)
  assert.equal(w.via.inbound.get('om_1')?.state, 'rejected')
  assert.equal(w.via.takeover.get('s1')?.enabled, false)
})

test('a new session is opened in no directory that is out; one narrowed while it starts is not taken over, and has no topic', async (t) => {
  const w = await coreWorld(t)
  admit(w, '~/work')
  const form = { messageId: null, path: 'new', agent: AGENT, text: 'hello' } as const
  await w.via.inbound.claimSpawn({ ...form, cardId: 'om_a', cwd: OWN })
  assert.equal(w.launches.length, 0)
  assert.equal(w.via.inbound.get('spawn:om_a')?.state, 'failed')
  assert.match(JSON.stringify(w.via.inbound.get('spawn:om_a')?.reason), /没有设为可以进飞书/)
  await w.via.inbound.claimSpawn({ ...form, cardId: 'om_b', cwd: WORK })
  const [launch] = w.launches
  assert.ok(launch)
  admit(w)
  w.via.sessions.upsert({ ...registration('s2'), cwd: WORK, kind: 'bg', name: launch.name })
  assert.equal(w.via.inbound.get('spawn:om_b')?.state, 'failed')
  assert.deepEqual([w.via.takeover.get('s2'), w.via.bindings.get('s2')], [undefined, undefined])
})

/** The chat with the takeover plugin, `~/work` let in: `s1` opened there, `own` elsewhere, both attached. */
async function scoped(t: TestContext, more: Parameters<typeof chatWorld>[1] = {}) {
  const w = await chatWorld(t, { takeover: true, dirs: ['/home/u/work'], ...more })
  const open = (sessionId: string, cwd: string): void => {
    w.via().sessions.upsert({ ...chatRegistration(sessionId, `名字-${sessionId}`), cwd })
    w.via().sessions.setLiveness(sessionId, 'attached')
  }
  open('s1', WORK)
  open('own', OWN)
  const typed = async (sessionId: string, args: string): Promise<string> => {
    const outcome = await w.via().inbound.terminalCommand({ sessionId, args })
    assert.ok(outcome.outcome === 'handled')
    return outcome.result
  }
  /** Everything Feishu was sent or a card of it was changed to. */
  const told = (): string => JSON.stringify([w.side().posted, w.side().updates])
  return { ...w, open, typed, told }
}

test('/list and the terminal: a session elsewhere is not shown, and /feishu on there says what to set', async (t) => {
  const w = await scoped(t)
  await w.says('/list', null)
  const { text } = w.shows(await w.posted(1))
  assert.match(text, /名字-s1/)
  assert.doesNotMatch(text, /名字-own|diary/)
  w.open('own2', OWN)
  const { scope } = await w.status()
  assert.deepEqual(scope, { dirs: ['/home/u/work'], outside: [OWN] }, 'told on the computer alone, each once')
  for (const args of ['on', 'status']) assert.match(await w.typed('own', args), /security\.dirs/, args)
  assert.equal(w.via().takeover.get('own'), undefined)
  assert.doesNotMatch(w.told(), /diary|名字-own/)
})

test('the directories narrowed: the topic says once that the sync stopped, its header names nothing, and its old buttons take nothing over', async (t) => {
  const w = await scoped(t)
  await w.typed('s1', 'on')
  const topic = w.via().bindings.get('s1')
  assert.ok(topic)
  const { rootMessageId } = topic
  const before = w.side().posted.length
  await w.reload({ allowlist: [USER], dirs: ['/home/u/elsewhere'] })
  await until(() => w.side().posted.length > before)
  await quiet()
  assert.equal(w.via().takeover.get('s1')?.enabled, false)
  const said = w.side().posted.slice(before)
  assert.equal(said.length, 1)
  assert.match(JSON.stringify(said), /已设为不进飞书，已停止同步/)
  const header = w.shows(rootMessageId)
  assert.doesNotMatch(`${header.title ?? ''}${header.text}`, /名字-s1|\/home\/u/)
  assert.equal(header.buttons.size, 0)
})

test('the directories narrowed while no bridge ran: the next start stops the sync', async (t) => {
  const w = await scoped(t)
  await w.typed('s1', 'on')
  writeFileSync(w.configFile, readFileSync(w.configFile, 'utf8').replace('/home/u/work', '/home/u/elsewhere'))
  await w.restart()
  assert.equal(w.via().takeover.get('s1')?.enabled, false)
  await until(() => JSON.stringify(w.side().posted).includes('已设为不进飞书，已停止同步'))
})

test('the terminal goes to a conversation elsewhere: the topic says so without naming it, and nothing is asked', async (t) => {
  const w = await scoped(t)
  await w.typed('s1', 'on')
  w.via().sessions.moved({ from: 's1', to: 'own', instances: ['i-1'] })
  w.via().sessions.setLiveness('s1', 'detached')
  await quiet()
  await w.walk(SETTLE_MS)
  await until(() => w.told().includes('换到了一个不进飞书的目录'))
  assert.doesNotMatch(w.told(), /名字-own|diary|要继续跟着它吗/)
})

test('the directories narrowed before 继续用本话题: the card says so, and the topic goes on with the old conversation', async (t) => {
  const w = await scoped(t, { dirs: ['/home/u/work', '/home/u/own'] })
  await w.typed('s1', 'on')
  w.via().sessions.moved({ from: 's1', to: 'own', instances: ['i-1'] })
  w.via().sessions.setLiveness('s1', 'detached')
  await quiet()
  await w.walk(SETTLE_MS)
  await until(() => w.told().includes('要继续跟着它吗'))
  await until(() => w.side().posted.at(-1)?.content !== undefined)
  const card = w.side().posted.findLast((message) => JSON.stringify(message).includes('要继续跟着它吗'))?.messageId
  assert.ok(card)
  await w.reload({ allowlist: [USER], dirs: ['/home/u/work'] })
  assert.match((await w.presses(card, '继续用本话题')).card?.text ?? '', /换到了一个不进飞书的目录/)
  assert.equal(w.via().takeover.get('own'), undefined)
  assert.equal((await w.presses(card, '不用')).toast, '这张卡片已经处理过，或者已失效')
})

test('old buttons of a session whose directory is out name nothing of it and send nothing to it', async (t) => {
  const w = await scoped(t)
  await w.typed('s1', 'on')
  const key = await w.says('帮我看看', null)
  await until(() => w.row(key).noticeCard !== null)
  const selector = w.row(key).noticeCard
  assert.ok(selector !== null)
  await w.reload({ allowlist: [USER], dirs: ['/home/u/elsewhere'] })
  const { card } = await w.presses(selector, '发给它')
  assert.match(card?.text ?? '', /已设为不进飞书。请选别的会话/)
  assert.doesNotMatch(card?.text ?? '', /已发给|名字-s1/)
  assert.equal(w.row(key).state, 'awaiting_pick')
  await w.says('/status', null)
  await until(() => w.told().includes('会话：0 个，接管中 0 个'))
})

test('takeover.default_new takes over only the sessions of the directories let in', async (t) => {
  const w = await scoped(t)
  await w.reload({ allowlist: [USER], dirs: ['/home/u/work'], defaultNew: true })
  w.open('s2', WORK)
  w.open('own2', OWN)
  await quiet()
  assert.equal(w.via().takeover.get('s2')?.enabled, true)
  assert.equal(w.via().takeover.get('own2'), undefined)
})

/** What a change brings is on the card of the queue, which this gives as it is then. */
async function queueOf(w: Pick<Awaited<ReturnType<typeof scoped>>, 'walk' | 'side' | 'shows'>) {
  for (const ms of [SOON_MS, STOP_MS, SOON_MS]) {
    await w.walk(ms)
    await quiet()
  }
  const card = w.side().posted.findLast(({ threadId }) => threadId !== null)?.messageId
  assert.ok(card !== undefined, 'the queue has a card')
  return w.shows(card)
}

test('a session elsewhere is not in the queue; one that is there goes from it once its directory is out', async (t) => {
  const w = await scoped(t, { reminder: ['reply_notice: true'] })
  const said: SessionUpdate = {
    kind: 'message_chunk',
    uuid: 'u',
    promptId: 'p-1',
    committed: true,
    content: { role: 'assistant', text: '日记写好了', at: w.clock.now() },
  }
  wired.history = { updates: [said], lastUuid: 'u' }
  for (const id of ['s1', 'own']) {
    w.does(id, 'busy')
    w.does(id, 'idle')
  }
  assert.equal((await queueOf(w)).title, '1 个会话在等你')
  assert.doesNotMatch(w.told(), /名字-own|diary/)
  await w.reload({ allowlist: [USER], dirs: ['/home/u/elsewhere'], reminder: ['reply_notice: true'] })
  const { title, text } = await queueOf(w)
  assert.equal(title, '没有会话在等你')
  assert.doesNotMatch(text, /名字-s1|日记/)
})

test('/new offers no directory elsewhere, and refuses one typed in', async (t) => {
  const home = scratch(t, '')
  const [work, own] = [join(home, 'work'), join(home, 'own')]
  mkdirSync(work)
  mkdirSync(own)
  const w = await chatWorld(t, { takeover: true, beside: [NEW_SESSION], newDirs: [work, own], dirs: [work] })
  w.via().sessions.upsert({ ...chatRegistration('old'), cwd: own })
  await w.says('/new', null)
  const card = await w.posted(1)
  assert.deepEqual(w.shows(card).fields.get('dir')?.options, [work])
  const back = await w.turns(card, '开始', { dir: work, path: own, text: '你好' })
  assert.match(back.text, /没有设为可以进飞书/)
  assert.equal(wired.launches.length, 0)
})

test('a session counts as opened where it was the first time, else where its transcript’s folder says, wherever its terminal has gone', () => {
  const at = (folder: string, sessionId: string, cwd: string) =>
    ({ sessionId, cwd, transcriptPath: `/p/${folder}/${sessionId}.jsonl` }) as Session
  const diary = '/home/u/own/.x/diary'
  const folder = '-home-u-own--x-diary'
  assert.equal(openedIn(at(folder, 'a', diary), []), diary)
  assert.equal(openedIn(at(folder, 'a', `${diary}/sub/deep`), []), diary)
  assert.equal(openedIn(at(folder, 'b', WORK), [at('q', 'c', WORK), at(folder, 'a', diary)]), diary, 'one beside it')
  assert.equal(openedIn(at(folder, 'b', WORK), [at(folder, 'c', WORK)]), WORK, 'nothing better known')
  // Several directories give one name: what was registered of the session itself comes first.
  const [mine, other] = ['/home/u/work-notes', '/home/u/work/notes']
  const known = [at('-home-u-work-notes', 'a', other), at('-home-u-work-notes', 'b', mine)]
  assert.equal(openedIn(at('-home-u-work-notes', 'b', other), known), mine)
  assert.equal(openedIn(at('-home-u-work-notes', 'b', '/tmp'), known), mine)
  assert.equal(openedIn(at('-tmp', 'b', '/tmp'), known), '/tmp', 'its transcript is elsewhere now')
  // Registered first with its terminal elsewhere already: put right once it is opened where it belongs.
  assert.equal(openedIn(at(folder, 'a', diary), [at(folder, 'a', WORK)]), diary)
  assert.equal(openedIn(at(folder, 'a', '/tmp'), [at(folder, 'a', WORK)]), WORK, 'nothing better known')
  // The name of a long directory is cut, a few characters added to it.
  const long = `/home/u/${'d'.repeat(240)}`
  assert.equal(openedIn(at(`-home-u-${'d'.repeat(192)}-uagpux`, 'a', `${long}/sub`), []), `${long}/sub`)
  assert.equal(openedIn(at(`-home-u-${'d'.repeat(192)}-uagpux`, 'a', WORK), []), WORK)
})

const SECRET: SessionUpdate = {
  kind: 'message_chunk',
  uuid: 'u',
  promptId: 'p-1',
  committed: true,
  content: { role: 'assistant', text: 'SECRET', at: 1 },
}

/** A session of WORK that may be taken over, with an answer to tell of, and whatever Feishu was told so far. */
async function letIn(t: TestContext, more: Parameters<typeof chatWorld>[1] = {}) {
  const w = await chatWorld(t, { takeover: true, dirs: ['/home/u/work'], ...more })
  w.via().sessions.upsert({ ...chatRegistration('s1', '名字-s1'), cwd: WORK })
  w.via().sessions.setLiveness('s1', 'attached')
  return {
    ...w,
    told: () => JSON.stringify([w.side().posted, w.side().updates]),
    narrowed: async () => {
      const reloaded = w.reload({ allowlist: [USER], dirs: ['/home/u/elsewhere'] })
      await until(() => w.via().takeover.get('s1')?.enabled === false)
      return { reloaded }
    },
  }
}

test('its directory taken out while its topic is made, the transcript being read: nothing is sent', async (t) => {
  const w = await letIn(t)
  const gate = Promise.withResolvers<undefined>()
  let reads = 0
  wired.answer = (request) => {
    if (request.op !== 'history') return undefined
    reads += 1
    return gate.promise.then(() => ({ history: { updates: [SECRET], lastUuid: 'u' } })) as never
  }
  w.via().takeover.set('s1', true, 'test')
  const made = w
    .via()
    .bindings.ensure('s1')
    .catch(() => undefined)
  await until(() => reads > 0)
  const { reloaded } = await w.narrowed()
  gate.resolve(undefined)
  await Promise.all([made, reloaded])
  await quiet()
  assert.doesNotMatch(w.told(), /SECRET|名字-s1/)
})

test('its directory taken out as the header card of its topic goes out: the card names nothing after, and no topic comes', async (t) => {
  const w = await letIn(t)
  wired.history = { updates: [SECRET], lastUuid: 'u' }
  w.via().takeover.set('s1', true, 'test')
  const release = fakeService.hold('send')
  const made = w
    .via()
    .bindings.ensure('s1')
    .catch(() => undefined)
  await until(() => fakeService.calls('send').length > 0)
  const { reloaded } = await w.narrowed()
  release()
  await Promise.all([made, reloaded])
  await quiet()
  assert.equal(w.side().posted.length, 1)
  assert.equal(w.shows(w.side().posted[0]?.messageId ?? '').title, '已停止同步')
  assert.doesNotMatch(w.told(), /SECRET/)
})

test('a directory let in again: the header card shows the session, with a button to take it over', async (t) => {
  const w = await letIn(t)
  await w.via().inbound.terminalCommand({ sessionId: 's1', args: 'on' })
  const root = w.via().bindings.get('s1')?.rootMessageId ?? ''
  await (
    await w.narrowed()
  ).reloaded
  await until(() => w.shows(root).title === '已停止同步')
  await w.reload({ allowlist: [USER], dirs: ['/home/u/work'] })
  await until(() => w.shows(root).title === '名字-s1')
  assert.deepEqual([...w.shows(root).buttons.keys()], ['完整记录', '重新接管'])
})

test('the line that its sync stopped, not sent as Feishu was away, does not come once the directory is let in again', async (t) => {
  const w = await letIn(t)
  await w.via().inbound.terminalCommand({ sessionId: 's1', args: 'on' })
  const before = w.side().posted.length
  fakeService.next('reply', new FeishuError('transient', 'away'))
  await (
    await w.narrowed()
  ).reloaded
  await quiet()
  assert.equal(w.side().posted.length, before)
  await w.reload({ allowlist: [USER], dirs: ['/home/u/work'] })
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  await quiet()
  assert.equal(w.side().posted.length, before)
})

test('a directory let in while a session waits there: it is in the queue from then', async (t) => {
  const reminder = ['reply_notice: true']
  const w = await letIn(t, { dirs: ['/home/u/elsewhere'], reminder })
  const content = { role: 'assistant', text: '改好了', at: w.clock.now() }
  wired.history = {
    updates: [{ kind: 'message_chunk', uuid: 'u', promptId: 'p-1', committed: true, content }],
    lastUuid: 'u',
  }
  w.does('s1', 'busy')
  w.does('s1', 'idle')
  assert.equal((await queueOf(w)).title, '没有会话在等你')
  await w.reload({ allowlist: [USER], dirs: ['/home/u/work'], reminder })
  assert.equal((await queueOf(w)).title, '1 个会话在等你')
})
