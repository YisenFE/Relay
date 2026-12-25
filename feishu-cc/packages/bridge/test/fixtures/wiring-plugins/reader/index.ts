// A fixture that is no agent adapter and reads the factory's `installed()` (spec §5.2 "工厂收到的东西"): in its setup(),
// and later through the function it got, both into `wired.installed` (test/fixtures/wired.ts).

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { wired } from '../../wired.ts'

function createReader({ installed }: FactoryInput<never>) {
  return host.plugin({
    name: 'reader',
    version: '1.0.0',
    setup() {
      wired.installed.set('reader', { atSetup: installed(), now: installed })
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createReader }
