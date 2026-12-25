// A question the session puts to the person, asked of the bridge while the terminal shows its own dialog (protocol rule
// 19): whichever answers first counts. Nothing here ever holds the terminal's dialog up: with no bridge the question is
// only asked again and again, until the terminal settles it.

import { backoffDelay } from './backoff.ts'
import { type BridgeClient, BridgeError } from './client.ts'
import type { Host } from './host.ts'
import { messageOf } from './message.ts'
import type { Asked, AskResponse, Settled } from './protocol.ts'

/** What the person answered in Feishu. */
export type Answer = Exclude<AskResponse, { readonly kind: 'waiting' | 'pass' }>

/** An ask answered `waiting` sooner than this is followed by the next only once this much has passed since it went. */
export const MIN_ROUND_MS = 1000

export interface QuestionPorts {
  readonly host: Pick<Host, 'after' | 'now' | 'debug'>
  readonly client: Pick<BridgeClient, 'ask' | 'settled'>
}

export class Question {
  /** Resolves with the person's answer in Feishu; never settles when there comes none. */
  readonly answer: Promise<Answer>
  private readonly ports: QuestionPorts
  private readonly sessionId: string
  private readonly questionId: string
  private over: boolean

  constructor(ports: QuestionPorts, sessionId: string, questionId: string, asked: Asked) {
    this.ports = ports
    this.sessionId = sessionId
    this.questionId = questionId
    this.over = false
    this.answer = new Promise((resolve) => {
      void this.askUntilOver(asked, resolve)
    })
  }

  /** The terminal settled it first: asks no more, and tells the bridge until it answers. */
  settled(outcome: Settled): void {
    this.over = true
    void this.report(outcome)
  }

  private async askUntilOver(asked: Asked, answered: (answer: Answer) => void): Promise<void> {
    let failures = 0
    while (this.isOpen()) {
      const sentAt = this.ports.host.now()
      const response = await this.asking(asked)
      if (!this.isOpen()) return
      if (response === undefined) {
        failures += 1
        await this.sleep(backoffDelay(failures))
      } else if (response.kind === 'waiting') {
        failures = 0
        await this.sleep(Math.min(MIN_ROUND_MS, Math.max(0, MIN_ROUND_MS - (this.ports.host.now() - sentAt))))
      } else {
        this.over = true
        if (response.kind !== 'pass') answered(response)
      }
    }
  }

  private isOpen(): boolean {
    return !this.over
  }

  /** One round; undefined when the bridge did not answer it. */
  private async asking(asked: Asked): Promise<AskResponse | undefined> {
    try {
      return await this.ports.client.ask(this.sessionId, this.questionId, { asked })
    } catch (error) {
      this.ports.host.debug(`question ${this.questionId}: ${messageOf(error)}`)
      return undefined
    }
  }

  /** A bridge that answered and refused keeps refusing: only one that did not answer is told again. */
  private async report(outcome: Settled): Promise<void> {
    for (let failures = 1; ; failures += 1) {
      try {
        await this.ports.client.settled(this.sessionId, this.questionId, { outcome })
        return
      } catch (error) {
        this.ports.host.debug(`the end of question ${this.questionId}: ${messageOf(error)}`)
        if (!(error instanceof BridgeError) || error.kind !== 'unreachable') return
      }
      await this.sleep(backoffDelay(failures))
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.ports.host.after(ms, resolve)
    })
  }
}
