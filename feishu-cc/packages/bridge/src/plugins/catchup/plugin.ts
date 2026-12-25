// The `catchup` plugin's constructor (spec §13.2): a round of pulling (rounds.ts) each time Feishu connects and each time
// the computer woke or its clock jumped, since a connection that lived through a sleep, or was built anew beside the old
// one, tells no change; and the one notice for what was sent offline (notices.ts), whether it was pulled or Feishu sent
// it again by itself. What the terminals put out meanwhile is the `render` plugin's to make up (spec §10.5).

import { bindings, type FactoryInput, host, inbound, sessions, takeover } from '../../host/contract.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { feishu, feishuConnection } from '../feishu/contract.ts'
import { sentOffline } from '../inbound/contract.ts'
import { type PowerEvent, powerEvent } from '../power/contract.ts'
import { catchupCompleted } from './contract.ts'
import { OfflineNotices } from './notices.ts'
import { type Link, Rounds } from './rounds.ts'

/** The `catchup` plugin, versioned as the bridge is. */
export function createCatchup({ config, clock, current, log, store }: FactoryInput<'security'>) {
  return host.plugin({
    name: 'catchup',
    version: manifest.version,
    publishes: [catchupCompleted],
    deps: [feishu, sessions, bindings, takeover, inbound],
    optional: [feishuConnection, powerEvent],
    setup(ctx) {
      const link = ctx.resource<Link>('link', (previous) => previous ?? { up: false, cutoff: 0 })
      const parts = {
        clock,
        log,
        store,
        user: config.security.allowlist[0],
        feishu: ctx.use(feishu),
        sessions: ctx.use(sessions),
        bindings: ctx.use(bindings),
        takeover: ctx.use(takeover),
        inbound: ctx.use(inbound),
        signal: ctx.signal,
      }
      const rounds = new Rounds(parts, link, () => ctx.call(catchupCompleted))
      const notices = new OfflineNotices(parts, () => rounds.running)
      void current.then(() => {
        if (ctx.signal.aborted) return
        rounds.begin()
        parts.inbound.replayNotices()
      })
      return {
        'inbound.state': ({ key }) => {
          const row = parts.inbound.get(key)
          if (row !== undefined && sentOffline(row)) notices.add(key)
        },
        taps: (tap) => [
          tap(feishuConnection, (change) => {
            link.up = change.state === 'connected'
            if (link.up) rounds.start(change.at)
          }),
          tap(powerEvent, (event) => {
            if (link.up && woke(event)) rounds.start(clock.now())
          }),
        ],
        dispose: () => {
          rounds.stop()
          notices.stop()
        },
      }
    },
  })
}

/** Whether the computer may have been away until now. */
function woke(event: PowerEvent): boolean {
  return event.kind === 'clockJumped' || (event.kind === 'didWake' && event.wake === 'full')
}
