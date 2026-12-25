// POST /sessions/{id}/commands/{cmd}/start, confirming (protocol rules 5, 14 and 16; spec §7.2 "先确认、后执行" items 3
// and 4, §4.3 "`confirm` 回 `void` 的各格"): the mod asks before it runs a command, and is answered 200 with a decision,
// always. The adapter judges who asks: the newest instance of the session's registered holder, while the session is not
// handed over (`Members.holderOf`); the core decides from that and its own record, in the same transaction, and queues
// the message again when the decision is `void` and nobody else confirmed it (`delivery.confirm`). An
// abort's id is the adapter's own, told apart here first (`isAbort`, commands.ts) and never handed to the core: the
// adapter decides it (abort.ts).

import { type StartResponse, startRequest } from '@feishu-cc/mod/protocol'
import { delivery, type EndpointRequest } from '../../host/contract.ts'
import { isAbort } from './commands.ts'
import type { Generation } from './generation.ts'

/** The path template of a start (protocol `startPath`). */
export const START_TEMPLATE = '/sessions/{id}/commands/{cmd}/start'

/** Handles a start of the command in the path; the decision, once its transaction committed. */
export function start(generation: Generation, request: EndpointRequest): StartResponse {
  const { instanceId } = startRequest(request.body, '')
  const sessionId = String(request.params['id'])
  const commandId = String(request.params['cmd'])
  if (isAbort(commandId)) return generation.change((members) => generation.aborts.start(members, instanceId, commandId))
  const decision = generation.change((members) => {
    const rightAsker = members.holderOf(sessionId) === instanceId
    return generation.parts.ctx.use(delivery).confirm(commandId, instanceId, rightAsker)
  })
  if (decision.decision === 'execute') generation.stuck.executed(sessionId, instanceId, commandId)
  return decision
}
