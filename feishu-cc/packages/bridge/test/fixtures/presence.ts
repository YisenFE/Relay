// Whether the person is at the computer, as the `next-in-line` fixture (next-in-line-plugins/) is told: a test sets it.

import type { Presence } from '../../src/plugins/next-in-line/stops.ts'

export const AT_COMPUTER: Presence = { locked: false, idleMs: 0 }

/** What the plugin is told; an error, that it cannot be told. */
export const person: { now: Presence | Error; asked: number } = { now: AT_COMPUTER, asked: 0 }
