// Beside the `claude-code` fixture, what a test of following transcripts watches and drives (test/claude-code-world.ts):
// every `session.update` the core raises, heard at the root, where every session's is heard, and the core's sync
// progress, which the test sets as M7's rendering would. Both go to test/fixtures/transcript-files.ts.

import { host, type PluginModule, sync } from '../../../../src/host/contract.ts'
import { transcripts } from '../../transcript-files.ts'

function createUpdates() {
  return host.plugin({
    name: 'updates',
    version: '1.0.0',
    deps: [sync],
    setup(ctx) {
      transcripts.sync = ctx.use(sync)
    },
    'session.update': (sessionId, update) => {
      transcripts.updates.push({ sessionId, update })
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createUpdates }
