// The `group` plugin as the tests install it: its own constructor, opening the fake adapter's sessions
// (wiring-plugins/adapter) under FAKE_HOME, and reading groups as the test says (fixtures/talk.ts).

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { createGroup } from '../../../../src/plugins/group/plugin.ts'
import { FAKE_HOME } from '../../machine.ts'
import { talk } from '../../talk.ts'
import { WIRED_AGENT } from '../../wired.ts'

function createFixture(input: FactoryInput<'security' | 'new_session'>) {
  return createGroup(input, { agent: WIRED_AGENT, home: FAKE_HOME, readChat: (place) => talk.read(place) })
}

export const plugin: PluginModule<'security' | 'new_session'> = {
  sections: ['security', 'new_session'],
  factory: createFixture,
}
