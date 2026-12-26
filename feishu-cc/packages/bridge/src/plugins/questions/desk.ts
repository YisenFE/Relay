// The questions open now (spec §7.6, protocol rule 19). An asker, the mod in a terminal or the permission hook's process,
// asks each again and again with the whole of it, and each ask is held until it is answered or its time is up. So what
// is asked now is known from the asks alone, in memory: a bridge that restarts hears it again within seconds.
//
// The core's `questions` holds what outlasts that: a question is written there once its card is sent, with the card, and
// closed there with what came of it, so that an asker whose answer was lost gets the same one, and a card is answered
// once. The card goes out as soon as the session is taken over and has its topic, which may be long after the question
// was asked; one Feishu did not take is sent again at the next ask.

import { type Asked, type AskResponse, asked as readAsked, POLL_HOLD_MS } from '@feishu-cc/mod/protocol'
import type {
  BindingsService,
  Clock,
  PluginLog,
  Question,
  QuestionsService,
  QuestionKind,
  TakeoverService,
} from '../../host/contract.ts'
import { textFile } from '../../ui/file.ts'
import type { FeishuService } from '../feishu/contract.ts'
import type { NextInLineService } from '../next-in-line/contract.ts'
import { closedCard, isCut, openCard } from './cards.ts'

export interface DeskPorts {
  readonly clock: Clock
  readonly log: PluginLog
  readonly questions: QuestionsService
  readonly bindings: BindingsService
  readonly takeover: TakeoverService
  readonly feishu: FeishuService
  /** The queue, which is told that the phone rang for a session; undefined with that plugin (`next-in-line`) off. */
  readonly queue: () => NextInLineService | undefined
  readonly cacheDir: string
}

/** What came of a question: what its card says, and what its asker is answered. */
export interface Outcome {
  readonly text: string
  readonly response: AskResponse
}

/** What the card of a question says once its session is taken over no more. */
export const RELEASED = '已停止接管，请在终端处理'

/** Nobody answers it in Feishu any more. */
export const PASS: AskResponse = { kind: 'pass' }

/** How long after its last ask an asker still counts as there: it asks again within its longest backoff, 5 s. */
export const THERE_MS = 15_000

/** How many questions that ended are kept in mind: their askers ask again within seconds, or never. */
const ENDED_KEPT = 200

/** A question being asked. */
interface Live {
  readonly sessionId: string
  readonly questionId: string
  readonly asked: Asked
  /** What its card says besides. */
  readonly note: string | undefined
  /** When an ask of it was last held. */
  heardAt: number
  /** Answers the ask held now. */
  held: ((response: AskResponse) => void) | undefined
  /** What came of it, for its card when that is still on its way. */
  outcome: Outcome | undefined
}

export class Desk {
  private readonly ports: DeskPorts
  private readonly questions: QuestionsService
  private readonly live: Map<string, Live>
  /** What the latest that ended were answered: one that never had a card is not in the core's `questions`. */
  private readonly ended: Map<string, AskResponse>
  /** Those whose card is on its way. */
  private readonly sending: Set<string>

  constructor(ports: DeskPorts) {
    this.ports = ports
    this.questions = ports.questions
    this.live = new Map()
    this.ended = new Map()
    this.sending = new Set()
  }

  /** One ask, held until the question is answered, its time is up, or `release` lets go of it. */
  ask(sessionId: string, questionId: string, asked: Asked, release: AbortSignal, note?: string): Promise<AskResponse> {
    const told = this.told(questionId)
    if (told !== undefined) return Promise.resolve(told)
    const live = this.live.get(questionId) ?? this.opened({ sessionId, questionId, asked, note })
    live.held?.({ kind: 'waiting' })
    const answer = this.hold(live, release)
    this.send(live)
    return answer
  }

  /** What the asker of a question that ended is answered; undefined for one that did not, or is not known. */
  told(questionId: string): AskResponse | undefined {
    return closedResponse(this.questions.get(questionId)) ?? this.ended.get(questionId)
  }

  /** Whether the question's card says something besides what is asked: `note` of its first ask. */
  isNoted(questionId: string): boolean {
    return this.live.get(questionId)?.note !== undefined
  }

  /** Whether the session is taken over, so that its cards may be answered. */
  isShown(sessionId: string): boolean {
    return this.ports.takeover.get(sessionId)?.enabled === true
  }

  /** The question a card was sent for, with what it asks. */
  find(questionId: string): (Question & { readonly asked: Asked }) | undefined {
    const question = this.questions.get(questionId)
    return question === undefined ? undefined : { ...question, asked: readAsked(question.payload, '') }
  }

  /** The session may show cards in Feishu now: those of what it asks go out. */
  show(sessionId: string): void {
    for (const live of this.live.values()) if (live.sessionId === sessionId) this.send(live)
  }

  /** Whether the question's asker still asks, so that an answer reaches it. */
  isAsked(questionId: string): boolean {
    const live = this.live.get(questionId)
    if (live === undefined) return false
    return live.held !== undefined || this.ports.clock.now() - live.heardAt < THERE_MS
  }

  /** The person answered in Feishu: whether it was still open, and is closed with `outcome` now. */
  answer(questionId: string, outcome: Outcome): boolean {
    const { text, response } = outcome
    if (this.questions.answer(questionId, { text, response: { ...response } }).outcome !== 'done') return false
    this.tell(questionId, outcome)
    return true
  }

  /**
   * It was settled elsewhere, which counts also over an answer given in Feishu meanwhile: its card says so. Of a session
   * taken over no more, what became of it is not even kept: a button left on the card would show it.
   */
  settle(questionId: string, outcome: Outcome): void {
    const { response } = outcome
    const sessionId = this.live.get(questionId)?.sessionId ?? this.questions.get(questionId)?.sessionId
    const text = sessionId !== undefined && this.isShown(sessionId) ? outcome.text : RELEASED
    const { question } = this.questions.answer(questionId, { text, response: { ...response } })
    this.tell(questionId, outcome)
    if (question !== undefined) this.redraw(question, text)
  }

  /** The session's process is gone, and everything it asked with it. */
  drop(sessionId: string, text: string): void {
    for (const { questionId } of this.unanswered(sessionId)) this.settle(questionId, { text, response: PASS })
  }

  /** What the session asks now, and what it asked whose card is still open though nobody asks any more. */
  unanswered(sessionId: string): readonly { readonly questionId: string; readonly asked: Asked }[] {
    const asking = this.asking(sessionId)
    const left = this.questions
      .list(sessionId, 'open')
      .filter(({ questionId }) => !this.live.has(questionId))
      .map(({ questionId, payload }) => ({ questionId, asked: readAsked(payload, '') }))
    return [...asking, ...left]
  }

  /** What the session asks now. */
  asking(sessionId: string): readonly { readonly questionId: string; readonly asked: Asked }[] {
    return [...this.live.values()].filter((live) => live.sessionId === sessionId)
  }

  private opened(question: Pick<Live, 'sessionId' | 'questionId' | 'asked' | 'note'>): Live {
    const live: Live = { ...question, heardAt: this.ports.clock.now(), held: undefined, outcome: undefined }
    this.live.set(question.questionId, live)
    return live
  }

  private hold(live: Live, release: AbortSignal): Promise<AskResponse> {
    const { promise, resolve } = Promise.withResolvers<AskResponse>()
    const letGo = (): void => {
      answer({ kind: 'waiting' })
    }
    const cancel = this.ports.clock.setTimeout(letGo, POLL_HOLD_MS)
    const answer = (response: AskResponse): void => {
      cancel()
      release.removeEventListener('abort', letGo)
      if (live.held === answer) live.held = undefined
      live.heardAt = this.ports.clock.now()
      resolve(response)
    }
    live.held = answer
    release.addEventListener('abort', letGo)
    if (release.aborted) letGo()
    return promise
  }

  /** Answers the asker, now or when it asks again. */
  private tell(questionId: string, outcome: Outcome): void {
    this.ended.set(questionId, outcome.response)
    const [oldest] = this.ended.keys()
    if (this.ended.size > ENDED_KEPT && oldest !== undefined) this.ended.delete(oldest)
    const live = this.live.get(questionId)
    if (live === undefined) return
    this.live.delete(questionId)
    live.outcome = outcome
    live.held?.(outcome.response)
  }

  /** Sends the question's card, once, when the session has where to show it. */
  private send(live: Live): void {
    const { bindings, log } = this.ports
    const { sessionId, questionId } = live
    if (this.sending.has(questionId) || this.questions.get(questionId) !== undefined) return
    const binding = bindings.get(sessionId)
    if (binding === undefined || !this.isShown(sessionId)) return
    this.sending.add(questionId)
    this.sent(live, binding.rootMessageId, binding.chatId)
      .catch((error: unknown) => {
        log.write('warn', 'question.not-sent', { session: sessionId, error, detail: { questionId } })
      })
      .finally(() => {
        this.sending.delete(questionId)
      })
  }

  /** The question's id keeps Feishu from posting its card twice, should the bridge stop before it is written down. */
  private async sent(live: Live, root: string, chatId: string): Promise<void> {
    const { feishu, cacheDir, clock, log, queue } = this.ports
    const { sessionId, questionId, asked, note } = live
    const options = { inThread: true, priority: 'P0' } as const
    const content = { card: openCard(questionId, asked, note) }
    const { messageId } = await feishu.reply(root, chatId, content, { ...options, uuid: questionId.slice(0, 50) })
    this.questions.open({
      questionId,
      sessionId,
      toolUseId: asked.kind === 'permission' ? null : questionId,
      kind: kindOf(asked),
      cardMessageId: messageId,
      payload: JSON.parse(JSON.stringify(asked)) as Parameters<QuestionsService['open']>[0]['payload'],
    })
    log.write('info', 'question.sent', { session: sessionId, detail: { questionId, kind: asked.kind } })
    queue()?.rang(sessionId, clock.now())
    // It was settled while its card was on its way.
    if (live.outcome !== undefined) this.settle(questionId, live.outcome)
    else if (asked.kind === 'plan' && isCut(asked) && this.isShown(sessionId)) {
      const whole = await textFile(feishu, cacheDir, '计划全文', asked.plan ?? '')
      if (this.isShown(sessionId)) await feishu.reply(root, chatId, whole, options)
    }
  }

  /** Closes the question's card with `text`. */
  private redraw({ sessionId, questionId, cardMessageId, payload }: Question, text: string): void {
    if (cardMessageId === null) return
    this.ports.feishu
      .patch(cardMessageId, closedCard(readAsked(payload, ''), text), { priority: 'P0' })
      .catch((error: unknown) => {
        this.ports.log.write('warn', 'question.not-redrawn', { session: sessionId, error, detail: { questionId } })
      })
  }
}

/** The core has no kind for a permission: it is a notice of a prompt on the machine, one that can be answered. */
function kindOf({ kind }: Asked): QuestionKind {
  return kind === 'permission' ? 'notice' : kind
}

/** What a closed question's asker is answered; undefined while it is open, or not written down. */
function closedResponse(question: Question | undefined): AskResponse | undefined {
  if (question === undefined || question.status === 'open') return undefined
  return outcomeOf(question).response
}

/** What came of a closed question, as `answer` wrote it. */
export function outcomeOf({ answer }: Question): Outcome {
  return (answer as Outcome | null) ?? { text: '已失效', response: PASS }
}
