// How long the command loop waits after a failed round: 1, 2, 4 seconds, then the protocol's BACKOFF_CAP_MS for as long
// as the bridge stays away. The cap bounds how soon the session reconnects once the bridge is back (measured: about 2 s
// after a restart).

import { BACKOFF_CAP_MS } from './protocol.ts'

const FIRST_MS = 1000

/** `failures` counts the failed rounds in a row, the one just failed included; none waits the first step too. */
export function backoffDelay(failures: number): number {
  return Math.min(FIRST_MS * 2 ** Math.max(failures - 1, 0), BACKOFF_CAP_MS)
}
