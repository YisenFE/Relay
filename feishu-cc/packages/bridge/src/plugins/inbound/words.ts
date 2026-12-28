// What the person reads about a message that did not run, or may not have (spec §11.4, §4.4 "排不排队"): one Chinese
// sentence for each reason of the core's and for each wait that has a limit, saying what happened and what to do; and
// which buttons go with it. The words of an adapter or a plugin are shown as they came only when they are Chinese; the
// rest is for the log.

import type { Inbound, InboundState, Reason, WaitFor } from '../../host/contract.ts'
import { unsupported } from './contract.ts'

/** The buttons of a notice, by what the core does (spec §11.4). */
export type Press = 'resend' | 'discard' | 'takeover' | 'now'

/** The codes whose sentence is always the same. */
type Plain = Exclude<
  Reason['code'],
  'waiting' | 'vetoed' | 'agent-refused' | 'intercept-failed' | 'timed-out' | 'resume-failed' | 'spawn-failed'
>

const PLAIN: Readonly<Record<Plain, string>> = {
  'not-taken-over': '这个会话没有接管，这句话没有执行。点“接管并发送”，会打开接管并把它发出去。',
  unbound: '这个会话现在没有话题，这句话没有执行。先发 /list 接管它，再重新发送。',
  blocked: '开着这个会话的终端没有在用 feishu-cc，这句话没有执行。到电脑上重新打开 mod，或者关掉那个终端，再重新发送。',
  interrupted: '回合已被中断，排着的这句话没有执行。还需要的话，点“重新发送”。',
  forgotten: '这个会话已经退出很久，不再跟踪，这句话没有执行。到电脑上重新打开它，再重新发送。',
  'not-answering': '终端一直没有响应，这句话没有执行。到电脑上看一眼那个终端，恢复后再重新发送。',
  'agent-absent': '连接 Claude Code 的插件没在运行，这条命令没有执行。在单聊里发 /status 看原因，恢复后再重新发送。',
  'moved-to-bound': '终端换到了另一个已有话题的会话，这句话没有执行。要发给那个会话，请到它的话题里发。',
  'topic-failed': '会话开好了，但没能在飞书里建它的话题，这句话没有执行。请重新发送。',
  'command-failed': '这个命令执行时出错了，详情记在电脑的日志里。可以重新发送试一次。',
}

/** What a message waited for past its limit. */
const TIMED_OUT: Readonly<Record<WaitFor, string>> = {
  resume: '两分钟内没能在后台把会话接起来，这句话没有执行。请重新发送；还不行就到电脑上打开这个会话。',
  report: '等了 30 秒，还不知道这个会话现在怎么样，这句话没有执行。在单聊里发 /status 看看，再重新发送。',
  pick: '24 小时没有选会话，这句话没有执行。还需要的话，请再发一次。',
  spawn: '新会话两分钟内没有开好，这句话没有执行。请重新发送。',
  handover: '会话正从一个终端换到另一个，30 秒没有换完，这句话没有执行。请重新发送。',
  silent: '终端没有响应，等了 30 秒，这句话没有执行。到电脑上看一眼那个终端，恢复后再重新发送。',
  move: '前面那条换会话的命令一直没有执行，这句话也没有执行。请重新发送。',
  landing: '前面那条命令换了会话，30 秒内新会话没有接上，这句话没有执行。请重新发送。',
  'move-unknown':
    '不确定前面那条换会话的命令执行了没有，等了 30 秒，这句话没有执行。先看看终端在哪个会话，再重新发送。',
  classify: '等了 90 秒，前面那条消息还没处理完，这句话没有执行。请重新发送。',
}

/** What a `queued` message waits for, while it does (spec §11.4). */
export const WAITING: Readonly<Record<WaitFor, string>> = {
  resume: '正在后台续接会话，接上就发送',
  report: '正在确认这个会话的情况，确认了就发送',
  pick: '等你选会话',
  spawn: '正在开新会话，开好就发送',
  handover: '会话正在换终端，换好就发送',
  silent: '终端暂时没有响应，恢复了就发送',
  move: '排队中，等前面那条换会话的命令执行',
  landing: '前面那条命令正在换会话，换好就发送',
  'move-unknown': '前面那条换会话的命令还没有结果，有了就发送',
  classify: '排队中，等前面那条消息处理完',
}

/** What a session that waits for the person waits for, in Claude Code's words (spec §7.6). */
const PERSON: Readonly<Record<string, string>> = {
  'input needed': '会话在等你回答选择题',
  'permission prompt': '会话在等你授权或批准计划',
  'dialog open': '终端里开着一个选择框',
}

/** What the session waits for, `waitingFor` as its activity says it. */
export function personWait(waitingFor: string | null): string {
  return PERSON[waitingFor ?? ''] ?? '会话在等你操作'
}

/** Where the person settles that: a choice, a plan and a permission have a card in the topic (spec §7.6), others none. */
function whereToAnswer(waitingFor: string | null): string {
  const onCard = waitingFor === 'input needed' || waitingFor === 'permission prompt'
  return onCard ? '先在话题里的卡片上回答，或到电脑上处理完' : '先到电脑上处理完'
}

/** `text`, a failure's own words, after `lead` when it is Chinese; `lead` alone otherwise. */
function detailed(lead: string, text: string): string {
  return /\p{Script=Han}/u.test(text) ? `${lead}：${text}` : `${lead}。详情记在电脑的日志里`
}

/** A sentence that ends as one: `text` with a full stop, unless it has its own. */
function ended(text: string): string {
  return /[。！？.!?]$/.test(text) ? text : `${text}。`
}

/** Why a message with `reason` did not run, and what to do. */
function reasonText(reason: Reason): string {
  switch (reason.code) {
    case 'timed-out':
      return TIMED_OUT[reason.waitingFor]
    case 'waiting':
      return `${personWait(reason.waitingFor)}，这句话没有执行。${whereToAnswer(reason.waitingFor)}，再重新发送。`
    case 'vetoed':
    case 'agent-refused':
      return ended(reason.text)
    case 'resume-failed':
      return `${ended(detailed('没能在后台续接会话，这句话没有执行', reason.text))}处理好再重新发送。`
    case 'spawn-failed':
      return `${ended(detailed('新会话没有开成，这句话没有执行', reason.text))}处理好再重新发送。`
    case 'intercept-failed':
      return '这句话送进会话之前出了错，没有执行，详情记在电脑的日志里。请重新发送。'
    default:
      return PLAIN[reason.code]
  }
}

/** What the core's result says, for a message that ended by one: refused, not runnable, or unknown. */
const RESULTS: Readonly<Record<'dropped' | 'failed' | 'unknown', string>> = {
  dropped: 'Claude Code 没有收下这句话（多半是终端刚按过 Esc），没有执行。请重新发送；还不行，就先在终端里输入一次。',
  failed: '那个终端里的 feishu-cc 插件跑不了这条命令，没有执行。更新插件、重新打开终端，再重新发送。',
  unknown: '执行到一半断了，不确定这句话执行了没有。先看看会话里有没有它的结果，没有再点“重新发送”。',
}

/** Claude Code threw as it ran the message (`failed` reported): it may have run all the same. */
const THREW = 'Claude Code 执行这句话时出了错，不确定执行了没有。先看看会话里有没有它的结果，没有再点“重新发送”。'

/** A picture or a file could not be downloaded, which `inbound.rewrite` does (rewrite.ts). */
const NOT_DOWNLOADED = '附件没有下载下来，这句话没有执行。请重新发送。'

/** What the person is told of `row`, which stands where they are told (spec §4.4 "在哪里提示"). */
export function whyOf(row: Inbound): string {
  const { reason, state } = row
  if (reason !== null) return notDownloaded(row) ? NOT_DOWNLOADED : reasonText(reason)
  if (state === 'dropped' || state === 'failed') return RESULTS[state]
  return row.result === null ? RESULTS.unknown : THREW
}

/** `row` for others to read, when what it was turned away with may say where on the computer it was; else undefined. */
export function guarded(row: Inbound): Inbound | undefined {
  const code = row.reason?.code
  if (code !== 'spawn-failed' && code !== 'resume-failed') return undefined
  return { ...row, reason: { code, text: '原因发在单聊里了' } }
}

/** Whether `row` was turned away as what it carries could not be downloaded. */
function notDownloaded({ reason, attachments }: Inbound): boolean {
  return reason?.code === 'intercept-failed' && reason.hook === 'inbound.rewrite' && attachments.length > 0
}

/** Whether `row` waits to be run: it may still be taken back, or is handed in. */
export function waits(row: Inbound): boolean {
  return row.state === 'queued' || row.state === 'sent' || isHandedIn(row)
}

/** Whether `row` is a prompt the terminal has, which Claude sees once the step under way ends: nobody can take it back. */
export function isHandedIn({ state, kind }: Inbound): boolean {
  return state === 'submitting' && kind === 'prompt'
}

/**
 * The buttons `row` takes as it stands (spec §11.4): none for what would only be refused again (a slash command its
 * adapter refused, a message no session can be given) or cannot be sent again (`discarded`).
 */
export function pressesOf(row: Inbound): readonly Press[] {
  if (isHandedIn(row)) return ['now']
  return row.state === 'rejected' ? pressesOfRejected(row) : (PRESSES[row.state] ?? [])
}

const PRESSES: Readonly<Partial<Record<InboundState, readonly Press[]>>> = {
  queued: ['discard'],
  sent: ['discard'],
  unknown: ['resend', 'discard'],
  dropped: ['resend'],
  failed: ['resend'],
}

function pressesOfRejected(row: Inbound): readonly Press[] {
  if (row.reason?.code === 'agent-refused' || unsupported(row) !== undefined) return []
  return [row.reason?.code === 'not-taken-over' ? 'takeover' : 'resend']
}
