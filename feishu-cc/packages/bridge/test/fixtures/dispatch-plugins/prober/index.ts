// A fixture whose setup runs `probe.setup` (test/fixtures/heard.ts) and then waits until the fake clock reaches
// PROBE_MS: what the probe does happens inside the use() that activates it.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { probe } from '../../heard.ts'

export const PROBE_MS = 30_000

function createProber({ clock }: FactoryInput<'log'>) {
  return host.plugin({
    name: 'prober',
    version: '1.0.0',
    async setup() {
      probe.setup?.()
      await new Promise<void>((resolve) => {
        clock.setTimeout(resolve, PROBE_MS)
      })
    },
  })
}

export const plugin: PluginModule<'log'> = { sections: ['log'], factory: createProber }
