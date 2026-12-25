// The entry for the pairing tests (test/pair.test.ts, test/fixtures/claimer.ts): it hands the test the core's `inbound`
// service as it reaches it through the kernel, as the Feishu plugin calls it. It reads `security`, so a reload that
// changes the allowlist gives it a new object, which the bridge's builtWith('claimer') tells.

import { host, inbound, type PluginModule } from '../../../../src/host/contract.ts'
import { claimer } from '../../claimer.ts'

function createClaimer() {
  return host.plugin({
    name: 'claimer',
    version: '1.0.0',
    deps: [inbound],
    setup(ctx) {
      claimer.inbound = ctx.use(inbound)
    },
  })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createClaimer }
