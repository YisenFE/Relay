// What the fault fixtures share: each puts into `breakers`, by name, what makes its latest object throw from code of its
// own, so that a test makes a fault on demand. The fault boundary hears uncaught exceptions from a source of process
// events, and node:test fails a test that lets one go uncaught, so a fixture throws from a timer on the bridge's fake
// clock: the error comes out of FakeClock.advance with its real stack, and the test hands it to the fake source.

import type { ErrorCode } from '@excitedjs/dreamux-kernel'

/** Sets a timer `ms` from now, on the bridge's clock, that throws: a KernelError of `code` when one is given. */
export type Breaker = (ms: number, code?: ErrorCode) => void

/** By name, set by each fixture's setup(): the latest object's. */
export const breakers = new Map<string, Breaker>()
