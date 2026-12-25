// A fixture that hears every observation hook the core feeds, at the root, where it hears every session's, and
// `inbound.state` in each session's scope too: each event goes into its store's `heard` list as the JSON of the hook's
// id and arguments, prefixed `session:` when heard in a session's scope.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { append } from '../../heard.ts'

function createObserver({ store }: FactoryInput<never>) {
  const note = (hook: string, ...args: unknown[]): void => {
    append(store, 'heard', JSON.stringify([hook, ...args]))
  }
  return host.plugin({
    name: 'observer',
    version: '1.0.0',
    'session.registered': (session) => {
      note('session.registered', session)
    },
    'session.forgotten': (session) => {
      note('session.forgotten', session)
    },
    'session.moved': (moved) => {
      note('session.moved', moved)
    },
    'session.liveness': (session, liveness) => {
      note('session.liveness', session, liveness)
    },
    'session.state': (session, state) => {
      note('session.state', session, state)
    },
    'session.update': (session, update) => {
      note('session.update', session, update)
    },
    'turn.completed': (session, turn) => {
      note('turn.completed', session, turn)
    },
    'takeover.changed': (session, takeover) => {
      note('takeover.changed', session, takeover.enabled, takeover.source)
    },
    'binding.changed': (session, binding) => {
      note('binding.changed', session, binding)
    },
    'inbound.state': (change) => {
      note('inbound.state', change)
    },
    'inbound.stuck': (session, stuck) => {
      note('inbound.stuck', session, stuck)
    },
    session: () => ({
      'inbound.state': (change) => {
        note('session:inbound.state', change)
      },
    }),
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createObserver }
