// The `new-session` plugin as the tests install it: its own constructor, opening the fake adapter's sessions
// (wiring-plugins/adapter), under the home directory FAKE_HOME.

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { createNewSession } from '../../../../src/plugins/new-session/plugin.ts'
import { FAKE_HOME } from '../../machine.ts'
import { WIRED_AGENT } from '../../wired.ts'

function createFixture(input: FactoryInput<'security' | 'new_session'>) {
  return createNewSession(input, { agent: WIRED_AGENT, home: FAKE_HOME })
}

export const plugin: PluginModule<'security' | 'new_session'> = {
  sections: ['security', 'new_session'],
  factory: createFixture,
}
