// What `feishu-cc install` and `doctor` need of the running bridge, read from POST /admin/status (spec §3.5): which
// process answers, whether it is stalled, and how the `feishu` plugin stands, which also tells whether the bridge, as
// launchd started it, could read the App Secret from the keychain (spec §16.3 "LaunchAgent 下读钥匙串").

import type { RunFiles } from '../host/paths.ts'
import { askAdmin, otherAnswer, record, text } from './admin.ts'
import { messageOf, SetupError } from './setup-error.ts'

/**
 * How the `feishu` plugin stands: its connection up, on its way, down for a while or refused by Feishu for the
 * credentials; or the plugin not running, a secret it could not read among the reasons.
 */
export interface FeishuView {
  readonly kind: 'connected' | 'connecting' | 'offline' | 'refused' | 'down'
  /** The line for the person: what the plugin reported, or why it does not run. */
  readonly line: string
}

/** A Claude Code process connected to the bridge. */
export interface Load {
  /** What its session is called, or else the name of its directory. */
  readonly session: string
  /** The config directory it runs on. */
  readonly configDir: string
  /** When it loaded the mod it runs, in ms since the epoch. */
  readonly loadedAt: number
}

export interface BridgeView {
  readonly pid: number
  /** Why the bridge is stalled; null when it is not. */
  readonly stalled: string | null
  /** Why the configuration on disk, though it validates, is not in effect; null when it is. */
  readonly rejected: string | null
  readonly feishu: FeishuView
  /** The Claude Code processes connected; undefined while the `claude-code` plugin does not say. */
  readonly loads: readonly Load[] | undefined
  /** The other plugins that do not run, each with its state and why. */
  readonly idle: readonly string[]
}

/** How long a bridge may take to answer: it answers from memory, so one that does not is stuck. */
const ANSWER_LIMIT_MS = 5000

/** The running bridge as it answers now; undefined when none runs. Throws when one runs and does not answer. */
export async function viewBridge(files: RunFiles, limitMs = ANSWER_LIMIT_MS): Promise<BridgeView | undefined> {
  const limit = AbortSignal.timeout(limitMs)
  const answer = await askAdmin(files, '/admin/status', {}, limit).catch((error: unknown) => {
    const why = limit.aborted ? `${String(limitMs / 1000)} 秒没有回答` : `问到一半断了（${messageOf(error)}）`
    throw new SetupError(`桥接程序在，但${why}`, '过一会儿再试；还这样就用 feishu-cc logs 看日志。')
  })
  if (answer === 'unreachable') return undefined
  if (answer.status !== 200) throw new SetupError(otherAnswer(answer), '用 feishu-cc logs 看日志。')
  return parseView(answer.body)
}

export function parseView(body: string): BridgeView {
  const answer = record(JSON.parse(body), 'the answer')
  const bridge = record(answer['bridge'], 'bridge')
  const stalled = bridge['stalled'] === null ? null : text(record(bridge['stalled'], 'bridge.stalled'), 'message')
  const plugins = Array.isArray(answer['plugins']) ? answer['plugins'].map((plugin) => record(plugin, 'plugin')) : []
  const feishu = plugins.find((plugin) => plugin['name'] === 'feishu')
  const idle = plugins.filter((plugin) => plugin !== feishu && !runs(plugin)).map(whyIdle)
  const refusal = record(answer['config'], 'config')['rejected']
  const rejected = refusal === null ? null : text(record(refusal, 'config.rejected'), 'message')
  return { pid: Number(bridge['pid']), stalled, rejected, feishu: feishuView(feishu), loads: loadsOf(plugins), idle }
}

/** The processes as the `claude-code` plugin reported them (plugins/claude-code/loads.ts); undefined when it did not. */
function loadsOf(plugins: readonly Record<string, unknown>[]): Load[] | undefined {
  const report = plugins.find((plugin) => plugin['name'] === 'claude-code')?.['report'] ?? {}
  const loads = record(report, 'report')['loads']
  if (!Array.isArray(loads)) return undefined
  return loads.map((load) => {
    const read = record(load, 'load')
    return { session: text(read, 'session'), configDir: text(read, 'configDir'), loadedAt: Number(read['loadedAt']) }
  })
}

/** Whether the kernel has the plugin running, with everything it would use or without some of it. */
function runs(plugin: Record<string, unknown>): boolean {
  return plugin['state'] === 'active' || plugin['state'] === 'degraded'
}

/** That a plugin does not run, its state, and why, as the kernel or the host says. */
function whyIdle(plugin: Record<string, unknown>): string {
  const why = typeof plugin['reason'] === 'string' ? plugin['reason'] : heldReason(plugin['held'])
  return `插件 ${text(plugin, 'name')} 没在运行，此刻是 ${text(plugin, 'state')}：${why}`
}

function feishuView(plugin: Record<string, unknown> | undefined): FeishuView {
  if (plugin === undefined) return { kind: 'down', line: '飞书插件没有装上：配置里关了它，或者它没能加载' }
  if (!runs(plugin)) return { kind: 'down', line: whyIdle(plugin) }
  if (plugin['report'] === null) return { kind: 'connecting', line: '飞书插件刚起来，还没说连没连上' }
  const report = record(plugin['report'], 'report')
  return { kind: connectionKind(report), line: text(report, 'message') }
}

/** Why the host keeps the plugin off, when it does. */
function heldReason(held: unknown): string {
  return held === null || held === undefined ? '没有说原因' : text(record(held, 'held'), 'message')
}

/** The connection the plugin reported (spec §8.1 "连接状态"). */
function connectionKind(report: Record<string, unknown>): FeishuView['kind'] {
  if (report['state'] === 'connected' || report['state'] === 'connecting') return report['state']
  return report['reason'] === 'credentials' ? 'refused' : 'offline'
}
