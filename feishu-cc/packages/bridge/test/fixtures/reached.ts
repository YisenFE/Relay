// The core's services as the `reach` fixture (test/fixtures/claude-code-plugins/reach/) got them in its latest setup(),
// for the tests of the `claude-code` plugin (test/claude-code-world.ts), and every `session.moved`, `session.state` and
// `inbound.state` it heard.

import type { InboundChange, SessionMoved, SessionState } from '../../src/host/contract.ts'
import type { Via } from './wired.ts'

/** A `session.state` as the core raised it, with its session. */
export interface Stated {
  readonly sessionId: string
  readonly state: SessionState
}

export const reached: {
  via: Via | undefined
  moved: SessionMoved[]
  states: Stated[]
  changes: InboundChange[]
} = {
  via: undefined,
  moved: [],
  states: [],
  changes: [],
}
