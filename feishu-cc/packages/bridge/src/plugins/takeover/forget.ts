// Forgetting the sessions nobody uses (spec §9.6): checked once an hour. One not taken over goes a week after the last
// process on it ended; one taken over after 30 days, its takeover turned off and the topic told. A message sent in the
// topic resumes the session, which starts its days again. Its topic stays bound, for when it is opened again.

import { type Session, sessions, takeover } from '../../host/contract.ts'
import { background } from './parts.ts'
import type { Topics } from './topics.ts'

const HOUR_MS = 3_600_000

/** How long a session not taken over stays once nothing holds it open: 7 days. */
export const KEPT_MS = 604_800_000

/** How long one taken over does: 30 days. */
export const KEPT_TAKEN_MS = 2_592_000_000

export class Forgetting {
  private readonly topics: Topics
  private cancel: (() => void) | undefined

  constructor(topics: Topics) {
    this.topics = topics
  }

  start(): void {
    this.cancel = this.topics.parts.clock.setTimeout(() => {
      this.start()
      background(this.topics.parts, 'takeover.forget-failed', () => this.check())
    }, HOUR_MS)
  }

  stop(): void {
    this.cancel?.()
  }

  private async check(): Promise<void> {
    for (const session of this.topics.parts.ctx.use(sessions).all())
      if (this.due(session)) await this.forget(session.sessionId)
  }

  private due({ sessionId, detachedSince }: Session): boolean {
    if (detachedSince === null) return false
    return this.topics.parts.clock.now() - detachedSince >= (this.topics.enabled(sessionId) ? KEPT_TAKEN_MS : KEPT_MS)
  }

  private async forget(sessionId: string): Promise<void> {
    const { ctx } = this.topics.parts
    const taken = this.topics.enabled(sessionId)
    if (taken) ctx.use(takeover).set(sessionId, false, 'forgotten')
    ctx.use(sessions).forget(sessionId)
    if (taken)
      await this.topics.say(sessionId, '这个会话 30 天没有动静，已自动停止接管。在电脑上重新打开它之后可以再接管。')
  }
}
