// The `power` plugin's constructor (spec §13.6): it keeps the computer awake while a session is taken over (keeper.ts),
// and tells power.event when the clock jumped, which after a sleep is within TICK_MS of waking. This version has no
// helper that hears the system's own notices, so it tells of no sleep coming, and a wake is a clock jump like any other,
// a dark wake's too.

import { type FactoryInput, host, type PluginLog, sessions, takeover } from '../../host/contract.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { powerEvent } from './contract.ts'
import { Keeper, type PowerPorts } from './keeper.ts'

/** How often the clock is looked at. */
export const TICK_MS = 10_000

/** How far from TICK_MS a tick is before the clock is said to have jumped: a busy machine is late by seconds. */
export const JUMP_MS = 20_000

/** How many ticks there are from one check of the power source to the next: a minute. */
export const CHECK_TICKS = 6

/** Makes `call`, of power.event; a failure is logged. */
async function announced(log: PluginLog, call: () => Promise<void>): Promise<void> {
  try {
    await call()
  } catch (error) {
    log.write('warn', 'power.announce-failed', { error })
  }
}

/** The `power` plugin on `ports`, versioned as the bridge is. */
export function createPower({ clock, config, current, log, report }: FactoryInput<'power'>, ports: PowerPorts) {
  return host.plugin({
    name: 'power',
    version: manifest.version,
    publishes: [powerEvent],
    deps: [sessions, takeover],
    setup(ctx) {
      const known = ctx.use(sessions)
      const takeovers = ctx.use(takeover)
      const taken = (): boolean => known.list().some(({ sessionId }) => takeovers.get(sessionId)?.enabled === true)
      const keeper = new Keeper({ config: config.power, log, report, ports, taken, signal: ctx.signal })
      let last = clock.now()
      let ticks = 0
      let cancel: (() => void) | undefined
      const tick = (): void => {
        cancel = clock.setTimeout(tick, TICK_MS)
        const passed = clock.now() - last
        last += passed
        ticks += 1
        const jumped = Math.abs(passed - TICK_MS) > JUMP_MS
        if (jumped) {
          log.write('info', 'power.clock-jumped', { detail: { ms: passed - TICK_MS } })
          void announced(log, () => ctx.call(powerEvent, { kind: 'clockJumped' }))
        }
        if (jumped || ticks % CHECK_TICKS === 0) void keeper.check()
      }
      void current.then(() => {
        if (ctx.signal.aborted) return
        last = clock.now()
        cancel = clock.setTimeout(tick, TICK_MS)
        void keeper.check()
      })
      return {
        'takeover.changed': () => {
          void keeper.check()
        },
        dispose: () => {
          cancel?.()
          keeper.release()
        },
      }
    },
  })
}
