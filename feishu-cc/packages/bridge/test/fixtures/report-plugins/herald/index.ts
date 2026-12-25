// A fixture that reports `setup <n>` from the setup of its n-th object and `dispose <n>` from its dispose(), with the
// number as a fact beside the message; the dispose() writes `disposed-<n>` to the store first, so that a test sees it
// ran. Each setup keeps the cacheDir it got in the `cacheDirs` list of its store. It reads `takeover`, so that a change
// of it gives the plugin a new object, and taps menu.click on the key `herald`, which rival taps too.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { append } from '../../heard.ts'
import { counted } from '../../setups.ts'

function answer(): string {
  return 'herald'
}

function createHerald({ store, report, cacheDir }: FactoryInput<'takeover'>) {
  return host.plugin({
    name: 'herald',
    version: '1.0.0',
    'menu.click': { herald: answer },
    setup() {
      const n = counted(store)
      append(store, 'cacheDirs', cacheDir)
      report({ message: `setup ${String(n)}`, n })
      return {
        dispose() {
          store.set(`disposed-${String(n)}`, true)
          report({ message: `dispose ${String(n)}`, n })
        },
      }
    },
  })
}

export const plugin: PluginModule<'takeover'> = { sections: ['takeover'], factory: createHerald }
