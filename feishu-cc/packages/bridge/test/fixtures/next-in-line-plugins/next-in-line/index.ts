// The `next-in-line` plugin as it ships, but for whether the person is at the computer, which the test says
// (test/fixtures/presence.ts) and no `ioreg` is asked.

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { createNextInLine } from '../../../../src/plugins/next-in-line/plugin.ts'
import type { Presence } from '../../../../src/plugins/next-in-line/stops.ts'
import { person } from '../../presence.ts'

function told(): Promise<Presence> {
  person.asked += 1
  return person.now instanceof Error ? Promise.reject(person.now) : Promise.resolve(person.now)
}

function create(input: FactoryInput<'security' | 'reminder'>) {
  return createNextInLine(input, told)
}

export const plugin: PluginModule<'security' | 'reminder'> = { sections: ['security', 'reminder'], factory: create }
