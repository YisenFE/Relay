// The `idle-reminder` plugin's constructor (spec §12): it reminds the person in Feishu of a session that has waited for
// them long enough. This file wires; the waits and their reminders are reminders.ts.

import { type CardAction, type FactoryInput, host } from '../../host/contract.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { ACTIONS } from './cards.ts'
import { DEPS, Reminders } from './reminders.ts'

/** The `idle-reminder` plugin, versioned as the bridge is; `home` is what `~` stands for in the configuration. */
export function createIdleReminder(input: FactoryInput<'security' | 'reminder'>, home: string) {
  return host.plugin({
    name: 'idle-reminder',
    version: manifest.version,
    deps: DEPS,
    setup(ctx) {
      const { store, clock, log, config, current } = input
      const reminders = new Reminders({ ctx, store, clock, log, config, home })
      void current.then(() => {
        reminders.start()
      })
      return {
        'session.state': (sessionId, state) => {
          reminders.observe(sessionId, state)
        },
        'turn.completed': (sessionId, { ended }) => {
          reminders.turnEnded(sessionId, ended.interrupted)
        },
        'session.liveness': (sessionId, liveness) => {
          if (liveness !== 'attached') reminders.ended(sessionId)
        },
        // Sessions let into Feishu just now wait from now on; this generation may have started before they were.
        'config.changed': ({ security }) => {
          if (security !== undefined) reminders.look()
        },
        'takeover.changed': (sessionId, { enabled }) => {
          if (enabled) reminders.taken(sessionId)
        },
        'card.action': {
          [ACTIONS.snooze]: (action: CardAction) => reminders.snooze(action),
          [ACTIONS.mute]: (action: CardAction) => reminders.mute(action),
          [ACTIONS.choose]: (action: CardAction) => reminders.choose(action),
          [ACTIONS.threshold]: (action: CardAction) => reminders.threshold(action),
        },
        dispose: () => {
          reminders.stop()
        },
      }
    },
  })
}
