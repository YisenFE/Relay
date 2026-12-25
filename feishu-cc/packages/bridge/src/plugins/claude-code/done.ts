// POST /sessions/{id}/commands/{cmd}/done, a result (protocol rule 6; spec §7.2 "先确认、后执行" item 5): from whoever
// sends it, the holder or not, replaced or not, the first result of the attempt is taken (`delivery.report`), and every
// one is acknowledged with 200, a result sent again or late included. An abort's result is the adapter's own and never
// reaches the core: the abort is done with (abort.ts).

import { doneRequest } from '@feishu-cc/mod/protocol'
import { delivery, type EndpointRequest } from '../../host/contract.ts'
import { isAbort, resultOf } from './commands.ts'
import type { Generation } from './generation.ts'

/** The path template of a done (protocol `donePath`). */
export const DONE_TEMPLATE = '/sessions/{id}/commands/{cmd}/done'

/** Handles a result of the command in the path; the empty answer, once its transaction committed. */
export function done(generation: Generation, request: EndpointRequest): Record<string, never> {
  const { result } = doneRequest(request.body, '')
  const commandId = String(request.params['cmd'])
  if (isAbort(commandId)) {
    generation.aborts.done(commandId, result)
    return {}
  }
  const taken = resultOf(result)
  if (taken !== undefined)
    generation.change(() => {
      generation.parts.ctx.use(delivery).report(commandId, taken)
    })
  return {}
}
