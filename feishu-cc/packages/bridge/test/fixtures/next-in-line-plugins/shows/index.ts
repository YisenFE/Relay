// A plugin in place of those that show a session in its topic (`render`, `questions`): it hands the test how they tell
// the queue that the phone rang there (test/fixtures/shows.ts).

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { nextInLine } from '../../../../src/plugins/next-in-line/contract.ts'
import { shows } from '../../shows.ts'

function createShows() {
  return host.plugin({
    name: 'shows',
    version: '1.0.0',
    optional: [nextInLine],
    setup(ctx) {
      shows.rang = (sessionId, at) => ctx.use(nextInLine)?.rang(sessionId, at)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createShows }
