// What the plugins of test/fixtures/feishu-link-plugins/ share with the tests: the changes of feishu.connection the
// watcher heard, whether it holds each call until the call is aborted, the App ID the sidecar fails to build with, and
// whether the sidecar has the connection of the generation of `feishu` staged beside it come up first. One per test
// file, as a module is; each test resets it first.

import type { ConnectionChange } from '../../src/plugins/feishu/contract.ts'

/** The App ID whose generation of the sidecar fails its setup(), so that the batch it is in rolls back. */
export const FAILING_APP = 'cli_00000000000000ee'

export class Watch {
  /** What the watcher heard of feishu.connection, in order. */
  readonly heard: ConnectionChange[] = []
  /** Whether the watcher holds each call it gets until the call is aborted. */
  hang = false
  /**
   * Whether the sidecar's setup() in an upgrade has the connection the new generation of `feishu` opened come up, lets
   * what that sets going run, and writes down in `whileStaged` what the watcher had heard by then, before it ends.
   */
  upWhileStaged = false
  /** What the watcher had heard once the staged generation's connection came up (`upWhileStaged`). */
  whileStaged: ConnectionChange[] | undefined = undefined
  /** When, on the bridge's clock, the staged generation's connection came up (`upWhileStaged`). */
  upAt: number | undefined = undefined

  /** Forgets what was heard, and holds and brings up nothing. */
  reset(): void {
    this.heard.length = 0
    this.hang = false
    this.upWhileStaged = false
    this.whileStaged = undefined
    this.upAt = undefined
  }
}

export const watch = new Watch()
