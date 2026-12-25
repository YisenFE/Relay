// A fixture with a session scope handler, which counts each build in its store (`builds:<session>`), and cannot build
// while claude.config_dirs holds BREAK: an upgrade to such a configuration fails in every session scope open then.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'

export const BREAK = 'break'

function createScoped({ config, store }: FactoryInput<'claude'>) {
  const broken = config.claude.config_dirs.includes(BREAK)
  return host.plugin({
    name: 'scoped',
    version: '1.0.0',
    session: ({ id }) => {
      if (broken) throw new Error(`scoped cannot build in ${id}`)
      const before = store.get(`builds:${id}`)
      store.set(`builds:${id}`, typeof before === 'number' ? before + 1 : 1)
      return {}
    },
  })
}

export const plugin: PluginModule<'claude'> = { sections: ['claude'], factory: createScoped }
