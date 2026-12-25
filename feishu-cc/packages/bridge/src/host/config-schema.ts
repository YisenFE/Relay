// The configuration's types, defaults and validation, defined by the host in this one place (spec §16.1 "读取"): the
// YAML text is parsed and checked here once, at the entry, and everything after trusts the typed result (spec §5.2
// "配置驱动"). Sections are added milestone by milestone; M4 has security, takeover, plugins, log and
// claude.config_dirs, and no required key; M5 adds feishu.app_id, which is required and has no default; M6 adds
// claude.command, which has no default here (the adapter makes one). Keys are spelt
// as in the file, so a plugin's `sections` name them directly.

import { type Document, isMap, isNode, isScalar, isSeq, LineCounter, type Node, type Pair, parseDocument } from 'yaml'

/** How much of a turn is shown (spec §10.2 "显示粒度"): tools a line each, no tools, or tools with their results. */
export const GRANULARITIES = ['summary', 'text_only', 'verbose'] as const
export type Granularity = (typeof GRANULARITIES)[number]

/**
 * What an idle reminder counts (spec §12.1): the time a session has waited for the person, its turn over or a dialog
 * open; or the time since anything happened in it, a turn running without a sign included.
 */
export const COUNT_MODES = ['awaiting_user', 'since_last_activity'] as const
export type CountMode = (typeof COUNT_MODES)[number]

/** How long a session waits before a reminder, in ms; or that it is never reminded of. */
export type Threshold = number | 'off'

/** When `power.prevent_idle_sleep` applies (spec §13.6): while the power adapter is connected, or on the battery too. */
export const POWER_SCOPES = ['ac_only', 'always'] as const
export type PowerScope = (typeof POWER_SCOPES)[number]

/** The whole configuration, every default filled in. */
export interface Config {
  readonly security: {
    readonly allowlist: readonly string[]
    /** The directories whose sessions Feishu may be told of, with what is in them (spec §17); none by default. */
    readonly dirs: readonly string[]
  }
  readonly takeover: { readonly default_new: boolean }
  /** On or off by plugin name; a plugin not named here is on. */
  readonly plugins: Readonly<Record<string, boolean>>
  readonly log: { readonly include_content: boolean }
  readonly claude: {
    readonly config_dirs: readonly string[]
    /**
     * How the bridge runs `claude` (spec §3.4, §16.2): an argv, at least one item, to which the arguments are appended,
     * nothing split. Not written, it is absent: the `claude-code` adapter makes its default through the login shell.
     */
    readonly command?: readonly string[]
  }
  /** How a turn is shown in Feishu (spec §10.2, §16.2). */
  readonly display: {
    readonly granularity: Granularity
    /** The least time between two writes of a streaming card, in ms; written as `0.4s` or `400ms`. */
    readonly stream_interval: number
    /** With more tool calls than this in a row, they fold into one line. */
    readonly fold_tools_after: number
  }
  readonly reminder: {
    /** Whether each finished turn is followed by a short message, so that the phone rings (requirements §1.4.1). */
    readonly reply_notice: boolean
    /** How long a session waits before the idle reminder (spec §12), in ms; written as `30m`, `1h`. */
    readonly threshold: number
    /** The threshold of one session, by its ID, or of a directory and what is in it, by its path; `off` for none. */
    readonly per_session: Readonly<Record<string, Threshold>>
    readonly count_mode: CountMode
    /** How long after a reminder the next one of the same wait comes, in ms. */
    readonly repeat_every: number
    /** How many reminders one wait gets by itself; with 0, none. */
    readonly max_times: number
    /** The directories whose sessions are not reminded of. */
    readonly exclude_dirs: readonly string[]
    /** Whether the sessions taken over are reminded of too. */
    readonly remind_taken_over: boolean
  }
  readonly new_session: {
    /** The directories a new session is offered from Feishu, before those used lately (spec §15.1). */
    readonly dirs: readonly string[]
  }
  /** Whether the computer is kept from sleeping when idle while a session is taken over (spec §13.6, §16.2). */
  readonly power: { readonly prevent_idle_sleep: boolean; readonly scope: PowerScope }
  /** The Feishu app the bridge is the bot of: its App ID, which the file must give (spec §16.1). */
  readonly feishu: { readonly app_id: string }
}

/**
 * The sections of the configuration, its top-level keys, as a plugin's `sections` names them (spec §5.2 "工厂收到的东西").
 * The tests hold it to the keys of a parsed configuration.
 */
export const SECTIONS: readonly (keyof Config)[] = [
  'security',
  'takeover',
  'plugins',
  'log',
  'claude',
  'display',
  'reminder',
  'new_session',
  'power',
  'feishu',
]

/** What has a default: every section but `feishu`, whose one key, app_id, is required (spec §16.1). */
export type Defaults = Omit<Config, 'feishu'>

/**
 * The defaults of spec §16.2, a new object each call. `~/.claude` is the default instance (no machine-specific dirs in
 * code). A required key has none (spec §16.1): a test that builds a configuration gives feishu.app_id itself.
 */
export function defaults(): Defaults {
  return {
    security: { allowlist: [], dirs: [] },
    takeover: { default_new: false },
    plugins: {},
    log: { include_content: false },
    claude: { config_dirs: ['~/.claude'] },
    display: { granularity: 'summary', stream_interval: 400, fold_tools_after: 8 },
    reminder: {
      reply_notice: true,
      threshold: 30 * 60_000,
      per_session: {},
      count_mode: 'awaiting_user',
      repeat_every: 30 * 60_000,
      max_times: 3,
      exclude_dirs: [],
      remind_taken_over: true,
    },
    new_session: { dirs: [] },
    power: { prevent_idle_sleep: true, scope: 'ac_only' },
  }
}

/** A place in the file: the dotted path of a key (empty for the file as a whole) and its 1-based line, when known. */
export interface Place {
  readonly path: string
  readonly line: number | undefined
}

/** One reason the file does not validate. */
export interface Problem extends Place {
  readonly message: string
}

/** A key the configuration does not define, ignored; `value` is its content as JSON, to tell when it changed. */
export interface UnknownKey extends Place {
  readonly value: string
}

export type Parsed =
  | { readonly ok: true; readonly config: Config; readonly unknown: readonly UnknownKey[] }
  | { readonly ok: false; readonly problems: readonly Problem[] }

/** Whether `plugin` is on: every plugin is, unless `plugins.<name>` turns it off. */
export function pluginEnabled(config: Config, plugin: string): boolean {
  return config.plugins[plugin] !== false
}

/** A place as the notices and the status show it: `security.allowlist（第 3 行）`. */
export function placeText(place: Place): string {
  if (place.line === undefined) return place.path
  const line = `第 ${String(place.line)} 行`
  return place.path === '' ? line : `${place.path}（${line}）`
}

/** A problem as the status and the log show it; one about the whole file, with no line, is its message alone. */
export function problemText(problem: Problem): string {
  if (problem.path === '' && problem.line === undefined) return problem.message
  return `${placeText(problem)}：${problem.message}`
}

/** What one validation collects while it walks the document. */
interface Walk {
  readonly doc: Document
  readonly lines: LineCounter
  readonly problems: Problem[]
  readonly unknown: UnknownKey[]
}

/**
 * Parses and validates `text`. A document without a single key fails, and is not filled with defaults: a file read
 * halfway through its writing can be empty (spec §16.1 "校验失败"). A key whose value is empty (`null`, or nothing
 * after the colon) counts as not written. Unknown keys are reported and otherwise ignored.
 */
export function parseConfig(text: string): Parsed {
  const lines = new LineCounter()
  const doc = parseDocument(text, { lineCounter: lines })
  if (doc.errors.length > 0) return { ok: false, problems: doc.errors.map(syntaxProblem) }
  const walk: Walk = { doc, lines, problems: [], unknown: [] }
  const top = doc.contents
  if (!isMap(top) || top.items.length === 0) return { ok: false, problems: [notAMapping(walk, top)] }
  const config = readTop(walk, top.items)
  if (walk.problems.length > 0) return { ok: false, problems: walk.problems }
  return { ok: true, config, unknown: walk.unknown.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0)) }
}

/** Why a document whose top is not a mapping with keys fails: it is empty, or it is something else. */
function notAMapping(walk: Walk, top: unknown): Problem {
  const empty = isMap(top) || top === null || (isScalar(top) && top.value === null)
  if (empty) return { path: '', line: undefined, message: '配置文件是空的，没有任何键' }
  return { path: '', line: lineOf(walk, top), message: '顶层应是键值映射' }
}

function syntaxProblem(error: { message: string; linePos?: readonly { line: number }[] }): Problem {
  const first = error.message.split('\n')[0] ?? ''
  const message = first.replace(/ at line \d+, column \d+:?$/, '')
  return { path: '', line: error.linePos?.[0]?.line, message: `YAML 写法有误：${message}` }
}

function readTop(walk: Walk, items: readonly Pair[]): Config {
  const fallback = defaults()
  const sections = fields(walk, '', items, SECTIONS)
  const security = section(walk, 'security', sections, ['allowlist', 'dirs'])
  const takeover = section(walk, 'takeover', sections, ['default_new'])
  const log = section(walk, 'log', sections, ['include_content'])
  const claude = section(walk, 'claude', sections, ['config_dirs', 'command'])
  const display = section(walk, 'display', sections, ['granularity', 'stream_interval', 'fold_tools_after'])
  const newSession = section(walk, 'new_session', sections, ['dirs'])
  const power = section(walk, 'power', sections, ['prevent_idle_sleep', 'scope'])
  const feishu = section(walk, 'feishu', sections, ['app_id'])
  return {
    security: {
      allowlist: readStrings(walk, 'security.allowlist', security, fallback.security.allowlist),
      dirs: readDirs(walk, 'security.dirs', security, fallback.security.dirs),
    },
    takeover: { default_new: readBoolean(walk, 'takeover.default_new', takeover, fallback.takeover.default_new) },
    plugins: readSwitches(walk, written(sections.get('plugins'))),
    log: { include_content: readBoolean(walk, 'log.include_content', log, fallback.log.include_content) },
    claude: {
      config_dirs: readStrings(walk, 'claude.config_dirs', claude, fallback.claude.config_dirs, 1),
      ...readCommand(walk, claude),
    },
    display: {
      granularity: readChoice(walk, 'display.granularity', display, GRANULARITIES, fallback.display.granularity),
      stream_interval: readDuration(walk, 'display.stream_interval', display, fallback.display.stream_interval),
      fold_tools_after: readCount(walk, 'display.fold_tools_after', display, fallback.display.fold_tools_after),
    },
    reminder: readReminder(walk, sections, fallback.reminder),
    new_session: { dirs: readStrings(walk, 'new_session.dirs', newSession, fallback.new_session.dirs) },
    power: {
      prevent_idle_sleep: readBoolean(walk, 'power.prevent_idle_sleep', power, fallback.power.prevent_idle_sleep),
      scope: readChoice(walk, 'power.scope', power, POWER_SCOPES, fallback.power.scope),
    },
    feishu: { app_id: readAppId(walk, feishu, sections.get('feishu')) },
  }
}

function readReminder(walk: Walk, sections: Map<string, Pair>, fallback: Config['reminder']): Config['reminder'] {
  const pairs = section(walk, 'reminder', sections, Object.keys(fallback))
  return {
    reply_notice: readBoolean(walk, 'reminder.reply_notice', pairs, fallback.reply_notice),
    threshold: readDuration(walk, 'reminder.threshold', pairs, fallback.threshold),
    per_session: readThresholds(walk, 'reminder.per_session', pairs),
    count_mode: readChoice(walk, 'reminder.count_mode', pairs, COUNT_MODES, fallback.count_mode),
    repeat_every: readDuration(walk, 'reminder.repeat_every', pairs, fallback.repeat_every),
    max_times: readCount(walk, 'reminder.max_times', pairs, fallback.max_times),
    exclude_dirs: readStrings(walk, 'reminder.exclude_dirs', pairs, fallback.exclude_dirs),
    remind_taken_over: readBoolean(walk, 'reminder.remind_taken_over', pairs, fallback.remind_taken_over),
  }
}

/** Session IDs or directories, each with its threshold: a length of time, or `off`. */
function readThresholds(walk: Walk, path: string, pairs: Map<string, Pair>): Readonly<Record<string, Threshold>> {
  const value = fieldValue(path, pairs)
  if (value === undefined) return {}
  if (!isMap(value)) {
    walk.problems.push({ path, line: lineOf(walk, value), message: '应是会话 ID 或目录到时长的映射' })
    return {}
  }
  const thresholds: Record<string, Threshold> = {}
  for (const pair of value.items) {
    const name = keyText(pair)
    const item = written(pair)
    const ms = durationOf(item)
    if (ms !== undefined) thresholds[name] = ms
    else if (isScalar(item) && item.value === 'off') thresholds[name] = 'off'
    else if (item !== undefined)
      walk.problems.push({ path: `${path}.${name}`, line: lineOf(walk, item), message: '应是时长（如 30m、1h）或 off' })
  }
  return thresholds
}

/** The pairs of a mapping under `path` by key, those in `known`; every other key goes to the unknown ones. */
function fields(walk: Walk, path: string, items: readonly Pair[], known: readonly string[]): Map<string, Pair> {
  const found = new Map<string, Pair>()
  for (const pair of items) {
    const key = keyText(pair)
    const where = path === '' ? key : `${path}.${key}`
    if (known.includes(key)) found.set(key, pair)
    else walk.unknown.push({ path: where, line: lineOf(walk, pair.key), value: valueJson(walk, pair.value) })
  }
  return found
}

/** The known pairs of the section `name`; none when it is not written or empty, and a problem when it is no mapping. */
function section(walk: Walk, name: string, sections: Map<string, Pair>, known: readonly string[]): Map<string, Pair> {
  const value = written(sections.get(name))
  if (value === undefined) return new Map()
  if (!isMap(value)) {
    walk.problems.push({ path: name, line: lineOf(walk, value), message: '应是键值映射' })
    return new Map()
  }
  return fields(walk, name, value.items, known)
}

/** The value node of `pair`, or undefined when there is no pair or its value is empty. */
function written(pair: Pair | undefined): Node | undefined {
  const value = pair?.value
  if (!isNode(value)) return undefined
  return isScalar(value) && value.value === null ? undefined : value
}

/** The value of the field at `path` (`<section>.<key>`) among the section's known pairs. */
function fieldValue(path: string, pairs: Map<string, Pair>): Node | undefined {
  return written(pairs.get(path.slice(path.lastIndexOf('.') + 1)))
}

function readBoolean(walk: Walk, path: string, pairs: Map<string, Pair>, fallback: boolean): boolean {
  return booleanAt(walk, path, fieldValue(path, pairs), fallback)
}

function booleanAt(walk: Walk, path: string, value: Node | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (isScalar(value) && typeof value.value === 'boolean') return value.value
  walk.problems.push({ path, line: lineOf(walk, value), message: '应是 true 或 false' })
  return fallback
}

/** One of the words of `choices`. */
function readChoice<T extends string>(
  walk: Walk,
  path: string,
  pairs: Map<string, Pair>,
  choices: readonly T[],
  fallback: T,
): T {
  const value = fieldValue(path, pairs)
  if (value === undefined) return fallback
  const chosen = isScalar(value) ? choices.find((choice) => choice === value.value) : undefined
  if (chosen !== undefined) return chosen
  walk.problems.push({ path, line: lineOf(walk, value), message: `应是 ${choices.join('、')} 之一` })
  return fallback
}

/** A length of time written with its unit, such as `0.4s`, `400ms` or `30m`, in ms. */
function readDuration(walk: Walk, path: string, pairs: Map<string, Pair>, fallback: number): number {
  const value = fieldValue(path, pairs)
  if (value === undefined) return fallback
  const ms = durationOf(value)
  if (ms !== undefined) return ms
  walk.problems.push({ path, line: lineOf(walk, value), message: '应是带单位的时长，比如 0.4s、400ms、30m、1h' })
  return fallback
}

/** The length of time `value` is written as, in ms; undefined when it is none. */
function durationOf(value: Node | undefined): number | undefined {
  const match = isScalar(value) ? /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(String(value.value)) : null
  return match === null ? undefined : Math.round(Number(match[1]) * unitMs(match[2]))
}

/** How many ms the unit `ms`, `s`, `m` or `h` is. */
function unitMs(unit: string | undefined): number {
  if (unit === 'h') return 3_600_000
  if (unit === 'm') return 60_000
  return unit === 's' ? 1000 : 1
}

/** A whole number, 0 or more. */
function readCount(walk: Walk, path: string, pairs: Map<string, Pair>, fallback: number): number {
  const value = fieldValue(path, pairs)
  if (value === undefined) return fallback
  if (isScalar(value) && Number.isInteger(value.value) && Number(value.value) >= 0) return Number(value.value)
  walk.problems.push({ path, line: lineOf(walk, value), message: '应是不小于 0 的整数' })
  return fallback
}

/** A list of strings that are not empty, at least `min` of them. */
function readStrings(
  walk: Walk,
  path: string,
  pairs: Map<string, Pair>,
  fallback: readonly string[],
  min = 0,
): readonly string[] {
  const value = fieldValue(path, pairs)
  if (value === undefined) return fallback
  if (!isSeq(value)) {
    walk.problems.push({ path, line: lineOf(walk, value), message: '应是字符串列表' })
    return fallback
  }
  const texts: string[] = []
  for (const [index, item] of value.items.entries()) {
    if (isScalar(item) && typeof item.value === 'string' && item.value !== '') texts.push(item.value)
    else
      walk.problems.push({ path: `${path}[${String(index)}]`, line: lineOf(walk, item), message: '应是不为空的字符串' })
  }
  if (value.items.length < min)
    walk.problems.push({ path, line: lineOf(walk, value), message: `至少要有 ${String(min)} 项` })
  return texts
}

/** A list of directories, each a whole path or one from `~`: any other would hang on where the bridge was started. */
function readDirs(walk: Walk, path: string, pairs: Map<string, Pair>, fallback: readonly string[]): readonly string[] {
  const dirs = readStrings(walk, path, pairs, fallback)
  if (!dirs.every((dir) => /^(\/|~(\/|$))/.test(dir)))
    walk.problems.push({ path, line: lineOf(walk, fieldValue(path, pairs)), message: '目录要以 / 或 ~/ 开头' })
  return dirs
}

/** claude.command as written, a list of at least one string; nothing when it is not written, so that it is absent. */
function readCommand(walk: Walk, pairs: Map<string, Pair>): { readonly command?: readonly string[] } {
  const path = 'claude.command'
  if (fieldValue(path, pairs) === undefined) return {}
  return { command: readStrings(walk, path, pairs, [], 1) }
}

/**
 * An App ID as the SDK takes it: `cli_` and 16 hex digits. Given any other, it neither connects nor calls back, only
 * logs a line (spec §8.1 "App ID 的格式"), so the configuration refuses it.
 */
const APP_ID = /^cli_[0-9a-fA-F]{16}$/

/**
 * feishu.app_id, required (spec §16.1): not written, it is a problem placed at the `feishu` key when that is written,
 * with no line when the section is not; not an App ID, a problem at its value. '' stands in for it then: the parse
 * fails, and the configuration is never used.
 */
function readAppId(walk: Walk, pairs: Map<string, Pair>, section: Pair | undefined): string {
  const path = 'feishu.app_id'
  const value = fieldValue(path, pairs)
  if (value === undefined) {
    walk.problems.push({ path, line: lineOf(walk, section?.key), message: '没有写，这一项必填' })
    return ''
  }
  if (isScalar(value) && typeof value.value === 'string' && APP_ID.test(value.value)) return value.value
  walk.problems.push({ path, line: lineOf(walk, value), message: '应是 cli_ 加 16 位十六进制' })
  return ''
}

/** `plugins`: plugin name → true or false. Every key is a plugin's name, so none of them is unknown. */
function readSwitches(walk: Walk, value: Node | undefined): Readonly<Record<string, boolean>> {
  if (value === undefined) return {}
  if (!isMap(value)) {
    walk.problems.push({ path: 'plugins', line: lineOf(walk, value), message: '应是插件名到 true 或 false 的映射' })
    return {}
  }
  const switches: Record<string, boolean> = {}
  for (const pair of value.items) {
    const name = keyText(pair)
    const on = written(pair)
    if (on !== undefined) switches[name] = booleanAt(walk, `plugins.${name}`, on, true)
  }
  return switches
}

function keyText(pair: Pair): string {
  return String(isScalar(pair.key) ? pair.key.value : pair.key)
}

function valueJson(walk: Walk, value: unknown): string {
  const plain: unknown = isNode(value) ? value.toJS(walk.doc) : null
  return JSON.stringify(plain ?? null)
}

/** The 1-based line where `node` starts, when it is a node with a place in the text. */
function lineOf(walk: Walk, node: unknown): number | undefined {
  const start = isNode(node) ? node.range?.[0] : undefined
  return start === undefined ? undefined : walk.lines.linePos(start).line
}
