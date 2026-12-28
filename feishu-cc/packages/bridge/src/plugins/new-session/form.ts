// The form a new session is opened with from Feishu (spec §15.1): a directory, chosen from a list or typed, and the
// first message. Pure functions, but for `isDirectory`, which asks the file system.

import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { expandHome } from '../../host/dirs.ts'
import type { CardAction, Inbound, Session, SpawnForm } from '../../host/contract.ts'
import {
  button,
  card,
  type Element,
  form,
  input,
  INPUT_LIMIT,
  markdown,
  note,
  plain,
  select,
  submit,
  typed,
} from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'
import { quote } from '../inbound/cards.ts'

/** The actions of the form's buttons; `main-chat.refresh` is the `main-chat` plugin's, and brings its selector back. */
export const ACTIONS = { open: 'new-session.open', submit: 'new-session.submit', back: 'main-chat.refresh' } as const

/** How many directories the form lists. */
export const LISTED = 20

/** The message a form was opened with: `/new` and what follows it, or one that waits on the session selector. */
export interface Origin {
  readonly key: string
  /** The message itself when it is the selector's: it becomes the session's first one, with what it carries. */
  readonly waiting: Inbound | undefined
  /** The words it gives the first message. */
  readonly text: string
}

/** What the form knows of the computer: its home directory, and in which directories a session may be opened. */
export interface Computer {
  readonly home: string
  readonly admits: (cwd: string) => boolean
}

/** What the person filled in, as they did. */
export interface Filled {
  readonly dir: string
  readonly path: string
  readonly text: string
}

export function originOf(row: Inbound): Origin {
  const { key, kind, text } = row
  if (kind !== 'chat_command') return { key, waiting: row, text }
  return { key, waiting: undefined, text: text.trim().replace(/^\S+\s*/, '') }
}

/** The words of `origin` when they are too long for an input: the form then quotes them, and sends them as they are. */
function longText(origin: Origin | undefined): string | undefined {
  return origin !== undefined && origin.text.length > INPUT_LIMIT ? origin.text : undefined
}

/** What a form opened with `origin` and `filled` in asks for, in the core's terms; or what is wrong with it. */
export function asked(
  origin: Origin | undefined,
  filled: Filled,
  { home, admits }: Computer,
): Pick<SpawnForm, 'messageId' | 'cwd' | 'text'> | { readonly trouble: string } {
  const found = directoryOf(filled, { home, admits })
  if ('trouble' in found) return found
  const text = longText(origin) ?? filled.text
  if (text === '' && !withFiles(origin)) return { trouble: '还没有写第一句话。' }
  return { messageId: origin?.waiting?.key ?? null, cwd: found.cwd, text }
}

/** Whether the first message brings pictures or files along. */
function withFiles(origin: Origin | undefined): boolean {
  return origin?.waiting !== undefined && origin.waiting.attachments.length > 0
}

/** What a submitted form holds. */
export function filledIn({ form: fields }: CardAction): Filled {
  return { dir: typed(fields, 'dir'), path: typed(fields, 'path'), text: typed(fields, 'text') }
}

/**
 * The directories to offer: the configured ones, then those of the sessions, the latest first, that are still there;
 * none that is not let into Feishu.
 */
export function directories(
  configured: readonly string[],
  sessions: readonly Session[],
  { home, admits }: Computer,
): string[] {
  const recent = sessions.toSorted((a, b) => b.lastSeen - a.lastSeen).map(({ cwd }) => cwd)
  const all = new Set([
    ...configured.map((dir) => expandHome(dir, home)),
    ...new Set(recent).values().filter(isDirectory),
  ])
  return [...all].filter(admits).slice(0, LISTED)
}

/** Whether `path` is a directory the bridge can see; one the system keeps from it is none. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The directory `filled` names, a typed one before a chosen one; or what is wrong with it. */
export function directoryOf(
  { dir, path }: Filled,
  { home, admits }: Computer,
): { readonly cwd: string } | { readonly trouble: string } {
  const named = path === '' ? dir : path
  if (named === '') return { trouble: '还没有选目录：选一个，或者填一个路径。' }
  if (!isAbsolute(named) && named !== '~' && !named.startsWith('~/'))
    return { trouble: `目录要写完整的路径，以 / 或 ~/ 开头：${named}` }
  const cwd = expandHome(named, home)
  if (!isDirectory(cwd)) return { trouble: `电脑上找不到这个目录：${named}。改对了再提交。` }
  return admits(cwd) ? { cwd } : { trouble: `这个目录没有设为可以进飞书：${named}。${HOW_TO_LET_IN}` }
}

const HOW_TO_LET_IN = '要用它，在电脑上把它加进 config.yaml 的 security.dirs。'

/** What a form shows. */
export interface FormState {
  readonly origin: Origin | undefined
  readonly dirs: readonly string[]
  readonly filled: Filled
  readonly home: string
  /** Makes the buttons of each rendering their own, since the core drops the same one pressed twice in 10 seconds. */
  readonly at: number
  /** What was wrong with it as it was submitted. */
  readonly trouble?: string
}

/** The form. */
export function formCard({ origin, dirs, filled, home, at, trouble }: FormState): Card {
  const key = origin?.key ?? null
  const options = dirs.map((dir) => ({ text: shortened(dir, home), value: dir }))
  const pathLabel = options.length === 0 ? '目录' : '或者填一个别的目录'
  const fields: Element[] = [
    ...(options.length === 0 ? [] : [markdown('**目录**'), select('dir', options, { value: filled.dir })]),
    input('path', { label: pathLabel, placeholder: '如 ~/work/project', value: filled.path }),
    ...messageField(origin, filled),
    submit('开始', ACTIONS.submit, { key, at }, 'primary'),
  ]
  return card(
    [
      ...(trouble === undefined ? [] : [markdown(`<font color='red'>${plain(trouble)}</font>`)]),
      form('new_session', fields),
      note('目录要能进飞书（电脑上 config.yaml 的 security.dirs），并且先用 claude 打开过一次、接受了信任提示。'),
      ...(origin?.waiting !== undefined ? [button('改选已有的会话', ACTIONS.back, { key, at })] : []),
    ],
    { title: '新建会话', summary: '新建会话' },
  )
}

/** Where the first message is written; one too long to edit there, or that only carries files, is quoted. */
function messageField(origin: Origin | undefined, { text }: Filled): readonly Element[] {
  const long = longText(origin)
  if (long !== undefined)
    return [markdown(plain(`第一句话（太长，原样发送）：${quote({ text: long, attachments: [] })}`))]
  const label = withFiles(origin) ? '第一句话（你发的图片或文件会一起带上）' : '第一句话'
  return [input('text', { label, placeholder: '要 Claude 做什么', value: text, rows: 4 })]
}

/** `dir` as the person knows it: `~` for the home directory. */
export function shortened(dir: string, home: string): string {
  return dir === home || dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : dir
}
