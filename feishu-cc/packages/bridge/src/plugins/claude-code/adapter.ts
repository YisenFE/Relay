// What the core asks the adapter through `agent.adapter` (spec §5.4, §6.2), dispatched by the request's `op` to the
// function of that op. Each op's function is added to OPS by the ticket that does it: `listableChanged` (ticket 26),
// `cancel` (28), `classify` (29), `spawn` and `resume` (30), `history` (M7), `answer`, `ask`. An op with no function yet
// answers nothing, which the core handles for each as no handler answering (the kernel gives the caller undefined).

import type { AdapterAnswer, AdapterRequest } from '../../host/contract.ts'
import { cancel } from './abort.ts'
import { answer } from './answer.ts'
import { askAside } from './ask.ts'
import { classify } from './classify.ts'
import type { Generation } from './generation.ts'
import { history } from './history.ts'
import { spawnSession } from './launch.ts'
import { listableChanged } from './listable.ts'
import { resumeSession } from './resume.ts'

/** The function of one op: what it answers the request with, or a promise of it; `signal` aborts with its call. */
export type Op<K extends AdapterRequest['op']> = (
  generation: Generation,
  request: Extract<AdapterRequest, { readonly op: K }>,
  signal: AbortSignal,
) => AdapterAnswer | Promise<AdapterAnswer>

/** The function of each op the adapter answers. */
export type Ops = { readonly [K in AdapterRequest['op']]?: Op<K> }

/** The ops the adapter answers now. */
export const OPS: Ops = {
  answer,
  ask: askAside,
  cancel,
  classify,
  history,
  listableChanged,
  spawn: spawnSession,
  resume: resumeSession,
}

/** The answer of the function of the request's op; undefined, no answer, when the op has none. */
export function adapt(
  generation: Generation,
  request: AdapterRequest,
  signal: AbortSignal,
  ops: Ops = OPS,
): AdapterAnswer | Promise<AdapterAnswer> | undefined {
  const op = ops[request.op] as Op<AdapterRequest['op']> | undefined
  return op?.(generation, request, signal)
}
