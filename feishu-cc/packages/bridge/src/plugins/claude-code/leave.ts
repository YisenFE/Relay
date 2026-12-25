// POST /sessions/{id}/leave (protocol rule 11; spec §7.2 "谁持有会话"): the mod was turned off in this instance's
// process, which goes on. From the process's newest instance it marks the member left, so that it is not eligible though
// it may still be present, and what the instance confirmed and never reported is unknown to the core (rule 6); from any
// other it changes nothing. One transaction of the core's with the members' store, answered once it committed. What the
// session's liveness becomes is the check's (liveness.ts).

import { leaveRequest } from '@feishu-cc/mod/protocol'
import type { EndpointRequest } from '../../host/contract.ts'
import type { Generation } from './generation.ts'

/** Handles a leave of the session in the path; the empty answer, once its transaction committed. */
export function leave(generation: Generation, request: EndpointRequest): Record<string, never> {
  const { instanceId } = leaveRequest(request.body, '')
  const sessionId = String(request.params['id'])
  generation.change((members) => {
    if (!members.leave(sessionId, instanceId)) return
    generation.lost(instanceId)
  })
  return {}
}
