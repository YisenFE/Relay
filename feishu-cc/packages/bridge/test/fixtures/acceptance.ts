// What the acceptance fixture (test/fixtures/acceptance-plugins/acceptance/, M5 ticket 33; spec §19 "M5 的验收运行器")
// shares with the self-test of the acceptance run (test/acceptance-run.ts): the fake session it registers, the agent
// kind it adapts, the name of its button's action, and what it sends to Feishu, written once, so that the self-test
// finds on Feishu's side what the fixture sent. What it sends is what the person on the test app reads.

import type { CardAnswer, Json, Registration } from '../../src/host/contract.ts'
import { isObject, type JsonObject } from '../../src/plugins/feishu/api.ts'
import type { Card, HistoryPage } from '../../src/plugins/feishu/contract.ts'

/** The agent kind the fixture adapts: the key it taps `agent.adapter` with. */
export const AGENT = 'acceptance'

/** The fake session's ID: fixed, so that every generation of the fixture registers the same session, its binding kept. */
export const SESSION = 'acceptance-session'

/** The one instance the fake session has, which confirms its commands (protocol rule 5). */
export const INSTANCE = 'acceptance-instance'

/** The action name of the button on the fixture's card (spec §8.7 "按钮的动作名"), its key on `card.action`. */
export const FLIP = 'acceptance.flip'

/** What the fixture registers (sessions.upsert): a terminal session of its agent, at paths of no real one. */
export const REGISTRATION: Registration = {
  sessionId: SESSION,
  agent: AGENT,
  configDir: '/acceptance/.claude',
  cwd: '/acceptance/project',
  transcriptPath: `/acceptance/.claude/projects/acceptance/${SESSION}.jsonl`,
  kind: 'terminal',
  name: '验收用的假会话',
  capabilities: [],
}

/** The three words the fixture takes as commands, besides the long stream's (LONG); anything else it echoes. */
export const COMMANDS = { card: '卡片', stream: '流式', history: '历史' } as const

/** The fixed sentence replied to the topic's header card, which opens the topic (spec §8.4). */
export const OPENING = '话题开好了。在这里发一句话，会回“收到：<原文>”；发“卡片”“流式”“历史”，试三个命令。'

/** What the fixture answers a sentence with, in its topic. */
export function echoOf(text: string): string {
  return `收到：${text}`
}

/** A JSON 2.0 card with a title and `elements`. */
function card(title: string, elements: readonly Json[]): Card {
  return { schema: '2.0', header: { title: { tag: 'plain_text', content: title } }, body: { elements } }
}

/** The title of the topic's header card. */
export const HEADER_TITLE = 'feishu-cc 验收：假会话'

/** The topic's header card: the simplest one, which names the session (spec §8.4). */
export function headerCard(): Card {
  const text = `会话 ID：${SESSION}\n这个话题由验收运行器建，在里面回话的是验收夹具，不是 Claude Code。`
  return card(HEADER_TITLE, [{ tag: 'markdown', content: text }])
}

/** The card of the command 卡片, its button clicked `clicks` times so far: each click puts the next one in its place. */
export function buttonCard(clicks: number): Card {
  const first = clicks === 0
  const text = first
    ? '点下面的按钮：会弹出一个提示，这张卡片换成新的一张。'
    : `按钮点过 ${String(clicks)} 次，这是换上的第 ${String(clicks)} 张卡片。`
  const button = {
    tag: 'button',
    type: 'primary',
    text: { tag: 'plain_text', content: first ? '点我' : '再点一次' },
    behaviors: [{ type: 'callback', value: { action: FLIP, clicks } }],
  }
  return card('feishu-cc 验收：按钮', [{ tag: 'markdown', content: text }, button])
}

/**
 * The count `key` of a button's `value`: by default how many times the button had been clicked when its card was drawn
 * (`clicks`); 0 for a value that does not say.
 */
export function clicksOf(value: Json, key = 'clicks'): number {
  const clicks = isObject(value) ? value[key] : undefined
  return typeof clicks === 'number' && Number.isSafeInteger(clicks) && clicks >= 0 ? clicks : 0
}

/** What a click on the button of `buttonCard(clicks)` answers: a toast, and the next card in its place. */
export function flipped(clicks: number): CardAnswer {
  const next = clicks + 1
  return { toast: { kind: 'success', text: `按钮生效了：卡片换成了第 ${String(next)} 张` }, card: buttonCard(next) }
}

/** The element_id of the text element the stream's frames write (spec §8.8 "`stream` 的句柄"). */
export const PROGRESS = 'progress'

/** The stream's lines, one more on each frame. */
const LINES = [
  '第 1 帧：开始写。',
  '第 2 帧：这一帧只改这段文字。',
  '第 3 帧：还是只改文字。',
  '第 4 帧：这一帧还在下面加了一个组件，整张卡片一起更新。',
  '第 5 帧：写完了，接着关掉流式模式。',
]

/** The frame from which the stream's card has a second element. */
const ADDED_ON = 3

/** How many frames the stream writes: the first, which `stream` sends, and the rest, each written once the one before is. */
export const FRAMES = LINES.length

/**
 * The `n`-th frame of the stream's card, from 0: each writes one more line into its PROGRESS element, so that Feishu
 * takes it as a text written; but frame ADDED_ON adds an element too, which takes the whole card.
 */
export function streamFrame(n: number): Card {
  const progress = { tag: 'markdown', element_id: PROGRESS, content: LINES.slice(0, n + 1).join('\n') }
  const added = n >= ADDED_ON ? [{ tag: 'markdown', content: '这个组件是第 4 帧加上的。' }] : []
  return card('feishu-cc 验收：流式卡片', [progress, ...added])
}

/**
 * The commands of the long stream (M5 ticket 34): what ticket 28 left to see on Feishu itself (spec §8.8 "`stream` 的句
 * 柄"), through the plugin's own handle. 长流式 sends a streaming card with a button and keeps its handle open, as card
 * #n of the generation; the others act on card #n when the command ends in that number, else on the newest: 接着写
 * writes one more line (a text write), 整卡写 adds an element (a whole card, streaming_mode true), 连写 writes BURST
 * lines one after another (to click the button while they go), 关流式 turns streaming off.
 */
export const LONG = { open: '长流式', write: '接着写', whole: '整卡写', burst: '连写', close: '关流式' } as const

/** What a long stream command asks for: which, and of which card, by its number (the newest when it gives none). */
export type LongCommand =
  | { readonly op: 'open' }
  | { readonly op: 'write' | 'whole' | 'burst' | 'close'; readonly n: number | undefined }

/** `text` as a long stream command, or undefined for any other text. */
export function longCommand(text: string): LongCommand | undefined {
  const match = /^(长流式|接着写|整卡写|连写|关流式)\s*(\d+)?$/.exec(text.trim())
  if (match === null) return undefined
  const [, word, number] = match
  if (word === LONG.open) return number === undefined ? { op: 'open' } : undefined
  const ops = { [LONG.write]: 'write', [LONG.whole]: 'whole', [LONG.burst]: 'burst', [LONG.close]: 'close' } as const
  const op = ops[word as keyof typeof ops]
  return { op, n: number === undefined ? undefined : Number(number) }
}

/** How many lines 连写 writes, one write each, the next once the one before is in. */
export const BURST = 40

/**
 * How long the handler of a long stream's button holds its answer, in ms, when the button's value asks it to (`hold`):
 * the cards the fixture sends ask for HOLD_MS, so that a write while the card's interaction is open meets it (ticket
 * 28's 200810); the self-test clicks without it.
 */
export const HOLD_MS = 2000

/** The action name of the button on a long stream's card, its key on `card.action`. */
export const LONG_CLICK = 'acceptance.long-click'

/** The toast a click on a long stream's button answers with. */
export const LONG_TOAST = '长流式卡片上的按钮：点到了'

/**
 * Card #`n` of the long stream: its lines in the PROGRESS element, `added` more elements under it (each 整卡写 adds
 * one), and a button whose value names the card.
 */
export function longCard(n: number, lines: readonly string[], added: number): Card {
  const progress = { tag: 'markdown', element_id: PROGRESS, content: lines.join('\n') }
  const more = Array.from({ length: added }, (_, i) => ({
    tag: 'markdown',
    content: `第 ${String(i + 1)} 个整卡写加上的组件。`,
  }))
  const button = {
    tag: 'button',
    type: 'default',
    text: { tag: 'plain_text', content: '点一下（流式中只回提示）' },
    behaviors: [{ type: 'callback', value: { action: LONG_CLICK, n, hold: HOLD_MS } }],
  }
  return card(`feishu-cc 验收：长流式 #${String(n)}`, [progress, ...more, button])
}

/** What a click on the button of a long stream's card answers: a toast, and the card as it is now, when there is one. */
export function longClicked(now: Card | undefined): CardAnswer {
  const toast = { kind: 'info', text: LONG_TOAST } as const
  return now === undefined ? { toast } : { toast, card: now }
}

/** What the fixture replies once a long stream command on card #`n` ended: done, or why it failed. */
export function longText(n: number, op: LongCommand['op'], failed?: string): string {
  const what = { open: LONG.open, write: LONG.write, whole: LONG.whole, burst: LONG.burst, close: LONG.close }[op]
  const head = `长流式 #${String(n)}：${what}`
  return failed === undefined ? `${head}，写进去了。` : `${head}，没写进去：${failed}`
}

/** How many of a page's messages the answer to 历史 shows, and how many characters of each. */
const SHOWN = 3
const LONGEST = 40

/** What the fixture answers 历史 with: how many messages the first page of its topic holds, and the newest few. */
export function historyText(page: HistoryPage): string {
  const more = page.cursor === null ? '' : '，后面还有'
  const newest = page.messages.slice(0, SHOWN).map((message, i) => `${String(i + 1)}. ${line(message)}`)
  const head = `历史：这个话题第一页有 ${String(page.messages.length)} 条消息${more}。最新的 ${String(newest.length)} 条：`
  return [head, ...newest].join('\n')
}

/** A message of a page as one line: who sent it, and its text, or its type for one that is not text. */
function line(message: Json): string {
  const item = isObject(message) ? message : {}
  const sender = item['sender']
  const who = isObject(sender) && sender['sender_type'] === 'app' ? '机器人' : '用户'
  const text = textOf(item)
  return `${who}：${text.length > LONGEST ? `${text.slice(0, LONGEST)}……` : text}`
}

/** The text of a message item of the list API; for any other message, its type in brackets. */
function textOf(item: JsonObject): string {
  const type = item['msg_type']
  const body = item['body']
  const content = isObject(body) ? body['content'] : undefined
  const parsed = type === 'text' && typeof content === 'string' ? parsedText(content) : undefined
  return parsed ?? `[${typeof type === 'string' ? type : '消息'}]`
}

/** The text of a text message's content, `{"text": …}` as JSON; undefined for content of another shape. */
function parsedText(content: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(content)
    return isObject(parsed) && typeof parsed['text'] === 'string' ? parsed['text'] : undefined
  } catch {
    return undefined
  }
}
