// A fixture that calls config.update from its setup() (test/config-update.test.ts), while the lifecycle operation that
// activates it is still running: it turns takeover.default_new on, once, and writes what update returned to its store.

import { config, type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'

function createEarly({ store }: FactoryInput<never>) {
  return host.plugin({
    name: 'early',
    version: '1.0.0',
    deps: [config],
    setup(ctx) {
      if (store.get('result') !== undefined) return
      const result = ctx.use(config).update([{ path: ['takeover', 'default_new'], value: true }])
      store.set('result', result)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createEarly }
