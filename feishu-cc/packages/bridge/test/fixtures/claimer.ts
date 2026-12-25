// What the pairing fixture shares with the tests that drive it (test/pair.test.ts): the core's `inbound` service as the
// fixture `claimer` (pair-plugins/claimer) reaches it through the kernel, set by each of its setups, so the latest
// generation's of the latest bridge. A test hands a message to `claim` through it, as the Feishu plugin does.

import type { InboundService } from '../../src/host/contract.ts'

export const claimer: { inbound: InboundService | undefined } = { inbound: undefined }
