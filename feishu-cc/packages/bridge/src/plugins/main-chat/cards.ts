// The cards of the one-to-one chat (spec §15.3): the list of sessions, the selector a message waits on, the bridge's
// status and the help. Pure functions of what the core and the host say.

import { basename } from 'node:path'
import type { AdminStatus, HostNotice, Inbound, PluginView, Session } from '../../host/contract.ts'
import {
  brief,
  button,
  card,
  divider,
  type Element,
  listed,
  markdown,
  note,
  plain,
  row,
  type Topic,
  topicButton,
} from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'
import { quote } from '../inbound/cards.ts'

/** The actions of this plugin's buttons; `takeover.*` and `new-session.open` are the plugins' they name. */
export const ACTIONS = {
  pick: 'main-chat.pick',
  refresh: 'main-chat.refresh',
  topic: 'main-chat.topic',
  page: 'main-chat.page',
  takeover: 'takeover.on',
  release: 'takeover.off',
  newSession: 'new-session.open',
} as const

/** How many sessions a page of a card lists. */
export const PAGE = 5

/** A session as the chat shows it: what the core has of it, whether it is taken over, and its topic when it has one. */
export interface Listed {
  readonly session: Session
  readonly takenOver: boolean
  readonly topic: Topic | undefined
}

/** How much of a session's name a line shows. */
const NAMED = 40

const ACTIVITY: Readonly<Record<NonNullable<Session['state']>, string>> = {
  busy: '正在执行',
  waiting: '在等你操作',
  idle: '空闲',
}

/** What a session is doing, or why it cannot be reached. */
export function stateOf({ liveness, state }: Pick<Session, 'liveness' | 'state'>): string {
  if (liveness === null) return '还不知道状态'
  if (liveness === 'detached') return '终端已关，发消息会在后台接上'
  if (liveness === 'blocked') return '开着的终端没在用 feishu-cc'
  return state === null ? '开着' : ACTIVITY[state]
}

/** The sessions as a card lists them: those open first, then those used last. */
export function ordered(sessions: readonly Listed[]): readonly Listed[] {
  const isOpen = ({ session }: Listed): boolean => session.liveness === 'attached'
  return sessions.toSorted((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.session.lastSeen - a.session.lastSeen)
}

/** What tells a session from the others: its name, then where it is, unless the name says so, and what it does. */
function described({ session, takenOver }: Listed, marked: boolean): Element {
  const { name, cwd, sessionId } = session
  const [directory, id] = [basename(cwd), sessionId.slice(0, 8)]
  // Without a name, the start of its ID is all that tells it from another of its directory: it is never cut.
  const title = name === null ? `${brief(directory, NAMED - id.length)} · ${id}` : brief(name, NAMED)
  const where = name === null ? [] : [directory, id]
  const mark = marked && takenOver ? '（接管中）' : ''
  const under = plain([...where, stateOf(session)].join(' · '))
  return markdown(`**${plain(title)}**${mark}\n<font color='grey'>${under}</font>`)
}

/** One page of `sessions`, and the buttons to the others, of `action` with `args`; the last page for one past it. */
function paged(
  sessions: readonly Listed[],
  { page, action, args }: { readonly page: number; readonly action: string; readonly args: Args },
  line: (listed: Listed) => Element,
): readonly Element[] {
  const pages = Math.max(1, Math.ceil(sessions.length / PAGE))
  const at = Math.min(Math.max(page, 1), pages)
  const lines = ordered(sessions)
    .slice((at - 1) * PAGE, at * PAGE)
    .map(line)
  if (pages === 1) return lines
  const turns = [
    ...(at > 1 ? [button('上一页', action, { ...args, page: at - 1 })] : []),
    ...(at < pages ? [button('下一页', action, { ...args, page: at + 1 })] : []),
  ]
  const where = `第 ${String(at)} 页，共 ${String(pages)} 页，${String(sessions.length)} 个会话`
  return [...lines, note(where), row(...turns)]
}

type Args = Readonly<Record<string, string | number>>

/** The buttons of a session of `/list`; one whose topic is not made yet has it made before it can be opened. */
function choices({ session: { sessionId }, takenOver, topic }: Listed, here: Args): readonly Element[] {
  if (!takenOver) return [button('接管', ACTIONS.takeover, { sessionId }, 'primary')]
  const way =
    topic === undefined ? button('查看话题', ACTIONS.topic, { sessionId, ...here }) : topicButton('查看话题', topic)
  return [way, button('停止接管', ACTIONS.release, { sessionId })]
}

/** The answer to `/list`, its page `page`. `at` makes the buttons of each rendering their own, as `selectorCard`'s. */
export function listCard(sessions: readonly Listed[], at: number, page = 1): Card {
  const title = '会话'
  if (sessions.length === 0)
    return card(
      [
        markdown('还没有会话。在电脑上开一个 Claude Code，它就会出现在这里。'),
        note('只有电脑上 config.yaml 的 security.dirs 列出的目录里的会话会出现。'),
      ],
      { title },
    )
  const lines = paged(sessions, { page, action: ACTIONS.page, args: { at } }, (one) =>
    listed(described(one, true), choices(one, { at, page })),
  )
  return card(lines, { title, summary: `${String(sessions.length)} 个会话` })
}

/** How a selector is drawn: when, on which page, and with what to say went wrong with the session picked before. */
export interface Drawn {
  readonly at: number
  readonly page?: number
  readonly trouble?: string
}

/**
 * The selector `message` waits on: a line for each session taken over (`sessions`), a page at a time. `at` makes the
 * buttons of each rendering their own, since the core drops the same button pressed twice within 10 seconds (spec §4.4
 * "去重").
 */
export function selectorCard(message: Inbound, sessions: readonly Listed[], { at, page = 1, trouble }: Drawn): Card {
  const { key } = message
  const picks = paged(
    sessions.filter(({ takenOver }) => takenOver),
    { page, action: ACTIONS.refresh, args: { key, at } },
    (one) =>
      listed(described(one, false), [
        button('发给它', ACTIONS.pick, { key, sessionId: one.session.sessionId, at }, 'primary'),
      ]),
  )
  const none = '还没有接管中的会话。点“新建会话”开一个，或者发 /list 接管一个，再回来点“刷新”。'
  return card(
    [
      markdown(plain(quote(message))),
      ...(trouble === undefined ? [] : [markdown(plain(trouble))]),
      ...(picks.length === 0 ? [markdown(none)] : picks),
      row(button('新建会话', ACTIONS.newSession, { key, at }), button('刷新', ACTIONS.refresh, { key, at })),
    ],
    { title: '发给哪个会话？', summary: '选一个会话' },
  )
}

const PLUGIN_STATES: Readonly<Record<string, string>> = {
  degraded: '部分可用',
  inactive: '没有启动',
  failed: '启动失败',
  disabled: '已停用',
}

/** A plugin that does not run as it should, and why. */
function troubled({ name, state, reason, held }: PluginView): string {
  const why = held?.message ?? reason
  return `${name}：${PLUGIN_STATES[state] ?? state}${why === null ? '' : `（${why}）`}`
}

/** How many of the recent problems `/status` shows. */
const PROBLEMS = 5

/** The answer to `/status`: the bridge, its connection to Feishu, the sessions, the plugins, and what went wrong lately. */
export function statusCard(
  { bridge, plugins, problems }: Pick<AdminStatus, 'bridge' | 'plugins' | 'problems'>,
  sessions: readonly Listed[],
): Card {
  const takenOver = sessions.filter((session) => session.takenOver)
  const down = plugins.filter(({ state }) => state !== 'active')
  const feishu = plugins.find(({ name }) => name === 'feishu')?.report?.message ?? '连接情况未知'
  const lately = problems.slice(-PROBLEMS).map(({ time, message }) => `${localTime(time)} ${message}`)
  return card(
    [
      markdown(plain(`桥接程序在运行，版本 ${bridge.version}，${localTime(bridge.startedAt)} 启动`)),
      markdown(plain(`飞书：${feishu}`)),
      markdown(`会话：${String(sessions.length)} 个，接管中 ${String(takenOver.length)} 个`),
      markdown(plain(down.length === 0 ? '插件：都正常' : `插件：\n${down.map(troubled).join('\n')}`)),
      ...(lately.length === 0 ? [] : [divider(), note(plain(`最近的问题：\n${lately.join('\n')}`))]),
    ],
    { title: '状态', tone: down.length === 0 ? 'green' : 'orange' },
  )
}

/** A moment of the status summary (ISO 8601, UTC) in the computer's own time zone. */
export function localTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { hour12: false })
}

/** The answer to `/help`. */
export function helpCard(): Card {
  const lines = [
    '**在这里（单聊）**',
    '/list：列出电脑上的会话，点“接管”就能在飞书里用它',
    '/next：打开叫号机，看哪些会话在等你、要你做什么',
    '/new：在电脑上开一个新会话，选目录、写第一句话；也可以直接写成“/new 第一句话”',
    '/settings：改显示多少、要不要短消息提醒、新会话要不要自动接管',
    '/status：桥接程序、飞书连接和插件的状态',
    '/help：这份说明',
    '发别的话：选一个会话发给它，或者用它开一个新会话',
    '',
    '**在会话的话题里**',
    '直接发文字、图片或文件，就是对 Claude 说话；会话正忙时会排队',
    '以 / 开头的是 Claude Code 的命令，如 /compact；想原样发一句以 / 开头的话，写成 //',
    '在话题里发 /new 和 /clear 一样：这个话题换成一段新对话，不会另开会话',
    '排队时撤回消息，等于取消它',
  ]
  return card([markdown(lines.join('\n'))], { title: '怎么用' })
}

/** A notice of the host. */
export function hostNoticeCard({ time, message }: HostNotice): Card {
  return card([markdown(plain(message)), note(localTime(time))], {
    title: 'feishu-cc 提示',
    tone: 'orange',
    summary: brief(message, 60),
  })
}
