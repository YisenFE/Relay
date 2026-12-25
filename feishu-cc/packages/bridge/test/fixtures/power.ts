// What the `power` fixture (test/fixtures/power-plugins/power/) shares with the tests: a way to tell power.event as the
// power plugin does, through the kernel, to whatever taps it. Set by each of the fixture's setups,
// so the latest bridge's; one per test file, as a module is, which each world resets.

import assert from 'node:assert/strict'
import type { PowerEvent } from '../../src/plugins/power/contract.ts'

export class Power {
  /** Calls power.event with an event, through the fixture's ctx; undefined until the fixture is set up. */
  call: ((event: PowerEvent) => Promise<void>) | undefined = undefined

  /** Tells `event` to the plugins that tap power.event, and resolves once each of them has taken it. */
  tell(event: PowerEvent): Promise<void> {
    assert.ok(this.call, 'the power fixture is set up')
    return this.call(event)
  }

  /** Forgets the fixture's ctx. */
  reset(): void {
    this.call = undefined
  }
}

export const power = new Power()
