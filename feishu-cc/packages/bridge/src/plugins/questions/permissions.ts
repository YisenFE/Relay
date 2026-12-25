// What is particular to a permission among the questions (spec §7.6): the hook that asks it hears nothing when the person
// allows it in the terminal, so that is told from the session no longer waiting; and the first edit allowed after a plan
// was approved in Feishu takes a session that was started in plan mode out of it.

import type { Asked, AskResponse } from '@feishu-cc/mod/protocol'
import type { Clock, SessionsService, SessionState, TakeoverService } from '../../host/contract.ts'
import { type Desk, PASS, RELEASED } from './desk.ts'

export type Permission = Extract<Asked, { readonly kind: 'permission' }>

/** What a session waits for while a permission or a plan is asked in its terminal (measured). */
const PROMPT = 'permission prompt'

/**
 * How long after a session stopped waiting and went on its permission counts as allowed: Claude Code ends the hook of
 * one refused with SIGTERM about half a second after (measured), and the hook says so.
 */
export const REFUSAL_MS = 3000

/** The mode a session started in plan mode goes on in: edits are asked about no more, commands still are. */
const AFTER_PLAN = 'acceptEdits'

/** What allowing the first edit after an approved plan does besides, for its card to say before it is pressed. */
const GOES_ON =
  '你刚批准了计划：点“允许”后，这个会话在工作目录里改文件、删文件（包括 touch、rm 这类命令）不再逐个问，其他要授权的命令照样问。'

/** The tools that change files. */
const EDITS = new Set(['Edit', 'MultiEdit', 'NotebookEdit', 'Write'])

const REFUSED = '已在终端拒绝或取消'
const SETTLED = '已在终端处理'

export interface PermissionPorts {
  readonly clock: Clock
  /** Aborted once this generation of the plugin is done. */
  readonly signal: AbortSignal
  readonly sessions: SessionsService
  readonly takeover: TakeoverService
}

export class Permissions {
  private readonly clock: Clock
  private readonly signal: AbortSignal
  private readonly sessions: SessionsService
  private readonly takeover: TakeoverService
  private readonly desk: Desk
  /** The sessions whose terminal shows a prompt, each with the subagents' questions that may be what it shows. */
  private readonly prompting: Map<string, Set<string>>
  /** The sessions whose plan was approved in Feishu in the turn that runs. */
  private readonly approved: Set<string>

  constructor({ clock, signal, sessions, takeover }: PermissionPorts, desk: Desk) {
    this.clock = clock
    this.signal = signal
    this.sessions = sessions
    this.takeover = takeover
    this.desk = desk
    this.prompting = new Map()
    this.approved = new Set()
  }

  /** One ask of the hook's, answered at once when there is nothing to ask the person. */
  ask(sessionId: string, questionId: string, asked: Permission, release: AbortSignal): Promise<AskResponse> {
    // First of all, so that an ask that crossed the end of its question on the way does not end the one asked since.
    const told = this.desk.told(questionId) ?? this.passed(sessionId, asked)
    if (told !== undefined) return Promise.resolve(told)
    const asking = this.desk.asking(sessionId)
    if (asking.some((known) => known.questionId === questionId))
      return this.desk.ask(sessionId, questionId, asked, release)
    // The terminal asks the main loop's one at a time (measured): an earlier one is done with.
    if (!isAgent(asked)) this.settle(sessionId, this.ofMainLoop(sessionId), SETTLED)
    const note = this.modeAfter(sessionId, asked) === undefined ? undefined : GOES_ON
    const answer = this.desk.ask(sessionId, questionId, asked, release, note)
    this.look(sessionId)
    return answer
  }

  /**
   * The mode the session goes on in once `asked` is allowed; undefined to leave it as it is. A command allowed is that
   * command alone, and what a subagent asks says nothing of the main loop's plan.
   */
  modeAfter(sessionId: string, asked: Asked): string | undefined {
    if (asked.kind !== 'permission' || isAgent(asked) || asked.mode !== 'plan' || !EDITS.has(asked.tool))
      return undefined
    return this.approved.has(sessionId) ? AFTER_PLAN : undefined
  }

  planApproved(sessionId: string): void {
    this.approved.add(sessionId)
  }

  /** The plan approved is not what the session goes by: another is asked about, or the terminal refused it. */
  planOff(sessionId: string): void {
    this.approved.delete(sessionId)
  }

  /**
   * The turn ended: a plan approved in it is no longer what the session goes by, and what the main loop asked is done
   * with, also one whose end the bridge was not there to see.
   */
  turnOver(sessionId: string): void {
    this.approved.delete(sessionId)
    const text = this.prompting.has(sessionId) ? REFUSED : SETTLED
    for (const { questionId, asked } of this.desk.unanswered(sessionId))
      if (isMainLoops(asked)) this.desk.settle(questionId, { text, response: PASS })
  }

  /** The session's state changed: once its terminal no longer shows a prompt, what was asked there is settled. */
  changed(sessionId: string, { state }: SessionState): void {
    if (state === 'waiting') {
      this.look(sessionId)
      return
    }
    const shown = this.prompting.get(sessionId)
    if (shown === undefined) return
    this.prompting.delete(sessionId)
    const main = this.ofMainLoop(sessionId)
    // Of several subagents', which one the terminal showed is not known: they stay until their hooks end.
    const over = main.length > 0 || shown.size > 1 ? main : [...shown]
    if (state === 'idle') this.settle(sessionId, over, REFUSED)
    else
      this.clock.setTimeout(() => {
        if (!this.signal.aborted) this.settle(sessionId, over, '已在终端允许')
      }, REFUSAL_MS)
  }

  /** What the hook's end by SIGTERM means: refused in the terminal, unless the terminal still asks. */
  cancelledText(sessionId: string): string {
    return this.sessions.get(sessionId)?.state === 'waiting' ? '已失效，请在终端处理' : REFUSED
  }

  /** The takeover ended: what subagents ask is the terminal's again. */
  release(sessionId: string): void {
    const agents = this.desk.asking(sessionId).filter(({ asked }) => isAgent(asked))
    const ids = agents.map(({ questionId }) => questionId)
    this.settle(sessionId, ids, RELEASED)
  }

  /**
   * What to answer the hook with nothing asked of the person; undefined to ask. A subagent's is asked only of a session
   * taken over: one in the background has no dialog in the terminal while its hook waits (measured).
   */
  private passed(sessionId: string, asked: Permission): AskResponse | undefined {
    if (this.sessions.get(sessionId) === undefined) return PASS
    return isAgent(asked) && this.takeover.get(sessionId)?.enabled !== true ? PASS : undefined
  }

  /** Settles those of `questionIds` still asked. */
  private settle(sessionId: string, questionIds: readonly string[], text: string): void {
    const asking = this.desk.asking(sessionId).filter(({ questionId }) => questionIds.includes(questionId))
    for (const { questionId } of asking) this.desk.settle(questionId, { text, response: PASS })
  }

  /**
   * Takes what the terminal shows for a subagent's, while it shows a prompt and the main loop asks nothing. What the
   * main loop asks may be heard of only after the prompt shows: it is the main loop's then after all.
   */
  look(sessionId: string): void {
    if (this.sessions.get(sessionId)?.waitingFor !== PROMPT) return
    const shown = this.prompting.get(sessionId) ?? new Set()
    this.prompting.set(sessionId, shown)
    const asking = this.desk.asking(sessionId)
    if (!asking.every(({ asked }) => isAgent(asked))) shown.clear()
    else for (const { questionId } of asking) shown.add(questionId)
  }

  private ofMainLoop(sessionId: string): readonly string[] {
    const asking = this.desk.asking(sessionId).filter(({ asked }) => isMainLoops(asked))
    return asking.map(({ questionId }) => questionId)
  }
}

/** Whether it is a permission the session's main loop asks. */
function isMainLoops(asked: Asked): boolean {
  return asked.kind === 'permission' && !isAgent(asked)
}

function isAgent(asked: Asked): boolean {
  return asked.kind === 'permission' && asked.agentType !== undefined
}
