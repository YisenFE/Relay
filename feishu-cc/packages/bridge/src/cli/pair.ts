// `feishu-cc pair` (spec §3.5, §16.3 "配对"): asks the running bridge for a pairing code through POST /admin/pair
// (spec §7.2), prints it, where to send it and until when, and then asks how it stands once a second until it ends:
// its message paired the sender, five tries used it up, it expired, the allowlist could not be written as it paired,
// or it is gone (the bridge stopped or started again, or another code was issued). Every ending, and each reason no
// code is issued, has an exit status of its own, given with the lines that say it. A code issued while the Feishu
// plugin is not connected comes with the line of its connection, and so does one that expired. Ctrl-C stops the waiting at once:
// the code stays in effect in the bridge's memory until it expires, so a message that brings it pairs all the same.
// The admin token is read again for each ask, so a bridge started again while it waits answers that the code is gone
// rather than 401. Like `status`, it builds nothing and imports neither the bridge nor the kernel.

import { join } from 'node:path'
import { PAIR_CODE_MS, PAIR_TRIES } from '../core/pairing.ts'
import type { ProcessEvents } from '../host/bridge.ts'
import { type Clock, timeOfDay } from '../host/clock.ts'
import { type BridgeDirs, CONFIG_FILE, type RunFiles, runFiles } from '../host/paths.ts'
import type { PairIssue, PairStanding } from '../host/server.ts'
import { type Answer, askAdmin, NOT_RUNNING, NOT_RUNNING_STATUS, otherAnswer, record, text } from './admin.ts'
import { codeOf } from './follow.ts'

/** How often `pair` asks how its code stands, in milliseconds of its clock (spec §16.3 "成功之后"). */
export const PAIR_POLL_MS = 1000

/**
 * The errors of an ask whose connection the bridge's end cut: reset under the ask or its answer, or closed before the ask
 * was written. The bridge exited as it was asked, and the code went with it.
 */
const CUT: readonly string[] = ['ECONNRESET', 'EPIPE']

/** The exit status of `pair` stopped by Ctrl-C while it waits: 128 + 2 (SIGINT), what a shell shows for one. */
const INTERRUPTED_STATUS = 130

/** What `pair` works with: the part of the command line's ports (src/cli/cli.ts, CliPorts) it uses. */
export interface PairPorts {
  readonly dirs: BridgeDirs
  /** Ctrl-C (SIGINT) stops the waiting. */
  readonly events: ProcessEvents
  /** Times the asks: once every PAIR_POLL_MS. */
  readonly clock: Clock
  readonly print: (line: string) => void
}

/** A code the bridge issued: its six digits and when it expires (ISO 8601, UTC). */
type IssuedCode = Extract<PairIssue, { readonly outcome: 'issued' }>

/** How the code ended: as an ask was answered, or `stopped`, when no bridge answered an ask, so the code went with it. */
type Ending = Exclude<PairStanding, { readonly state: 'waiting' }> | { readonly state: 'stopped' }

/** What `pair` prints as it ends, and the exit status it then ends with. */
interface Said {
  readonly status: number
  readonly lines: readonly string[]
}

const PAIR_PATH = '/admin/pair'

const AGAIN = '重新运行 feishu-cc pair 拿一个新码。'

/** `feishu-cc pair`: a code from the running bridge, printed; then, once the code ends, how. Resolves to the exit status. */
export async function pairCommand(ports: PairPorts): Promise<number> {
  const files = runFiles(ports.dirs.state)
  const answer = await askAdmin(files, PAIR_PATH, { op: 'issue' })
  if (answer === 'unreachable') return said(ports, notRunning())
  if (answer.status !== 200) return said(ports, other(answer))
  const issue = parseIssue(answer.body)
  if (issue.outcome !== 'issued') return said(ports, refused(issue, ports.dirs))
  return waitForEnd(ports, files, issue)
}

/**
 * Prints the code, then asks how it stands every PAIR_POLL_MS until it is no longer waiting, and prints how it ended.
 * Ctrl-C (SIGINT) ends the waiting at once, a pause cut short and an ask in flight destroyed.
 */
async function waitForEnd(ports: PairPorts, files: RunFiles, issued: IssuedCode): Promise<number> {
  const stop = new AbortController()
  ports.events.on('SIGINT', () => {
    stop.abort()
  })
  for (const line of issuedLines(issued)) ports.print(line)
  for (;;) {
    const answer = await pausedAsk(ports.clock, files, issued.code, stop.signal)
    if (answer === 'interrupted') return said(ports, interrupted(issued))
    if (answer === 'unreachable') return said(ports, ended({ state: 'stopped' }, ports.dirs))
    if (answer.status !== 200) return said(ports, other(answer))
    const state = parseState(answer.body)
    if (state.state !== 'waiting') return said(ports, ended(state, ports.dirs))
  }
}

/**
 * Waits PAIR_POLL_MS on `clock`, then asks how `code` stands; 'interrupted' once `signal` aborts, during the pause or
 * the ask; 'unreachable' when no bridge answers, or the connection is cut under the ask (CUT).
 */
async function pausedAsk(
  clock: Clock,
  files: RunFiles,
  code: string,
  signal: AbortSignal,
): Promise<Answer | 'unreachable' | 'interrupted'> {
  if (!(await pause(clock, PAIR_POLL_MS, signal))) return 'interrupted'
  try {
    return await askAdmin(files, PAIR_PATH, { op: 'ask', code }, signal)
  } catch (error) {
    if (signal.aborted) return 'interrupted'
    if (CUT.includes(codeOf(error) ?? '')) return 'unreachable'
    throw error
  }
}

/** Resolves to true once `ms` have passed on `clock`; to false as soon as `signal` aborts, the timer then cancelled. */
function pause(clock: Clock, ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const cancel = clock.setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve(true)
    }, ms)
    function abort(): void {
      cancel()
      resolve(false)
    }
    signal.addEventListener('abort', abort)
  })
}

/** Prints what `said` holds and gives its exit status back, for the return that ends the command. */
function said(ports: PairPorts, { status, lines }: Said): number {
  for (const line of lines) ports.print(line)
  return status
}

/**
 * What `pair` prints once it has a code: the code, where to send it, until when, the Feishu plugin's connection when it
 * is not connected, and that it waits.
 */
function issuedLines(issued: IssuedCode): string[] {
  const connection = issued.connection === null ? [] : [`${issued.connection}。连上之后机器人才收得到你发的码。`]
  return [
    `配对码：${issued.code}`,
    `在飞书里和机器人的单聊里发这 6 位数字，${validMinutes()} 分钟内有效（到 ${timeOfDay(issued.expiresAt)}）。配对成功后，白名单只留发码的这个人。`,
    ...connection,
    '正在等你发码……按 Ctrl-C 可以不等，码在有效期内照样能用。',
  ]
}

/** No bridge answered the request for a code: 3, as for `status`. */
function notRunning(): Said {
  return {
    status: NOT_RUNNING_STATUS,
    lines: [NOT_RUNNING, '先运行 feishu-cc install 装上并启动它；装过的话，feishu-cc doctor 会说哪里不对。'],
  }
}

/** The bridge answered something other than 200: printed as it came, 1, as for `status`. */
function other(answer: Answer): Said {
  return { status: 1, lines: [otherAnswer(answer)] }
}

/**
 * No code was issued: why, as the bridge says it, and what to do; 4 for a stalled bridge, 5 for config.yaml, 10 for the
 * Feishu plugin not running.
 */
function refused(refusal: Exclude<PairIssue, IssuedCode>, dirs: BridgeDirs): Said {
  switch (refusal.outcome) {
    case 'stalled':
      return { status: 4, lines: [refusal.message, '没有发码。处理好上面的问题之后，重新运行 feishu-cc pair。'] }
    case 'config-invalid': {
      const next = `没有发码。配置文件在 ${configFile(dirs)}，改好之后重新运行 feishu-cc pair。`
      return { status: 5, lines: [refusal.message, next] }
    }
    case 'feishu-down': {
      const next = '没有发码。处理好上面的问题之后，重新运行 feishu-cc pair；feishu-cc status 看得到飞书插件此刻怎样。'
      return { status: 10, lines: [refusal.message, next] }
    }
  }
}

/**
 * How the code ended: paired and with whom (0), or why not and what to do: its tries used up (6), expired (7), the
 * allowlist not written (8), gone (9), and the bridge stopped, the code gone with it (9 too).
 */
function ended(ending: Ending, dirs: BridgeDirs): Said {
  switch (ending.state) {
    case 'paired':
      return {
        status: 0,
        lines: [
          `配对成功：白名单现在只有 ${ending.openId}。以后这个飞书账号发给机器人的消息，会交给这台电脑上的 feishu-cc。`,
        ],
      }
    case 'exhausted':
      return { status: 6, lines: [`配对码作废了：有人发来 ${String(PAIR_TRIES)} 次不对的 6 位数字。`, AGAIN] }
    case 'expired': {
      const why = ending.connection === null ? [] : [`可能的原因：${ending.connection}`]
      return { status: 7, lines: [`配对码过期了：${validMinutes()} 分钟内没有收到它。`, ...why, AGAIN] }
    }
    case 'failed': {
      const next = `配置文件在 ${configFile(dirs)}，处理好之后重新运行 feishu-cc pair。`
      return { status: 8, lines: [`配对没成功：写配置出错：${ending.reason}`, next] }
    }
    case 'gone':
      return { status: 9, lines: ['配对码已不在了：桥接程序重启过，或者另一个 feishu-cc pair 换了新码。', AGAIN] }
    case 'stopped':
      return {
        status: 9,
        lines: ['配对码已不在了：桥接程序停了，码随它作废。', '等桥接程序运行起来，再运行 feishu-cc pair 拿一个新码。'],
      }
  }
}

/** Ctrl-C stopped the waiting: the code is still in effect, and until when; 130 (INTERRUPTED_STATUS). */
function interrupted(issued: IssuedCode): Said {
  const line = `不等了。配对码 ${issued.code} 在 ${timeOfDay(issued.expiresAt)} 之前仍然有效：在飞书里发它照样能配对，机器人会在单聊里回复配对成没成。`
  return { status: INTERRUPTED_STATUS, lines: [line] }
}

/** How many minutes a code is valid for, in words. */
function validMinutes(): string {
  return String(PAIR_CODE_MS / 60_000)
}

function configFile(dirs: BridgeDirs): string {
  return join(dirs.config, CONFIG_FILE)
}

/**
 * Reads what POST /admin/pair answers a request for a code (src/host/server.ts, PairIssue), field by field; throws on
 * one that is missing or of the wrong type.
 */
export function parseIssue(body: string): PairIssue {
  const answer = record(JSON.parse(body), 'the answer')
  const outcome = answer['outcome']
  if (outcome === 'issued') {
    const connection = textOrNull(answer, 'connection')
    return { outcome, code: text(answer, 'code'), expiresAt: text(answer, 'expiresAt'), connection }
  }
  if (outcome === 'stalled' || outcome === 'config-invalid' || outcome === 'feishu-down')
    return { outcome, message: text(answer, 'message') }
  throw new TypeError('outcome is not issued, stalled, config-invalid or feishu-down')
}

/**
 * Reads what POST /admin/pair answers about a code (src/host/server.ts, PairStanding), field by field; throws on one
 * that is missing or of the wrong type.
 */
export function parseState(body: string): PairStanding {
  const answer = record(JSON.parse(body), 'the answer')
  const state = answer['state']
  switch (state) {
    case 'waiting':
    case 'exhausted':
    case 'gone':
      return { state }
    case 'expired':
      return { state, connection: textOrNull(answer, 'connection') }
    case 'paired':
      return { state, openId: text(answer, 'openId') }
    case 'failed':
      return { state, reason: text(answer, 'reason') }
    default:
      throw new TypeError('state is not waiting, paired, exhausted, expired, failed or gone')
  }
}

/** The string or null at `key`; throws when it is missing or neither. */
function textOrNull(value: Record<string, unknown>, key: string): string | null {
  return value[key] === null ? null : text(value, key)
}
