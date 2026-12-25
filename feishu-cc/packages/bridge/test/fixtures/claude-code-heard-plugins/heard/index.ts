// Beside the `claude-code` fixture, from a plugin root of its own so that only the tests that want it load it: what the
// core raised of a session's state, its turns' ends and its stuck commands, and the subcommands `on` and `off` of
// `/feishu`, as M7's `takeover` will tap them. Both go to test/fixtures/session-heard.ts.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { sessionHeard } from '../../session-heard.ts'

function createHeard() {
  return host.plugin({
    name: 'heard',
    version: '1.0.0',
    'session.state': (sessionId, state) => {
      sessionHeard.states.push({ sessionId, state })
    },
    'turn.completed': (sessionId, turn) => {
      sessionHeard.turns.push({ sessionId, turn })
    },
    'inbound.stuck': (sessionId, stuck) => {
      sessionHeard.stuck.push({ sessionId, stuck })
    },
    'command.terminal': {
      on: (command) => sessionHeard.dispatched(command),
      off: (command) => sessionHeard.dispatched(command),
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createHeard }
