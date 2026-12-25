// The slash commands answered without the terminal (spec §7.5): what the mod reports Claude Code counts of a session,
// kept in the plugin's store, and what `/status`, `/usage`, `/cost` and `/context` answer from it through
// `agent.adapter`, as the person reads it. And how a moment is said (src/ui/time.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventsPath, type Figures } from '@feishu-cc/mod/protocol'
import type { Answer } from '../src/host/contract.ts'
import { momentText } from '../src/ui/time.ts'
import { registrationOf, type World, world } from './claude-code-world.ts'

process.env['TZ'] = 'Asia/Shanghai'

const HOUR_MS = 3_600_000

/** Wednesday, 9 December 2026, 16:00 in Shanghai: where the fake clock starts. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

const FIGURES: Figures = {
  at: T,
  model: 'claude-opus-5-6[1m]',
  version: '2.1.358',
  mode: 'plan',
  context: { window: 1_000_000, tokens: 45_231, percent: 5 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-12-09T10:00:00.000Z' },
    { kind: 'seven_day', percentUsed: 41, resetsAt: '2026-12-12T01:00:00.000Z' },
  ],
  costUsd: 1.234,
  startedAt: T - 20 * HOUR_MS,
}

/** A bridge with `s-1` open in a terminal. */
async function opened(t: Parameters<typeof world>[0]): Promise<World> {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  return w
}

async function reports(w: World, figures: Figures, seq = 1): Promise<void> {
  await w.call(eventsPath('s-1'), { instanceId: 'i-1', events: [{ seq, kind: 'figures', figures }] })
}

/** What `text` is answered with: its title, a line for each fact, and the note; undefined when it is not answered. */
async function answerTo(w: World, text: string, sessionId = 's-1'): Promise<string[] | undefined> {
  const came = await w.adapter('claude-code', { op: 'answer', sessionId, text })
  if (came === true || came === undefined) return undefined
  const { answer } = came as { readonly answer: Answer }
  return [answer.title, ...answer.facts.map(({ label, value }) => `${label}：${value}`), answer.note]
}

test('/status, in any case, says which session it is, where it stands, and what Claude Code last counted', async (t) => {
  const w = await opened(t)
  await reports(w, FIGURES)
  w.via().takeover.set('s-1', true, 'test')
  const said = [
    '会话状态',
    '会话：work · s-1',
    '会话 ID：s-1',
    '目录：/work',
    '终端：终端开着',
    '接管：已接管',
    '模型：claude-opus-5-6[1m]',
    'Claude Code：2.1.358',
    '权限模式：计划模式',
    '上下文：已用 45.2K，共 1M tokens（5%）',
    '5 小时额度：已用 23.5%，今天 18:00 重置',
    '7 天额度：已用 41%，周六 09:00 重置',
    '数据截至 16:00，每次回答之后更新',
  ]
  assert.deepEqual(await answerTo(w, '/status'), said)
  assert.deepEqual(await answerTo(w, ' /Status '), said)
})

test('/usage and /cost say the limits, the context and the estimated cost; /context the context', async (t) => {
  const w = await opened(t)
  await reports(w, FIGURES)
  const usage = [
    '用量',
    '5 小时额度：已用 23.5%，今天 18:00 重置',
    '7 天额度：已用 41%，周六 09:00 重置',
    '上下文：已用 45.2K，共 1M tokens（5%）',
    '这个会话的费用：约 $1.23（按 API 价格估算，不是账单），从 昨天 20:00 算起',
    '数据截至 16:00，每次回答之后更新',
  ]
  assert.deepEqual(await answerTo(w, '/usage'), usage)
  assert.deepEqual(await answerTo(w, '/cost'), usage)
  assert.deepEqual(await answerTo(w, '/context'), [
    '上下文',
    '上下文：已用 45.2K，共 1M tokens（5%）',
    '模型：claude-opus-5-6[1m]',
    '数据截至 16:00，每次回答之后更新',
  ])
})

test('with an argument, any other command, and for a session not registered: left to the terminal', async (t) => {
  const w = await opened(t)
  await reports(w, FIGURES)
  assert.equal(await answerTo(w, '/context all'), undefined)
  assert.equal(await answerTo(w, '/compact'), undefined)
  assert.equal(await answerTo(w, '/constructor'), undefined)
  assert.equal(await answerTo(w, '/status', 'gone'), undefined)
})

test('before the mod reported any, what the core knows is shown, and that the rest has not come', async (t) => {
  const w = await opened(t)
  const none = '还没有收到这个会话的模型、上下文、额度和费用。终端连上时、每次回答之后会报过来，稍后再发一次。'
  assert.deepEqual(await answerTo(w, '/status'), [
    '会话状态',
    '会话：work · s-1',
    '会话 ID：s-1',
    '目录：/work',
    '终端：终端开着',
    '接管：没有接管',
    none,
  ])
  assert.deepEqual(await answerTo(w, '/usage'), ['用量', none])
  assert.deepEqual(await answerTo(w, '/context'), ['上下文', none])
})

test('a session that has not answered yet, off a subscription, in a mode and with a limit not known here', async (t) => {
  const w = await opened(t)
  const { costUsd: _, ...rest } = FIGURES
  const bare: Figures = { ...rest, mode: 'odd', context: { window: 200_000 }, rateLimits: [] }
  await reports(w, bare)
  assert.deepEqual((await answerTo(w, '/usage'))?.slice(1, -1), [
    '额度：没有读到（不是订阅账号，或者还没有回答过）',
    '上下文：还没有回答过，窗口 200K',
  ])
  assert.ok((await answerTo(w, '/status'))?.includes('权限模式：odd'))
  const { mode: __, ...unsaid } = bare
  const context = { window: 200_000, tokens: 850 }
  await reports(w, { ...unsaid, context, rateLimits: [{ kind: 'odd_limit', percentUsed: 3 }] }, 2)
  assert.deepEqual((await answerTo(w, '/usage'))?.slice(1, -1), [
    'odd_limit：已用 3%',
    '上下文：已用 850，共 200K tokens',
  ])
  assert.ok(!(await answerTo(w, '/status'))?.some((line) => line.startsWith('权限模式')))
})

test('the latest figures outlast the terminal and the bridge, saying since when they are, and a limit reset since is not shown as used; forgotten, the session has none', async (t) => {
  const w = await opened(t)
  const [fiveHours, sevenDays] = FIGURES.rateLimits
  assert.ok(fiveHours !== undefined && sevenDays !== undefined)
  const rateLimits = [{ ...fiveHours, resetsAt: '2026-12-08T10:00:00.000Z' }, sevenDays]
  const yesterday = { ...FIGURES, at: T - 24 * HOUR_MS, startedAt: T - 44 * HOUR_MS, rateLimits }
  await reports(w, { ...yesterday, model: 'an older one' })
  await reports(w, yesterday, 2)
  await w.leave('i-1')
  await w.restart()
  assert.deepEqual(await answerTo(w, '/usage'), [
    '用量',
    '5 小时额度：昨天 18:00 已重置，之后还没有新数据',
    '7 天额度：已用 41%，周六 09:00 重置',
    '上下文：已用 45.2K，共 1M tokens（5%）',
    '这个会话的费用：约 $1.23（按 API 价格估算，不是账单），从 12月7日 20:00 算起',
    '数据截至 昨天 16:00，每次回答之后更新',
  ])
  assert.deepEqual(w.stored().get('figures:s-1'), yesterday)
  w.via().sessions.forget('s-1')
  await w.idle()
  assert.equal(w.stored().get('figures:s-1'), undefined)
})

test('a moment is said by its day: yesterday, today, tomorrow, the weekday within six days, else the date', () => {
  const day = 24 * HOUR_MS
  assert.deepEqual(
    [-2, -1, 0, 1, 2, 6, 7].map((days) => momentText(T + days * day, T)),
    ['12月7日 16:00', '昨天 16:00', '今天 16:00', '明天 16:00', '周五 16:00', '周二 16:00', '12月16日 16:00'],
  )
  assert.equal(momentText(T + 8 * HOUR_MS, T), '明天 00:00')
})

test('/model and /effort sent alone are answered with what they take, a command each; not before the models are known, nor with an argument', async (t) => {
  const w = await opened(t)
  const choicesOf = async (text: string): Promise<string[] | undefined> => {
    const came = await w.adapter('claude-code', { op: 'answer', sessionId: 's-1', text })
    return (came as { readonly answer?: Answer }).answer?.choices?.map(({ command }) => command)
  }
  assert.equal(await choicesOf('/model'), undefined)
  assert.deepEqual(await choicesOf('/effort'), [
    '/effort auto',
    '/effort low',
    '/effort medium',
    '/effort high',
    '/effort xhigh',
    '/effort max',
  ])
  await reports(w, { ...FIGURES, models: ['default', 'opus'] })
  assert.deepEqual(await choicesOf('/Model'), ['/model default', '/model opus'])
  assert.deepEqual((await answerTo(w, '/model'))?.slice(0, 2), ['切换模型', '现在：claude-opus-5-6[1m]'])
  assert.equal(await choicesOf('/model opus'), undefined)
  const noteOf = async (text: string): Promise<string> => JSON.stringify(await answerTo(w, text))
  assert.match(await noteOf('/model'), /也会成为以后新会话的默认/)
  assert.match(await noteOf('/effort'), /max 只管这个会话，auto 是回到模型自己的默认/)
})
