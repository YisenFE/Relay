// A fixture whose setup, while claude.config_dirs holds HANG, ends only when the fake clock reaches HANG_MS, or when the
// kernel aborts it: a test holds a reload in progress with it.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

export const HANG = 'hang'

export const HANG_MS = 60_000

function createHanging({ config, store, log, clock }: FactoryInput<'claude'>) {
  return host.plugin({
    name: 'hanging',
    version: '1.0.0',
    async setup(ctx) {
      if (config.claude.config_dirs.includes(HANG)) {
        log.write('info', 'hanging.waiting')
        await new Promise<void>((resolve, reject) => {
          const cancel = clock.setTimeout(resolve, HANG_MS)
          ctx.signal.addEventListener(
            'abort',
            () => {
              cancel()
              reject(new Error('the hanging setup was aborted'))
            },
            { once: true },
          )
        })
      }
      counted(store)
    },
  })
}

export const plugin: PluginModule<'claude'> = { sections: ['claude'], factory: createHanging }
