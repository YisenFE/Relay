// A fixture that holds an upgrade open, and fails it when told: while claude.config_dirs holds STALL its setup ends only
// when the fake clock has moved STALL_MS on (or the kernel aborts it), logging `stalling.waiting` as it starts to wait;
// then, while claude.config_dirs holds REFUSE, it throws, which rolls back the upgrade it is in. It reads `claude`, so
// that a change of it gives the plugin a new object: in the same upgrade as another plugin's whose section changes too.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'

export const STALL = 'stall'

export const STALL_MS = 30_000

export const REFUSE = 'refuse'

export const STALLING_FAILS = 'stalling fails its setup'

function createStalling({ config, log, clock }: FactoryInput<'claude'>) {
  const dirs = config.claude.config_dirs
  return host.plugin({
    name: 'stalling',
    version: '1.0.0',
    async setup(ctx) {
      if (dirs.includes(STALL)) {
        log.write('info', 'stalling.waiting')
        await new Promise<void>((resolve, reject) => {
          const cancel = clock.setTimeout(resolve, STALL_MS)
          ctx.signal.addEventListener(
            'abort',
            () => {
              cancel()
              reject(new Error('the stalling setup was aborted'))
            },
            { once: true },
          )
        })
      }
      if (dirs.includes(REFUSE)) throw new Error(STALLING_FAILS)
    },
  })
}

export const plugin: PluginModule<'claude'> = { sections: ['claude'], factory: createStalling }
