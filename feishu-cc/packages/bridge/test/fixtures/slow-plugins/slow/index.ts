// A fixture whose setup ends only when the clock it was given reaches SLOW_MS, or when the kernel aborts it: the test
// moves the fake clock to let the start go on, and so sees what waits for the plugins to be installed.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'

export const SLOW_MS = 5000

function createSlow({ store, log, clock }: FactoryInput<never>) {
  return host.plugin({
    name: 'slow',
    version: '1.0.0',
    setup(ctx) {
      log.write('info', 'slow.waiting')
      return new Promise<void>((resolve, reject) => {
        const cancel = clock.setTimeout(() => {
          store.set('ready', clock.now())
          resolve()
        }, SLOW_MS)
        ctx.signal.addEventListener(
          'abort',
          () => {
            cancel()
            reject(new Error('the slow setup was aborted'))
          },
          { once: true },
        )
      })
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createSlow }
