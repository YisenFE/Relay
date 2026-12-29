// The `takeover` plugin as the tests install it: its own constructor, on a marker that notes what it is asked (marks.ts).

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { createTakeover } from '../../../../src/plugins/takeover/plugin.ts'
import { marks } from '../../marks.ts'

function createFixture(input: FactoryInput<'security' | 'takeover'>) {
  return createTakeover(input, async (rootMessageId, marked) => {
    marks.asked.push([rootMessageId, marked])
    await marks.under
    if (marks.trouble !== undefined) throw marks.trouble
  })
}

export const plugin: PluginModule<'security' | 'takeover'> = {
  sections: ['security', 'takeover'],
  factory: createFixture,
}
