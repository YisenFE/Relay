// The `listableChanged` op of `agent.adapter` (spec §4.3 "票 34 的实现" the first point, §7.2 "长轮询和放手"): the core
// committed a message of the session as `sent`, so the commands it may list changed; the held polls are looked at again
// at once, and the handler answers `true`.

import type { AdapterAnswer, AdapterRequest } from '../../host/contract.ts'
import type { Generation } from './generation.ts'

export function listableChanged(
  generation: Generation,
  _request: Extract<AdapterRequest, { readonly op: 'listableChanged' }>,
): AdapterAnswer {
  generation.polls.recheck()
  return true
}
