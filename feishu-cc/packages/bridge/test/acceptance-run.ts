// The acceptance run (M5 ticket 33; spec §19 "M5 的验收运行器", "运行器的自测"): what the acceptance runner
// (dev/acceptance.ts, outside the gate) and its self-test in the gate (acceptance.test.ts) share. The runner starts the
// bridge in its own process through "start the bridge" (src/host/bridge.ts), on the directories it is given, with the
// plugin roots src/plugins/ and test/fixtures/acceptance-plugins/, whose fixture is a fake agent adapter
// (test/fixtures/acceptance-plugins/acceptance/), and with the configuration it writes at each start: the app's App ID
// and an empty allowlist, which pairing fills. Against the test app that is all: src/plugins/feishu reaches Feishu and
// reads the App Secret from the keychain, as it does when the bridge runs. For the self-test another root comes first,
// test/fixtures/feishu-real-plugins/, whose `feishu` is the real plugin on its real shells at the local fake Feishu
// (fake-feishu-ws.ts) with the fake keychain (ticket 32): of two plugin directories of one name the earlier root's is
// installed (spec §5.2 "加载器"), so src/plugins/feishu is not, and the host says so. The fake's address goes to that
// plugin through test/fixtures/real-feishu.ts, a module of the process the runner and the bridge share.
//
// The self-test plays Feishu's side and the person on it: through the local fake Feishu it sends the pairing code, a
// sentence and the three commands in the topic, and clicks the card's button; it takes the person off the allowlist and
// puts them back by writing config.yaml; and it checks each step on Feishu's side (fake-feishu-side.ts), in the bridge's
// log and in the state store. Where it runs gives it the clock and `feishu-cc pair` (SelfTestRun): the gate runs it on
// fake clocks with the command in-process, the runner on the system clock with the command a process of its own.

import assert from 'node:assert/strict'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { type Bridge, type BridgeOptions, newToken, type ProcessEvents } from '../src/host/bridge.ts'
import type { Clock } from '../src/host/clock.ts'
import { parseConfig } from '../src/host/config-schema.ts'
import type { Json, Thread } from '../src/host/contract.ts'
import { LOG_FILE } from '../src/host/log.ts'
import { type BridgeDirs, CONFIG_FILE, homeDirs, storeFile } from '../src/host/paths.ts'
import { PAGE_SIZE } from '../src/plugins/feishu/actions.ts'
import { PAIRED_REPLY } from '../src/plugins/feishu/receive.ts'
import { type Answer, type FakeFeishu, fakeFeishu } from './fake-feishu-ws.ts'
import type { FeishuSide, Posted } from './fake-feishu-side.ts'
import { clickFrame, messageFrame } from './feishu-frames.ts'
import {
  AGENT,
  buttonCard,
  COMMANDS,
  echoOf,
  FLIP,
  flipped,
  BURST,
  FRAMES,
  headerCard,
  historyText,
  INSTANCE,
  LONG,
  LONG_CLICK,
  LONG_TOAST,
  longText,
  OPENING,
  PROGRESS,
  SESSION,
  streamFrame,
} from './fixtures/acceptance.ts'
import { keychain } from './fixtures/keychain.ts'
import { realFeishu } from './fixtures/real-feishu.ts'
import { APP_ID, type Hooks, logLines, sleep } from './helpers.ts'

/** The root of the acceptance fixture. */
export const ACCEPTANCE_ROOT = fileURLToPath(new URL('fixtures/acceptance-plugins/', import.meta.url))

/** The root of M6's acceptance fixture (ticket 36), which the `claude` run puts in place of ACCEPTANCE_ROOT. */
export const ACCEPTANCE_M6_ROOT = fileURLToPath(new URL('fixtures/acceptance-m6-plugins/', import.meta.url))

/** The root of the `feishu` plugin on its real shells at the local fake Feishu, which the self-test puts first. */
export const SELF_TEST_ROOT = fileURLToPath(new URL('fixtures/feishu-real-plugins/', import.meta.url))

/** The bridge's own plugin root, which `feishu-cc run` gives it alone. */
export const SRC_PLUGINS = fileURLToPath(new URL('../src/plugins/', import.meta.url))

/** Where the bridge's socket is under a home directory (spec §3.3). */
const SOCKET_UNDER_HOME = '/.local/state/feishu-cc/run/bridge.sock'

/** The longest home directory a run takes, in bytes: macOS keeps 104 bytes for a socket's path, its NUL included. */
export const HOME_MAX = 103 - SOCKET_UNDER_HOME.length

/**
 * Why a run cannot have `home` as its home directory, or undefined when it can (spec §19 "怎么起桥接程序"): not the
 * person's own home (`ownHome`), at most HOME_MAX bytes, and, when it must be `fresh`, new or empty.
 */
export function unfitHome(home: string, ownHome: string, fresh: boolean): string | undefined {
  if (home === resolve(ownHome)) return `${home} 是你自己的 home 目录：给运行器一个临时目录。`
  if (Buffer.byteLength(home) > HOME_MAX)
    return `${home} 太长：桥接程序的 socket 在它下面，它最多 ${String(HOME_MAX)} 个字节。`
  if (fresh && existsSync(home) && readdirSync(home).length > 0) return `${home} 不是空目录：要一个新的或空的目录。`
  return undefined
}

/** The person's own directories of spec §3.3 under `ownHome`, which a run neither makes nor changes. */
export function userDirs(ownHome: string): string[] {
  const { config, state, logs, cache } = homeDirs(ownHome)
  return [config, state, logs, cache]
}

/** Every entry under each of `dirs` with its size and modification time, or that there is none, as one string. */
export function snapshot(dirs: readonly string[]): string {
  return JSON.stringify(dirs.map((dir) => [dir, entriesOf(dir)]))
}

/** `dir` and every entry under it, each with its size and modification time; null when `dir` is not there. */
function entriesOf(dir: string): string[] | null {
  if (!existsSync(dir)) return null
  const paths = [dir, ...readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((name) => join(dir, name))]
  return paths.map((path) => {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    return `${path} ${String(stat?.size)} ${String(stat?.mtimeMs)}`
  })
}

/** What the run's `feishu` reaches: the test app, or the local fake Feishu of the self-test. */
export type Against = 'app' | 'self-test'

/** The run's plugin roots, in order: the self-test's root of `feishu` first, when it is the self-test. */
export function acceptanceRoots(against: Against): string[] {
  const roots = [SRC_PLUGINS, ACCEPTANCE_ROOT]
  return against === 'self-test' ? [SELF_TEST_ROOT, ...roots] : roots
}

/**
 * config.yaml as the runner writes it at each start, with an empty allowlist, and as the self-test rewrites it: the
 * plugins that answer the person's messages are off, since the acceptance fixture does that here.
 */
export function acceptanceConfig(appId: string, allowlist: readonly string[] = []): string {
  return [
    '# Written by the acceptance runner (packages/bridge/dev/acceptance.ts) at each start; pairing fills the allowlist.',
    'security:',
    `  allowlist: ${JSON.stringify(allowlist)}`,
    '  dirs: [/]',
    'plugins:',
    '  takeover: false # the acceptance fixture answers topic.create and takes its session over itself',
    '  render: false # the run counts the messages of its topics',
    '  questions: false # nothing is asked in the run',
    '  inbound: false # the fixture answers the messages itself',
    '  main-chat: false',
    '  next-in-line: false',
    '  group: false',
    '  new-session: false',
    '  settings: false',
    '  catchup: false',
    '  power: false # no run keeps the computer awake',
    'feishu:',
    `  app_id: ${appId}`,
    '',
  ].join('\n')
}

/** What starts the run's bridge besides its directories and roots: its clock, its process events and its exit. */
export interface RunPorts {
  readonly clock: Clock
  readonly events: ProcessEvents
  exit(code: number, line?: string): void
}

/**
 * The run's bridge on `dirs`, with the roots of `against`: as `feishu-cc run` starts it, a new admin token at each
 * start, but no mod token, as no mod reaches it.
 */
export function acceptanceOptions(dirs: BridgeDirs, against: Against, ports: RunPorts): BridgeOptions {
  return {
    dirs,
    pluginRoots: acceptanceRoots(against),
    clock: ports.clock,
    tokens: { mod: undefined, admin: newToken },
    events: ports.events,
    exit: (code, line) => {
      ports.exit(code, line)
    },
  }
}

/** The App Secret the self-test's fake keychain holds for APP_ID, the App ID of its configuration. */
export const SELF_TEST_SECRET = 'fake-acceptance-secret-7c1d42'

/**
 * The local fake Feishu of the self-test, started for `t` and stopped once `t` ends; its address is given to the
 * `feishu` of SELF_TEST_ROOT, and the fake keychain holds SELF_TEST_SECRET for APP_ID alone.
 */
export async function selfTestFeishu(t: Hooks): Promise<FakeFeishu> {
  const local = await fakeFeishu(t)
  realFeishu.domain = local.domain
  keychain.empty()
  keychain.put(APP_ID, SELF_TEST_SECRET)
  return local
}

/** `feishu-cc pair`, started against the run's bridge: the code it printed, and how it ends. */
export interface PairRun {
  readonly code: string
  /** Lets it ask again, and resolves once it ended: its exit status, and everything it printed. */
  end(): Promise<{ readonly status: number | null; readonly printed: string }>
}

/** Where the self-test runs: the bridge it checks and the local fake Feishu, and that place's time and `pair`. */
export interface SelfTestRun {
  readonly bridge: Bridge
  readonly dirs: BridgeDirs
  readonly feishu: FakeFeishu
  /** Now, on the bridge's clock. */
  now(): number
  /** Lets `ms` pass on the bridge's clock, then waits until the bridge has done what that set going. */
  pass(ms: number): Promise<void>
  /** Writes `text` as config.yaml, then waits until the bridge has applied it. */
  configure(text: string): Promise<void>
  /** Starts `feishu-cc pair` against the bridge; resolves once it printed its code. */
  pair(): Promise<PairRun>
}

/** Runs one step of the self-test, by its title: it resolves once the step passed, and rejects once it failed. */
export type Check = (title: string, step: () => Promise<void>) => Promise<void>

/** The person who pairs in the self-test. */
export const USER = 'ou_acceptance_user'

/** What the allowlist holds while the self-test has taken the person off it: not empty (spec §19 "运行器的自测"). */
export const PLACEHOLDER = 'ou_placeholder_removed'

/** How long the self-test lets pass before its first sentence: one sent within 2 s of connecting is offline (§4.4). */
const LIVE_AFTER_MS = 2500

/** How long it lets pass before each later one: a recipient's bucket sends 5 a second (spec §8.2). */
const BETWEEN_MS = 1000

/** A card entity's bucket sends 10 requests a second (spec §8.2): the time the long stream's step lets pass at a time. */
const CARD_GAP_MS = 100

/** How long it waits for what a step set going, in real time. */
const WAIT_MS = 10_000

/** The answer of the entry to a click of someone off the allowlist (spec §8.7). */
const UNAUTHORIZED = { code: 200, data: { toast: { type: 'error', content: '无权操作' } } }

/**
 * The self-test (spec §19 "运行器的自测"): each step of M5's exit, played on the local fake Feishu and checked on
 * Feishu's side, in the bridge's log and in the state store, in order; `check` runs each.
 */
export async function selfTest(run: SelfTestRun, check: Check): Promise<void> {
  const play = new Play(run)
  await check(
    '装上的是自测的同名 feishu 夹具，连着本机的假飞书；src/plugins/feishu 没装，宿主提示写明是哪两个目录',
    () => play.installed(),
  )
  await check('起来时白名单为空：配对之前单聊里没有话题头卡片，核心里没有假会话', () => play.unpaired())
  await check('feishu-cc pair 要到码、等到结果：白名单写成发码的那个 open_id，配对那条消息是 handled', () =>
    play.pairs(),
  )
  await check('配对之后假的适配插件登记已接管的会话，经 topic.create 建好话题：一张话题头卡片，下面一句固定的话', () =>
    play.topicMade(),
  )
  await check('话题里发一句话：回复“收到：<原文>”，状态库里那句话是 delivered', () => play.echo())
  await check('“卡片”发出带按钮的卡片；点按钮得到提示，卡片换成新的一张', () => play.card())
  await check('移出白名单（写成占位的 open_id）之后点按钮：得到“无权操作”，card.action 没被调', () => play.removed())
  await check('白名单改回之后没有另建话题', () => play.restored())
  await check('“流式”：流式卡片分几帧写完，只改文字的走流式更新文本，加组件的那一帧整卡更新，最后关掉流式模式', () =>
    play.stream(),
  )
  await check('“历史”：回复这个话题历史的条数和最新的几条', () => play.history())
  await check(
    '“长流式”：流式卡片开着不关；飞书关了流式之后“接着写”先重新打开再写进去，点按钮只回提示，“整卡写”整卡更新，“连写”一行一次，“关流式”关掉',
    () => play.longStream(),
  )
}

/** The self-test's steps, and what they share: the person's messages and clicks so far, and the fake session's topic. */
class Play {
  private readonly run: SelfTestRun
  /** How many messages the person sent: the next one's ID counts on. */
  private sent: number
  /** How many clicks the person made. */
  private clicks: number
  /** The fake session's topic, once it has one. */
  private madeTopic: Thread | undefined
  /** The card with the button, once the fixture sent it. */
  private buttonMessage: string | undefined
  /** How many times the fixture has logged that the session is bound to its topic. */
  private ensured: number

  constructor(run: SelfTestRun) {
    this.run = run
    this.sent = 0
    this.clicks = 0
    this.madeTopic = undefined
    this.buttonMessage = undefined
    this.ensured = 0
  }

  /** The `feishu` of the self-test's root is the one installed: it read the fake keychain and reached the local fake. */
  async installed(): Promise<void> {
    const [used, ignored] = [join(SELF_TEST_ROOT, 'feishu'), join(SRC_PLUGINS, 'feishu')]
    const message = `插件 feishu 的目录在两个插件根目录里都有：装的是靠前的 ${used}，不装 ${ignored}`
    assert.deepEqual(this.details('loader.shadowed'), [{ message, plugin: 'feishu', used, ignored }])
    await this.until('feishu 插件连上本机的假飞书', () => this.connection() === 'connected')
    assert.deepEqual(this.run.feishu.ws.requests, [{ AppID: APP_ID, AppSecret: SELF_TEST_SECRET }])
    const states = this.run.bridge.status().plugins.map((plugin) => [plugin.name, plugin.state])
    assert.deepEqual(states, [
      ['core', 'active'],
      ['claude-code', 'active'],
      ['feishu', 'active'],
      ['acceptance', 'active'],
    ])
  }

  /** Before pairing: nothing in the main chat, and no fake session in the core. */
  async unpaired(): Promise<void> {
    assert.deepEqual(this.side.posted, [])
    assert.deepEqual(this.rows('SELECT session_id FROM sessions'), [])
    assert.deepEqual(this.mine('session.registered'), [])
    await Promise.resolve()
  }

  /** `feishu-cc pair`: its code, sent in the main chat, pairs, and the allowlist is the person alone. */
  async pairs(): Promise<void> {
    const pairing = await this.run.pair()
    const id = await this.say(pairing.code, null)
    const { status, printed } = await pairing.end()
    assert.equal(status, 0, printed)
    assert.ok(printed.includes(`配对成功：白名单现在只有 ${USER}。`), printed)
    const parsed = parseConfig(readFileSync(join(this.run.dirs.config, CONFIG_FILE), 'utf8'))
    assert.ok(parsed.ok)
    assert.deepEqual(parsed.config.security.allowlist, [USER])
    assert.equal(this.inbound(id)?.['state'], 'handled')
    assert.deepEqual(this.details('pair.paired'), [{ key: id, sender: USER }])
    await waitFor('机器人回复配对成功', () =>
      this.side.posted.find(
        (posted) => posted.replyTo === id && isDeepStrictEqual(posted.content, { text: PAIRED_REPLY }),
      ),
    )
  }

  /**
   * After pairing, the fixture's new generation registered the fake session, taken over and attached, and made its
   * topic through topic.create: the header card in the main chat, and the fixed sentence replied to it in a topic.
   */
  async topicMade(): Promise<void> {
    const bound = await waitFor('假会话绑上话题', () => this.binding())
    await this.ensuredAgain()
    const headers = this.headers()
    assert.equal(headers.length, 1)
    const [header] = headers
    assert.ok(header !== undefined)
    assert.deepEqual([header.chatId, header.threadId, header.replyTo], [this.chat, null, undefined])
    const opening = this.side.posted.find((posted) => posted.replyTo === header.messageId)
    assert.ok(opening?.threadId != null, 'the header card was replied to in a topic')
    assert.deepEqual(opening.content, { text: OPENING })
    const thread: Thread = { chatId: this.chat, rootMessageId: header.messageId, threadId: opening.threadId }
    assert.deepEqual(bound, {
      session_id: SESSION,
      chat_id: this.chat,
      root_message_id: header.messageId,
      thread_id: thread.threadId,
    })
    const session = this.rows('SELECT agent, liveness FROM sessions WHERE session_id = ?', SESSION)
    assert.deepEqual(session, [{ agent: AGENT, liveness: 'attached' }])
    const switched = this.rows('SELECT enabled, source FROM takeover WHERE session_id = ?', SESSION)
    assert.deepEqual(switched, [{ enabled: 1, source: AGENT }])
    assert.deepEqual(this.mine('session.registered').length, 1)
    assert.deepEqual(this.mine('topic.created').length, 1)
    this.madeTopic = thread
  }

  /** A sentence in the topic: the fixture runs it, answering 收到：<原文> in the topic, and it ends delivered. */
  async echo(): Promise<void> {
    await this.run.pass(LIVE_AFTER_MS)
    const text = '你好，这是验收的第一句话'
    const id = await this.say(text, this.topic.threadId)
    await this.delivered(id)
    const answers = this.inTopic().filter((posted) => isDeepStrictEqual(posted.content, { text: echoOf(text) }))
    assert.deepEqual(
      answers.map((posted) => posted.replyTo),
      [this.topic.rootMessageId],
    )
    const claimed = this.details('inbound.claimed').find((detail) => isRecord(detail) && detail['key'] === id)
    assert.ok(isRecord(claimed))
    assert.deepEqual([claimed['threadId'], claimed['state']], [this.topic.threadId, 'sent'])
    const row = this.inbound(id)
    assert.deepEqual(row && [row['session_id'], row['path'], row['kind'], row['confirmed_by']], [
      SESSION,
      'live',
      'prompt',
      INSTANCE,
    ])
    assert.deepEqual(this.details('command.ran', 'acceptance'), [{ id: `${id}~1`, ran: 'echo' }])
  }

  /** 卡片: a card with a button in the topic; a click is answered with a toast and the next card. */
  async card(): Promise<void> {
    await this.run.pass(BETWEEN_MS)
    const id = await this.say(COMMANDS.card, this.topic.threadId)
    await this.delivered(id)
    const cards = this.inTopic().filter((posted) => isDeepStrictEqual(posted.content, { card: buttonCard(0) }))
    assert.equal(cards.length, 1)
    const [card] = cards
    assert.ok(card !== undefined)
    assert.ok(!this.inTopic().some((posted) => isDeepStrictEqual(posted.content, { text: echoOf(COMMANDS.card) })))
    const answer = flipped(0)
    assert.deepEqual(await this.click(card.messageId, { action: FLIP, clicks: 0 }), {
      code: 200,
      data: {
        toast: { type: answer.toast?.kind, content: answer.toast?.text },
        card: { type: 'raw', data: answer.card },
      },
    })
    assert.deepEqual(this.details('card.flipped', 'acceptance'), [
      { cardId: card.messageId, operator: USER, clicks: 1 },
    ])
    this.buttonMessage = card.messageId
  }

  /** Off the allowlist, a placeholder in their place: a click is refused, and card.action is not called. */
  async removed(): Promise<void> {
    await this.run.configure(acceptanceConfig(APP_ID, [PLACEHOLDER]))
    await this.ensuredAgain()
    assert.deepEqual(this.mine('session.registered').length, 2, 'the generation of the placeholder runs as any')
    const card = this.buttonMessage
    assert.ok(card !== undefined)
    assert.deepEqual(await this.click(card, { action: FLIP, clicks: 1 }), UNAUTHORIZED)
    assert.equal(this.mine('card.flipped').length, 1, 'card.action was not called')
    assert.deepEqual(this.details('inbound.click-refused'), [{ cardId: card, operator: USER }])
  }

  /** Back on the allowlist: the session's binding stays, and no topic is made again. */
  async restored(): Promise<void> {
    const bound = this.binding()
    await this.run.configure(acceptanceConfig(APP_ID, [USER]))
    await this.ensuredAgain()
    assert.deepEqual(this.details('topic.ensured', 'acceptance').at(-1), { threadId: this.topic.threadId })
    assert.deepEqual(this.binding(), bound)
    assert.equal(this.mine('topic.created').length, 1)
    assert.equal(this.headers().length, 1)
  }

  /**
   * 流式: a card streamed in the topic, written in frames: those that change only the text of its element go to
   * CardKit's text endpoint, the one that adds an element replaces the whole card, and the close turns streaming off.
   */
  async stream(): Promise<void> {
    await this.run.pass(BETWEEN_MS)
    const before = this.run.feishu.http.taken.length
    const id = await this.say(COMMANDS.stream, this.topic.threadId)
    await this.delivered(id)
    const calls = this.run.feishu.http.taken.slice(before).filter((taken) => taken.route?.startsWith('card-') === true)
    assert.deepEqual(
      calls.map((taken) => taken.route),
      ['card-create', 'card-text', 'card-text', 'card-whole', 'card-text', 'card-settings'],
    )
    const texts = calls.filter((taken) => taken.route === 'card-text').map((taken) => taken.params[1])
    assert.deepEqual(texts, [PROGRESS, PROGRESS, PROGRESS])
    const entities = [...this.side.cards]
    assert.equal(entities.length, 1)
    const [[cardId, entity] = []] = entities
    assert.ok(cardId !== undefined && entity !== undefined)
    assert.deepEqual(
      [entity.card, entity.streaming],
      [{ ...streamFrame(FRAMES - 1), config: { streaming_mode: false } }, false],
    )
    const shown = { card: { type: 'card', data: { card_id: cardId } } }
    assert.equal(this.inTopic().filter((posted) => isDeepStrictEqual(posted.content, shown)).length, 1)
  }

  /** 历史: the fixture pulls its topic's history, and answers how many messages its first page holds, and the newest. */
  async history(): Promise<void> {
    await this.run.pass(BETWEEN_MS)
    const id = await this.say(COMMANDS.history, this.topic.threadId)
    await this.delivered(id)
    const asked = this.run.feishu.http.of('messages').at(-1)
    assert.deepEqual(
      ['container_id_type', 'container_id', 'sort_type', 'page_size'].map((key) => asked?.query.get(key)),
      ['thread', this.topic.threadId, 'ByCreateTimeDesc', String(PAGE_SIZE)],
    )
    const text = '历史：这个话题第一页有 4 条消息。最新的 3 条：\n1. 用户：历史\n2. 用户：流式\n3. 用户：卡片'
    const page = this.side.page({
      container: 'thread',
      id: this.topic.threadId,
      start: 0,
      descending: true,
      size: PAGE_SIZE,
      from: 0,
    })
    assert.equal(historyText({ messages: page.items, cursor: null }), text)
    assert.equal(this.inTopic().filter((posted) => isDeepStrictEqual(posted.content, { text })).length, 1)
  }

  /**
   * The long stream (M5 ticket 34): 长流式 makes a card entity that streams, with a button, and leaves it open. Feishu
   * turns its streaming off (as it does 10 minutes on): 接着写 is refused (300309), turns streaming on and writes. A click
   * on its button while it streams is answered with the toast alone. 整卡写 replaces the whole card, 连写 writes BURST
   * texts, and 关流式 turns streaming off. Each write is answered in the topic with whether it went in.
   */
  async longStream(): Promise<void> {
    const sent = await this.long(LONG.open, ['card-create'])
    const [cardId, entity] = [...this.side.cards].at(-1) ?? []
    assert.ok(cardId !== undefined && entity?.streaming === true)
    const shown = { card: { type: 'card', data: { card_id: cardId } } }
    const card = this.inTopic().find((posted) => isDeepStrictEqual(posted.content, shown))
    assert.ok(card !== undefined, 'the long stream’s card is in the topic')
    assert.deepEqual(sent, [])
    entity.configure({ streaming_mode: false })
    assert.deepEqual(await this.long(LONG.write, ['card-text', 'card-settings', 'card-text']), [longText(1, 'write')])
    assert.ok(entity.streaming, 'streaming turned on again')
    const value = { action: LONG_CLICK, n: 1 }
    assert.deepEqual(await this.click(card.messageId, value), {
      code: 200,
      data: { toast: { type: 'info', content: LONG_TOAST } },
    })
    assert.deepEqual(this.details('card.streaming').at(-1), { cardId: card.messageId, action: LONG_CLICK })
    assert.deepEqual(await this.long(`${LONG.whole} 1`, ['card-whole']), [longText(1, 'whole')])
    const burst = Array.from({ length: BURST }, () => 'card-text')
    assert.deepEqual(await this.long(LONG.burst, burst), [longText(1, 'burst')])
    assert.deepEqual(await this.long(LONG.close, ['card-settings']), [longText(1, 'close')])
    assert.equal(entity.streaming, false)
    assert.deepEqual(
      this.details('long.written', 'acceptance').map((detail) => isRecord(detail) && detail['op']),
      ['write', 'whole', 'burst', 'close'],
    )
  }

  /**
   * The person sends `text` in the topic, and it ends delivered: the routes of the CardKit calls it made, which must be
   * `routes`; and the texts the fixture replied in the topic meanwhile, which it returns.
   */
  private async long(text: string, routes: readonly string[]): Promise<string[]> {
    await this.run.pass(BETWEEN_MS)
    const [calls, replies] = [this.run.feishu.http.taken.length, this.inTopic().length]
    const id = await this.say(text, this.topic.threadId)
    await waitFor(`${id} 是 delivered`, async () => {
      if (this.inbound(id)?.['state'] === 'delivered') return true
      await this.run.pass(CARD_GAP_MS)
      return undefined
    })
    const made = this.run.feishu.http.taken.slice(calls).filter((taken) => taken.route?.startsWith('card-') === true)
    assert.deepEqual(
      made.map((taken) => taken.route),
      routes,
    )
    return this.inTopic()
      .slice(replies)
      .flatMap((posted) => ('text' in posted.content ? [posted.content.text] : []))
  }

  /** Feishu's side, as the local fake Feishu keeps it. */
  private get side(): FeishuSide {
    return this.run.feishu.http.side
  }

  /** The one-to-one chat of the bot and the person: the main chat. */
  private get chat(): string {
    return this.side.chatOf(USER)
  }

  /** The fake session's topic, once it is made. */
  private get topic(): Thread {
    assert.ok(this.madeTopic !== undefined, 'the topic is made')
    return this.madeTopic
  }

  /** What the bot posted in the topic. */
  private inTopic(): Posted[] {
    return this.side.posted.filter((posted) => posted.threadId === this.topic.threadId)
  }

  /** The topic header cards the bot sent. */
  private headers(): Posted[] {
    return this.side.posted.filter((posted) => isDeepStrictEqual(posted.content, { card: headerCard() }))
  }

  /**
   * The person sends `text` in their chat with the bot, in the topic `threadId` or the main chat (null), as Feishu pushes
   * it over the long connection; Feishu's side keeps it, where its list API finds it. Resolves with its ID once the
   * plugin answered the push, which it does once the core took the message in.
   */
  private async say(text: string, threadId: string | null): Promise<string> {
    this.sent += 1
    const id = `om_acceptance_${String(this.sent)}`
    const at = this.run.now()
    this.side.place(id, this.chat, threadId)
    this.side.messages.push({
      message_id: id,
      chat_id: this.chat,
      ...(threadId === null ? {} : { thread_id: threadId }),
      msg_type: 'text',
      create_time: String(at),
      body: { content: JSON.stringify({ text }) },
      sender: { id: USER, id_type: 'open_id', sender_type: 'user' },
    })
    const incoming = { id, sender: USER, chatId: this.chat, threadId, text, at }
    assert.deepEqual(await this.run.feishu.ws.push(messageFrame(incoming, 'p2p')).answer, { code: 200 })
    return id
  }

  /** The person clicks the button of the card of the message `messageId`, whose value is `value`: the answer. */
  private async click(messageId: string, value: Json): Promise<Answer> {
    this.clicks += 1
    return this.run.feishu.ws.push(clickFrame({ operator: USER, messageId, value }, this.clicks)).answer
  }

  /** Waits until the message `id` is delivered. */
  private async delivered(id: string): Promise<void> {
    await this.until(`${id} 是 delivered`, () => this.inbound(id)?.['state'] === 'delivered')
  }

  /** Waits until the fixture's latest generation logged once more that the session is bound to its topic. */
  private async ensuredAgain(): Promise<void> {
    const next = this.ensured + 1
    await this.until('夹具的新一代又要了一次话题', () => this.mine('topic.ensured').length === next)
    this.ensured = next
  }

  /** The state of the `feishu` plugin's connection, as it reported it last. */
  private connection(): unknown {
    return this.run.bridge.status().plugins.find((plugin) => plugin.name === 'feishu')?.report?.['state']
  }

  /** The core's row of the message `id`. */
  private inbound(id: string): Record<string, unknown> | undefined {
    return this.rows('SELECT * FROM inbound WHERE key = ?', id)[0]
  }

  /** The fake session's binding, as the state store holds it. */
  private binding(): Record<string, unknown> | undefined {
    return this.rows('SELECT * FROM bindings WHERE session_id = ?', SESSION)[0]
  }

  /** The rows `sql` selects from the state store, read through a connection of the self-test's own. */
  private rows(sql: string, ...values: SQLInputValue[]): Record<string, unknown>[] {
    const db = new DatabaseSync(storeFile(this.run.dirs.state), { readOnly: true })
    try {
      return db
        .prepare(sql)
        .all(...values)
        .map((row) => ({ ...row }))
    } finally {
      db.close()
    }
  }

  /** The bridge's log lines of `event`, of `plugin` when given. */
  private lines(event: string, plugin?: string): Record<string, unknown>[] {
    return logLines(join(this.run.dirs.logs, LOG_FILE)).filter(
      (line) => line['event'] === event && (plugin === undefined || line['plugin'] === plugin),
    )
  }

  /** The details of the log lines of `event`, of `plugin` when given. */
  private details(event: string, plugin?: string): unknown[] {
    return this.lines(event, plugin).map((line) => line['detail'])
  }

  /** The acceptance fixture's log lines of `event`. */
  private mine(event: string): Record<string, unknown>[] {
    return this.lines(event, 'acceptance')
  }

  /** Waits until `holds`, asking again every few ms; fails saying what did not come, after WAIT_MS. */
  private async until(what: string, holds: () => boolean): Promise<void> {
    await waitFor(what, () => (holds() ? true : undefined))
  }
}

/**
 * Waits, in real time, until `find` finds something, asking again every few ms, and resolves with it; fails after
 * WAIT_MS, saying what did not come (`what`). `find` may be async, and let time pass on the bridge's clock as it asks.
 */
export async function waitFor<T>(what: string, find: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const end = Date.now() + WAIT_MS
  for (;;) {
    const found = await find()
    if (found !== undefined) return found
    if (Date.now() > end) throw new Error(`等了 ${String(WAIT_MS / 1000)} 秒还没有：${what}`)
    await sleep(5)
  }
}

/** Whether `value` is a record of fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
