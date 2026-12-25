// What the receiver of test/fixtures/feishu-receive-plugins/ shares with the tests of the `feishu` plugin's receiving
// (test/feishu-receive.test.ts): the group messages it heard of feishu.inbound and how it answers each call of that
// hook; and the main chat's text command `/hold`, which it holds until the test lets it go, so that claim does not
// return before then. One per test file, as a module is; each test resets it first.

import type { GroupMessage } from '../../src/plugins/feishu/contract.ts'

/** How the receiver answers a call of feishu.inbound: at once; not until the call is aborted; or by throwing. */
export type Answering = 'at-once' | 'hang' | 'throw'

export class Receiving {
  /** The group messages the receiver heard, in order. */
  readonly heard: GroupMessage[] = []
  answering: Answering = 'at-once'
  /** What lets each `/hold` held go. */
  private readonly held: (() => void)[] = []

  /** Forgets what was heard and lets go of what is held; answers at once again. */
  reset(): void {
    this.heard.length = 0
    this.answering = 'at-once'
    this.letGo()
  }

  /** Settles once the test lets go of it. */
  hold(): Promise<void> {
    return new Promise((resolve) => {
      this.held.push(resolve)
    })
  }

  /** How many `/hold` commands are held. */
  holding(): number {
    return this.held.length
  }

  /** Lets go of every `/hold` held. */
  letGo(): void {
    for (const resolve of this.held.splice(0)) resolve()
  }
}

export const receiving = new Receiving()
