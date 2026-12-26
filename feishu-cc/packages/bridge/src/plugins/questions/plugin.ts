// The `questions` plugin (spec §7.6). This file wires; the work is in desk.ts (what is asked now, held and answered),
// clicks.ts (what the buttons do), permissions.ts (what is particular to a permission), cards.ts and answers.ts. It taps
// the two endpoints of protocol rule 19 itself: what is asked, and how it is answered, is this plugin's alone, whichever
// process asks.

import { askRequest, type Settled, settledRequest } from '@feishu-cc/mod/protocol'
import manifest from '../../../package.json' with { type: 'json' }
import {
  bindings,
  type CardAction,
  type EndpointRequest,
  type FactoryInput,
  host,
  questions,
  sessions,
  takeover,
} from '../../host/contract.ts'
import { feishu } from '../feishu/contract.ts'
import { nextInLine } from '../next-in-line/contract.ts'
import { ACTIONS, answeredText } from './cards.ts'
import { allow, approve, choose, deny, press, revise, submitted } from './clicks.ts'
import { Desk, type Outcome, PASS } from './desk.ts'
import { Permissions } from './permissions.ts'

/** The path templates of an ask and of its end (protocol `askPath`, `settledPath`). */
const ASK_TEMPLATE = '/sessions/{id}/questions/{question}/ask'
const SETTLED_TEMPLATE = '/sessions/{id}/questions/{question}/settled'

/** The `questions` plugin, versioned as the bridge is. */
export function createQuestions({ clock, log, cacheDir }: FactoryInput<never>) {
  return host.plugin({
    name: 'questions',
    version: manifest.version,
    deps: [feishu, questions, sessions, bindings, takeover],
    optional: [nextInLine],
    setup(ctx) {
      const desk = new Desk({
        clock,
        log,
        cacheDir,
        questions: ctx.use(questions),
        bindings: ctx.use(bindings),
        takeover: ctx.use(takeover),
        feishu: ctx.use(feishu),
        queue: () => ctx.use(nextInLine),
      })
      const { signal } = ctx
      const uses = { clock, signal, sessions: ctx.use(sessions), takeover: ctx.use(takeover) }
      const permissions = new Permissions(uses, desk)
      const parts = { desk, permissions }
      return {
        'local.endpoint': {
          [ASK_TEMPLATE]: (request: EndpointRequest, release: AbortSignal) => ask(parts, request, release),
          [SETTLED_TEMPLATE]: (request: EndpointRequest) => settled(parts, request),
        },
        'card.action': {
          [ACTIONS.choose]: (action: CardAction) => press(desk, action, choose),
          [ACTIONS.submit]: (action: CardAction) => press(desk, action, submitted),
          [ACTIONS.approve]: (action: CardAction) =>
            press(desk, action, approve, (sessionId) => {
              permissions.planApproved(sessionId)
            }),
          [ACTIONS.revise]: (action: CardAction) => press(desk, action, revise),
          [ACTIONS.allow]: (action: CardAction) =>
            // Only what the card said is done: one sent before the plan was approved allows its call alone.
            press(desk, action, (asked, _action, { sessionId, questionId }) =>
              allow(asked, desk.isNoted(questionId) ? permissions.modeAfter(sessionId, asked) : undefined),
            ),
          [ACTIONS.deny]: (action: CardAction) => press(desk, action, deny),
        },
        'takeover.changed': (sessionId, { enabled }) => {
          if (enabled) desk.show(sessionId)
          else permissions.release(sessionId)
        },
        'binding.changed': (sessionId) => {
          desk.show(sessionId)
        },
        'session.state': (sessionId, state) => {
          permissions.changed(sessionId, state)
        },
        'turn.completed': (sessionId) => {
          permissions.turnOver(sessionId)
        },
        'session.liveness': (sessionId, liveness) => {
          if (liveness !== 'detached') return
          desk.drop(sessionId, GONE)
          permissions.planOff(sessionId)
        },
      }
    },
  })
}

const GONE = '已失效：会话的终端已经退出'

interface Parts {
  readonly desk: Desk
  readonly permissions: Permissions
}

async function ask({ desk, permissions }: Parts, request: EndpointRequest, release: AbortSignal) {
  const { asked } = askRequest(request.body, '')
  const [sessionId, questionId] = idsOf(request)
  if (asked.kind === 'permission') return { ...(await permissions.ask(sessionId, questionId, asked, release)) }
  if (asked.kind === 'plan' && desk.told(questionId) === undefined) permissions.planOff(sessionId)
  const answer = desk.ask(sessionId, questionId, asked, release)
  permissions.look(sessionId)
  return { ...(await answer) }
}

function settled({ desk, permissions }: Parts, request: EndpointRequest): Record<string, never> {
  const { outcome } = settledRequest(request.body, '')
  const [sessionId, questionId] = idsOf(request)
  const { asked } = desk.asking(sessionId).find((one) => one.questionId === questionId) ?? desk.find(questionId) ?? {}
  if (asked?.kind === 'plan' && outcome.kind !== 'approved') permissions.planOff(sessionId)
  const text = asked?.kind === 'permission' ? permissions.cancelledText(sessionId) : settledText(outcome)
  desk.settle(questionId, { text, response: PASS })
  return {}
}

function idsOf({ params }: EndpointRequest): readonly [sessionId: string, questionId: string] {
  return [String(params['id']), String(params['question'])]
}

/** What the terminal made of a question, in words. */
function settledText(outcome: Settled): Outcome['text'] {
  if (outcome.kind === 'answered') return answeredText('已在终端回答', outcome.answers)
  if (outcome.kind === 'cancelled') return '已在终端取消，或已拒绝'
  return outcome.mode === undefined ? '已在终端批准' : `已在终端批准，之后是 ${outcome.mode} 模式`
}
