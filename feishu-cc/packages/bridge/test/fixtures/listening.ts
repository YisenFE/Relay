// The listener fixtures (dispatch-plugins/listener and latecomer): a plugin that taps the host's observation hooks of
// the root, and the session hooks at the root too, where it hears every session's; each event goes into its store's
// `heard` list as the JSON of the hook's id and arguments.

import { type FactoryInput, host } from '../../src/host/contract.ts'
import { append, probe } from './heard.ts'

/** A listener plugin named `name`. */
export function listening(name: string, { store }: FactoryInput<'log'>) {
  const note = (hook: string, ...args: unknown[]): void => {
    append(store, 'heard', JSON.stringify([hook, ...args]))
    probe.heard?.(hook)
  }
  return host.plugin({
    name,
    version: '1.0.0',
    'host.notice': (notice) => {
      note('host.notice', notice)
    },
    'config.changed': (changed) => {
      note('config.changed', changed)
    },
    'session.registered': (session) => {
      note('session.registered', session)
    },
    'session.forgotten': (session) => {
      note('session.forgotten', session)
    },
    'inbound.state': (change) => {
      note('inbound.state', change)
    },
    'session.liveness': (session, liveness) => {
      note('session.liveness', session, liveness)
    },
  })
}
