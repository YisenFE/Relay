// What the pairing tests share (pair.test.ts, cli-pair.test.ts, feishu-cc-pair.test.ts): config.yaml as a person
// writes it, and one that does not validate; a bridge started in-process through its one entry with its plugin root at
// test/fixtures/pair-plugins/, whose `claimer` hands the test the core's `inbound` service (test/fixtures/claimer.ts)
// and whose `feishu` stands in for the Feishu plugin, connected unless the test says otherwise (pair-feishu.ts);
// a message in the main chat, as the Feishu plugin hands one to claim, so that a test sends a pairing code; and what
// `feishu-cc pair` prints, written out once for its tests in-process and as a process of its own.

import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Bridge, type BridgeOptions, newToken, startBridge } from '../src/host/bridge.ts'
import type { InboundService, Message } from '../src/host/contract.ts'
import { type BridgeDirs, runFiles } from '../src/host/paths.ts'
import { claimer } from './fixtures/claimer.ts'
import { pairFeishu } from './fixtures/pair-feishu.ts'
import { APP_ID, Exits, type FakeClock, fakeEvents, stopAtEnd } from './helpers.ts'

export const PAIR_ROOT = fileURLToPath(new URL('fixtures/pair-plugins/', import.meta.url))

/** When the bridges of the pairing tests start, on their fake clocks: a code issued then expires at 08:10:00 UTC. */
export const PAIR_START = Date.UTC(2026, 11, 9, 8, 0, 0)

/** Who the allowlist holds at the start. */
export const OLD = 'ou_old'

/** Who pairs. */
export const NEW = 'ou_new'

/** config.yaml written by hand: comments, another section, and `allowlist` as a block list. */
export function pairConfig(allowlist: readonly string[]): string {
  return [
    '# feishu-cc, written by hand',
    'takeover:',
    '  default_new: false # new sessions are not taken over',
    'security:',
    '  # who may talk to the bridge',
    '  allowlist:',
    ...allowlist.map((sender) => `    - ${sender}`),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

/** A configuration that does not validate: feishu.app_id is not written. */
export const UNPAIRABLE = 'security:\n  allowlist: [ou_old]\n'

/**
 * A message of `sender` in the main chat, created now on `clock`, with `text`, over a long connection up for a minute: a
 * live one (spec §4.4 step 3).
 */
export function message(clock: FakeClock, messageId: string, sender: string, text: string): Message {
  const now = clock.now()
  return {
    messageId,
    sender,
    chatId: 'oc_p2p',
    threadId: null,
    createTime: now,
    connectedAt: now - 60_000,
    text,
    attachments: [],
  }
}

/** The core's `inbound` service, as the latest generation of the fixture reached it. */
export function inbound(): InboundService {
  assert.ok(claimer.inbound, 'the claimer is set up')
  return claimer.inbound
}

/** Six digits that are not `code`. */
export function notCode(code: string, n: number): string {
  return String((Number(code) + n) % 1_000_000).padStart(6, '0')
}

/**
 * A bridge on `dirs` and `clock`, its plugin root the pairing fixtures' unless given, which the test starts and stops, and which is
 * stopped when the test ends. Like `feishu-cc run`'s, it makes a new admin token at each start and reads no mod token.
 */
export function pairBridge(
  t: TestContext,
  dirs: BridgeDirs,
  clock: FakeClock,
  pluginRoots: readonly string[] = [PAIR_ROOT],
): { start(): Promise<Bridge>; stop(): Promise<void> } {
  const events = fakeEvents()
  const exits = new Exits()
  const options: BridgeOptions = {
    dirs,
    pluginRoots,
    clock,
    tokens: { mod: undefined, admin: newToken },
    events,
    exit: exits.exit,
  }
  stopAtEnd(t, events, runFiles(dirs.state).lock)
  claimer.inbound = undefined
  pairFeishu.reset()
  return {
    start: async () => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      await made.idle()
      return made
    },
    stop: async () => {
      const exit = exits.next()
      events.emit('SIGTERM')
      assert.equal(await exit, 0)
    },
  }
}

/** The last line `feishu-cc pair` prints once it has a code: from then on it waits. */
export const WAITING = '正在等你发码……按 Ctrl-C 可以不等，码在有效期内照样能用。'

/** A configuration the pairing tests start with, the `feishu` plugin turned off. */
export const FEISHU_OFF = `${pairConfig([OLD])}plugins:\n  feishu: false\n`

/** What the real `feishu` plugin reports while the SDK reconnects by itself (spec §8.1 "连接状态"). */
export const DROPPED = {
  message: '飞书连接：断开，09:00:00 起；网络断了，开发包在自己重连',
  state: 'disconnected',
  at: '2026-12-09T08:00:00.000Z',
  reason: 'network',
}

/**
 * What `feishu-cc pair` prints (spec §3.5), line by line: `until` is when the code expires, as the time of day;
 * `connection`, the line of the Feishu plugin's connection when it is not connected.
 */
export const PRINTED = {
  issued: (code: string, until: string, connection?: string): string[] => [
    `配对码：${code}`,
    `在飞书里和机器人的单聊里发这 6 位数字，10 分钟内有效（到 ${until}）。配对成功后，白名单只留发码的这个人。`,
    ...(connection === undefined ? [] : [`${connection}。连上之后机器人才收得到你发的码。`]),
    WAITING,
  ],
  paired: (openId: string): string[] => [
    `配对成功：白名单现在只有 ${openId}。以后这个飞书账号发给机器人的消息，会交给这台电脑上的 feishu-cc。`,
  ],
  exhausted: ['配对码作废了：有人发来 5 次不对的 6 位数字。', '重新运行 feishu-cc pair 拿一个新码。'],
  expired: ['配对码过期了：10 分钟内没有收到它。', '重新运行 feishu-cc pair 拿一个新码。'],
  expiredWith: (connection: string): string[] => [
    '配对码过期了：10 分钟内没有收到它。',
    `可能的原因：${connection}`,
    '重新运行 feishu-cc pair 拿一个新码。',
  ],
  failed: (reason: string, file: string): string[] => [
    `配对没成功：写配置出错：${reason}`,
    `配置文件在 ${file}，处理好之后重新运行 feishu-cc pair。`,
  ],
  gone: [
    '配对码已不在了：桥接程序重启过，或者另一个 feishu-cc pair 换了新码。',
    '重新运行 feishu-cc pair 拿一个新码。',
  ],
  stopped: ['配对码已不在了：桥接程序停了，码随它作废。', '等桥接程序运行起来，再运行 feishu-cc pair 拿一个新码。'],
  stalled: (why: string): string[] => [
    `桥接程序停工了：${why}`,
    '没有发码。处理好上面的问题之后，重新运行 feishu-cc pair。',
  ],
  configInvalid: (problems: string, file: string): string[] => [
    `先修好配置文件：${problems}`,
    `没有发码。配置文件在 ${file}，改好之后重新运行 feishu-cc pair。`,
  ],
  notRunning: ['桥接程序没在运行', '先运行 feishu-cc install 装上并启动它；装过的话，feishu-cc doctor 会说哪里不对。'],
  feishuDown: (why: string): string[] => [
    `飞书插件没在运行，发来的码没人收：${why}`,
    '没有发码。处理好上面的问题之后，重新运行 feishu-cc pair；feishu-cc status 看得到飞书插件此刻怎样。',
  ],
  interrupted: (code: string, until: string): string[] => [
    `不等了。配对码 ${code} 在 ${until} 之前仍然有效：在飞书里发它照样能配对，机器人会在单聊里回复配对成没成。`,
  ],
  other: (status: number, body: string): string[] => [`桥接程序回答了 ${String(status)}：${body}`],
}
