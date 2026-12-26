// The `next-in-line` plugin's constructor (spec §12), 叫号机: which sessions wait for the person, on one card in a topic of
// its own, each with the way into its topic. This file wires; the work is in queue.ts (who waits), board.ts (the topic and its
// card), bell.ts (when the phone rings), asker.ts (what a session wants, in a line) and stops.ts (the rules).

import { type CardAnswer, type FactoryInput, host } from '../../host/contract.ts'
import { provide } from '@excitedjs/dreamux-kernel'
import manifest from '../../../package.json' with { type: 'json' }
import type { AskPresence } from './bell.ts'
import { feishuReplied } from '../feishu/contract.ts'
import { pastReminder } from './cards.ts'
import { nextInLine } from './contract.ts'
import { DEPS, OPTIONAL, Queue } from './queue.ts'

/** The buttons of the plugin before this one, on cards still in the chat. */
const PAST = ['idle-reminder.snooze', 'idle-reminder.mute', 'idle-reminder.choose', 'idle-reminder.threshold']

function isPast(): CardAnswer {
  return { card: pastReminder() }
}

/** The `next-in-line` plugin, versioned as the bridge is. */
export function createNextInLine(input: FactoryInput<'security' | 'reminder'>, presence: AskPresence) {
  return host.plugin({
    name: 'next-in-line',
    version: manifest.version,
    deps: DEPS,
    optional: OPTIONAL,
    provides: [nextInLine],
    setup(ctx) {
      const { store, clock, log, config, current, report } = input
      const queue = new Queue({ ctx, store, clock, log, config, report, presence })
      void current.then(() => {
        queue.start()
      })
      return {
        provides: [provide(nextInLine, { back: (sessionId: string) => queue.back(sessionId) })],
        'session.state': (sessionId, state) => {
          queue.observe(sessionId, state)
        },
        'turn.completed': (sessionId, { ended }) => {
          queue.turnEnded(sessionId, ended.interrupted)
        },
        'session.liveness': (sessionId, liveness) => {
          if (liveness !== 'attached') queue.ended(sessionId)
        },
        'session.renamed': () => {
          queue.soon()
        },
        // Sessions let into Feishu just now wait from now on; this generation may have started before they were.
        'config.changed': ({ security }) => {
          if (security !== undefined) queue.look()
        },
        'takeover.changed': () => {
          queue.soon()
        },
        'binding.changed': () => {
          queue.soon()
        },
        'command.chat': { '/next': () => queue.lead() },
        'card.action': Object.fromEntries(PAST.map((action) => [action, isPast])),
        taps: (tap) => [
          tap(feishuReplied, ({ threadId, at }) => {
            queue.replied(threadId, at)
          }),
        ],
        dispose: () => {
          queue.stop()
        },
      }
    },
  })
}
