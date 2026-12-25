// A fixture that hears session.forgotten at the root and notes `<object>:<session>` in its store's `heard` list, where
// `<object>` counts the objects its factory built. While claude.config_dirs holds HANG its setup ends only when the
// fake clock reaches HANG_MS (or the kernel aborts it): a test holds an upgrade of it before its commit.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { append } from '../../heard.ts'
import { counted } from '../../setups.ts'

export const HANG = 'hang'

export const HANG_MS = 60_000

function createShifter({ config, store, log, clock }: FactoryInput<'takeover' | 'claude'>) {
  let object = 0
  return host.plugin({
    name: 'shifter',
    version: '1.0.0',
    'session.forgotten': (session) => {
      append(store, 'heard', JSON.stringify(`${String(object)}:${session}`))
    },
    async setup(ctx) {
      if (config.claude.config_dirs.includes(HANG)) {
        log.write('info', 'shifter.waiting')
        await new Promise<void>((resolve, reject) => {
          const cancel = clock.setTimeout(resolve, HANG_MS)
          ctx.signal.addEventListener(
            'abort',
            () => {
              cancel()
              reject(new Error('the shifter setup was aborted'))
            },
            { once: true },
          )
        })
      }
      object = counted(store)
    },
  })
}

export const plugin: PluginModule<'takeover' | 'claude'> = { sections: ['takeover', 'claude'], factory: createShifter }
