// The feishu-cc command (spec §3.5). Only `run` imports the bridge and so the kernel; `status` and `pair` ask a running
// bridge through its admin endpoints (src/cli/admin.ts, src/cli/pair.ts) and build nothing, and `logs` follows the log
// file (src/cli/follow.ts), whether a bridge runs or not. `install`, `uninstall` and `doctor` put the bridge on this
// machine, take it off and look at it (src/cli/install.ts and the files beside it). It works in the directories it is given: src/cli/feishu-cc.ts
// gives those of spec §3.3 under os.homedir(), and so under HOME.

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { INBOUND_STATES } from '../core/model.ts'
import type { ProcessEvents } from '../host/bridge.ts'
import type { Clock } from '../host/clock.ts'
import { FROM_INSTALL } from '../host/install-file.ts'
import { LOG_FILE } from '../host/log.ts'
import { type BridgeDirs, runFiles } from '../host/paths.ts'
import { askAdmin, NOT_RUNNING, NOT_RUNNING_STATUS, otherAnswer, record, text } from './admin.ts'
import { doctorCommand } from './doctor.ts'
import { Follower } from './follow.ts'
import { type InstallOptions, installCommand } from './install.ts'
import type { Machine } from './machine.ts'
import { pairCommand } from './pair.ts'
import { NO_DIRS } from './settings.ts'
import { uninstallCommand } from './uninstall.ts'

/**
 * What the command works with: `process`, the directories under os.homedir(), the system clock and console.log when it
 * runs. `events` also stops `logs` and `pair`; the clock is the bridge's under `run`, and times `pair`'s asks.
 */
export interface CliPorts {
  readonly dirs: BridgeDirs
  readonly events: ProcessEvents
  readonly clock: Clock
  /** What `install`, `uninstall` and `doctor` reach the machine through. */
  readonly machine: Machine
  exit(code: number): void
  readonly print: (line: string) => void
  /**
   * Writes `text` to the descriptor `fd` before it returns: why the bridge exits goes to stderr (2) just before the
   * process ends, and process.stderr may write a pipe asynchronously. node:fs's writeSync when it runs.
   */
  writeSync(fd: number, text: string): void
}

export const USAGE = [
  '用法：feishu-cc <命令>',
  '  install [--app-id <App ID>] [--dir <目录>]… [--new-secret]',
  '                                              装到这台电脑上并配对；再运行一次就是修复或升级。',
  '                                              --dir：哪些目录里的会话可以进飞书，可以写几个',
  '  doctor                                      逐项检查哪里不对、怎么办',
  '  uninstall [--purge]                         卸载；--purge 连配置、密钥和状态库一起删',
  '  pair | status | logs                        配对；看桥接程序的状态；看日志',
  '  run                                         在前台运行桥接程序（平时由 LaunchAgent 运行）',
].join('\n')
export const ALREADY_RUNNING = '已经有一个桥接程序在运行，这个不再启动'

/** Runs the command `args` (process.argv without node and the script); resolves to the exit status. */
export async function runCli(args: readonly string[], ports: CliPorts): Promise<number> {
  const [command = '', ...rest] = args
  const plain = rest.length === 0 ? PLAIN.get(command) : undefined
  if (plain !== undefined) return plain(ports)
  if (command === 'uninstall' && rest.length === 1 && rest[0] === '--purge') return uninstallCommand(ports, true)
  const install = command === 'install' ? installOptions(rest) : undefined
  if (install !== undefined) return installCommand(ports, install)
  ports.print(USAGE)
  return 2
}

/** The commands as they run with nothing after them; `install` always reads its options. */
const PLAIN: ReadonlyMap<string, (ports: CliPorts) => Promise<number>> = new Map([
  ['run', runCommand],
  ['pair', pairCommand],
  ['status', statusCommand],
  ['logs', logsCommand],
  ['doctor', doctorCommand],
  ['uninstall', uninstallCommand],
])

/** The options of `feishu-cc install`; undefined when they are not ones it has. */
function installOptions(args: readonly string[]): InstallOptions | undefined {
  try {
    const options = {
      'app-id': { type: 'string' },
      dir: { type: 'string', multiple: true },
      'new-secret': { type: 'boolean' },
    } as const
    const { values } = parseArgs({ args: [...args], options })
    return { appId: values['app-id'], dirs: values.dir, newSecret: values['new-secret'] === true }
  } catch {
    return undefined
  }
}

/** `feishu-cc run`: the bridge in the foreground, until a signal stops it and it exits by itself. */
async function runCommand(ports: CliPorts): Promise<number> {
  const { newToken, startBridge } = await import('../host/bridge.ts')
  const started = await startBridge({
    dirs: ports.dirs,
    pluginRoots: [fileURLToPath(new URL('../plugins/', import.meta.url))],
    clock: ports.clock,
    tokens: { mod: FROM_INSTALL, admin: newToken },
    events: ports.events,
    exit: (code, line) => {
      if (line !== undefined) ports.writeSync(2, `${line}\n`)
      ports.exit(code)
    },
  })
  if (started === 'already-running') {
    ports.print(ALREADY_RUNNING)
    return 0
  }
  ports.print(`桥接程序已启动，进程号 ${String(process.pid)}`)
  if (started.stalled !== null) ports.print(`${STALLED}。原因：${started.stalled.message}`)
  return 0
}

/** `feishu-cc status`: what the running bridge says about itself, or that none is running. */
async function statusCommand(ports: CliPorts): Promise<number> {
  const answer = await askAdmin(runFiles(ports.dirs.state), '/admin/status', {})
  if (answer === 'unreachable') {
    ports.print(NOT_RUNNING)
    return NOT_RUNNING_STATUS
  }
  if (answer.status !== 200) {
    ports.print(otherAnswer(answer))
    return 1
  }
  for (const line of statusLines(parseStatus(answer.body))) ports.print(line)
  return 0
}

/**
 * `feishu-cc logs`: the last lines of bridge.log, then each new one, until SIGINT or SIGTERM, which ends it with 0. It
 * reads the log directory and nothing else, so it needs no running bridge.
 */
function logsCommand(ports: CliPorts): Promise<number> {
  const follower = new Follower(join(ports.dirs.logs, LOG_FILE), (line) => {
    ports.print(line)
  })
  return new Promise((resolve) => {
    const stop = (): void => {
      follower.stop()
      resolve(0)
    }
    ports.events.on('SIGINT', stop)
    ports.events.on('SIGTERM', stop)
    follower.start()
  })
}

/** The part of POST /admin/status's answer this command shows (src/host/server.ts, AdminStatus). */
export interface StatusView {
  readonly version: string
  readonly pid: number
  readonly startedAt: string
  /** The stall's reason in words; null when the bridge is not stalled. */
  readonly stalled: string | null
  /** Why the latest configuration that validated is not in effect; null when it is. */
  readonly rejected: string | null
  /** Which plugins the latest reload could not start, and why; null when none. */
  readonly unstarted: string | null
  /** When the configuration in effect was read; null when none is. */
  readonly loadedAt: string | null
  /** The latest read of the file that did not validate, when, and why, in words; null when there is none. */
  readonly pending: string | null
  /** Each plugin as its name, state and reason; under one that reported, indented, the message it reported last. */
  readonly plugins: readonly string[]
  /** The sessions, by liveness, and the session scopes open, in words; null while the state store stalls the bridge. */
  readonly sessions: string | null
  /** How many messages are in each state, in words; null while the state store stalls the bridge. */
  readonly queue: string | null
  /** Which directories Feishu may be told of, and those with a session open that it is not told of, in lines. */
  readonly scope: readonly string[]
  /** The recent problems, each as its time and message. */
  readonly problems: readonly string[]
}

/**
 * What `status` prints: whether it is stalled and why, a newer configuration not in effect and why, the bridge itself,
 * when its configuration was read, its sessions and messages, its plugins, then the recent problems. A stalled bridge
 * says one reason (spec §3.4 "停工状态"), so the configuration's lines are left out then.
 */
export function statusLines(view: StatusView): string[] {
  const { stall, pending, loaded } = stateLines(view)
  const head = [stall, pending, view.rejected ?? [], view.unstarted ?? []].flat()
  const plugins = view.plugins.length === 0 ? [] : ['插件：', ...view.plugins.map((p) => `  ${p}`)]
  const problems = view.problems.length === 0 ? [] : ['最近的问题：', ...view.problems.map((p) => `  ${p}`)]
  const identity = [`版本：${view.version}`, `进程号：${String(view.pid)}`, `启动时间：${view.startedAt}`]
  const counts = [view.sessions ?? [], view.queue ?? []].flat()
  return [...head, ...identity, ...loaded, ...view.scope, ...counts, ...plugins, ...problems]
}

/**
 * Whether the bridge runs or is stalled and why; and, only when it runs, the newer file not in effect and when the
 * configuration in effect was read.
 */
function stateLines(view: StatusView): { stall: string[]; pending: string[]; loaded: string[] } {
  if (view.stalled !== null) return { stall: [STALLED, `原因：${view.stalled}`], pending: [], loaded: [] }
  const loaded = view.loadedAt === null ? [] : [`配置：生效的那份读于 ${view.loadedAt}`]
  return { stall: ['桥接程序在运行'], pending: view.pending === null ? [] : [view.pending], loaded }
}

export const STALLED = '桥接程序在运行，但处在停工状态：没有装插件，只回答 status'

/** Reads the answer of POST /admin/status, checking each field this command shows; throws on one that is wrong. */
export function parseStatus(body: string): StatusView {
  const answer = record(JSON.parse(body), 'the answer')
  const bridge = record(answer['bridge'], 'bridge')
  const stalled = bridge['stalled'] === null ? null : text(record(bridge['stalled'], 'bridge.stalled'), 'message')
  const config = configParts(record(answer['config'], 'config'))
  const problems = list(answer['problems'], 'problems').map((entry, i) => {
    const problem = record(entry, `problems[${String(i)}]`)
    return `${text(problem, 'time')} ${text(problem, 'message')}`
  })
  const plugins = list(answer['plugins'], 'plugins').flatMap((entry, i) =>
    pluginLines(record(entry, `plugins[${String(i)}]`)),
  )
  const pid = bridge['pid']
  if (typeof pid !== 'number') throw new TypeError('bridge.pid is not a number')
  const identity = { version: text(bridge, 'version'), pid, startedAt: text(bridge, 'startedAt') }
  const sessions = answer['sessions'] === null ? null : sessionsLine(record(answer['sessions'], 'sessions'))
  const queue = answer['queue'] === null ? null : queueLine(record(answer['queue'], 'queue'))
  const scope = scopeLines(record(answer['scope'], 'scope'))
  return { ...identity, ...config, stalled, sessions, queue, scope, plugins, problems }
}

/** `security.dirs` as `status` says it; nothing before a configuration is in effect. */
function scopeLines(scope: Record<string, unknown>): string[] {
  if (scope['dirs'] === null) return []
  const dirs = list(scope['dirs'], 'scope.dirs').map(String)
  const outside = list(scope['outside'], 'scope.outside').map(String)
  const said = dirs.length === 0 ? NO_DIRS : `进飞书的目录：${dirs.join('、')}`
  if (outside.length === 0) return [said]
  return [said, '开着会话、但不进飞书的目录：', ...outside.map((dir) => `  ${dir}`)]
}

/** The configuration part of the answer as `status` shows it (src/host/server.ts, ConfigView). */
function configParts(
  config: Record<string, unknown>,
): Pick<StatusView, 'rejected' | 'unstarted' | 'loadedAt' | 'pending'> {
  const rejected = config['rejected'] === null ? null : text(record(config['rejected'], 'config.rejected'), 'message')
  const unstarted =
    config['unstarted'] === null ? null : text(record(config['unstarted'], 'config.unstarted'), 'message')
  const loadedAt = config['loadedAt'] === null ? null : text(config, 'loadedAt')
  const pending = config['pending'] === null ? null : pendingLine(record(config['pending'], 'config.pending'))
  return { rejected, unstarted, loadedAt, pending }
}

/** A read of the file that did not validate, as `status` says it: when it was read and its problems. */
function pendingLine(pending: Record<string, unknown>): string {
  const problems = list(pending['problems'], 'config.pending.problems').map((problem, i) => {
    if (typeof problem !== 'string') throw new TypeError(`config.pending.problems[${String(i)}] is not a string`)
    return problem
  })
  return `配置文件里有一份更新的没有生效（读于 ${text(pending, 'readAt')}），校验不过：${problems.join('；')}；生效的仍是上一份`
}

/** The liveness buckets of the status's sessions, as `status` names them (src/core/summary.ts, SessionCounts). */
const LIVENESS_WORDS: readonly (readonly [string, string])[] = [
  ['attached', 'attached'],
  ['blocked', 'blocked'],
  ['detached', 'detached'],
  ['unknown', '还没报过'],
]

/**
 * The sessions as `status` shows them: how many are known, those of each liveness there are, and how many session
 * scopes are open.
 */
function sessionsLine(sessions: Record<string, unknown>): string {
  const known = count(sessions, 'known')
  const liveness = record(sessions['liveness'], 'sessions.liveness')
  const each = nonZero(LIVENESS_WORDS.map(([key, word]) => ({ word, n: count(liveness, key) })))
  const scopes = `开着 ${String(count(sessions, 'scopes'))} 个会话作用域`
  if (known === 0) return `会话：没有；${scopes}`
  return `会话：${String(known)} 个（${each}）；${scopes}`
}

/** The messages as `status` shows them: how many in each state there are any in, in the order of the states. */
function queueLine(queue: Record<string, unknown>): string {
  const each = nonZero(INBOUND_STATES.map((state) => ({ word: state, n: count(queue, state) })))
  return `入站消息：${each === '' ? '没有' : each}`
}

/** `word n` for each count that is not 0, joined. */
function nonZero(counts: readonly { readonly word: string; readonly n: number }[]): string {
  return counts
    .filter(({ n }) => n > 0)
    .map(({ word, n }) => `${word} ${String(n)}`)
    .join('、')
}

/**
 * A plugin as `status` shows it: its line, and under it, indented, the message of what it reported last (spec §3.5),
 * when it reported something.
 */
function pluginLines(plugin: Record<string, unknown>): string[] {
  const report = plugin['report'] === null ? [] : [`  ${text(record(plugin['report'], 'report'), 'message')}`]
  return [pluginLine(plugin), ...report]
}

/**
 * A plugin's line: `name：state`, then in brackets the kernel's reason and why the host keeps it disabled, those there
 * are.
 */
function pluginLine(plugin: Record<string, unknown>): string {
  const reason = plugin['reason'] === null ? [] : [text(plugin, 'reason')]
  const held = plugin['held'] === null ? [] : [heldText(record(plugin['held'], 'held'))]
  const why = [...reason, ...held]
  return `${text(plugin, 'name')}：${text(plugin, 'state')}${why.length === 0 ? '' : `（${why.join('；')}）`}`
}

/** Why the host keeps a plugin disabled, in words (src/host/driver.ts, HoldKind). */
const HELD: Readonly<Record<string, string>> = {
  paused: '被故障边界暂停，等重试',
  stopped: '被故障边界一直停用',
  clash: '因为抢键被停用',
}

function heldText(held: Record<string, unknown>): string {
  const kind = text(held, 'kind')
  const what = HELD[kind]
  if (what === undefined) throw new TypeError(`held.kind is not one of ${Object.keys(HELD).join(', ')}`)
  return `${what}：${text(held, 'message')}`
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${what} is not a list`)
  return value
}

function count(value: Record<string, unknown>, key: string): number {
  const found = value[key]
  if (typeof found !== 'number' || !Number.isSafeInteger(found) || found < 0)
    throw new TypeError(`${key} is not a count`)
  return found
}
