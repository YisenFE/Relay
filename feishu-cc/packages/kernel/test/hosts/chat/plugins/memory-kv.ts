import { provide } from '@excitedjs/dreamux-kernel'
import { chat } from '../host.ts'
import { kv } from './kv-api.ts'

/**
 * In-memory kv. `label` is prefixed to reads so tests can tell versions apart; `gate` lets a test hold
 * a read in flight. The data Map is a resource: the next version adopts it on upgrade.
 */
export const memoryKv = (o: { version?: string; label?: string; gate?: Promise<void> } = {}) =>
  chat.plugin({
    name: 'memory-kv',
    version: o.version ?? '1.0.0',
    provides: [kv],
    setup(ctx) {
      const data = ctx.resource(
        'data',
        (previous: Map<string, string> | undefined) => previous ?? new Map<string, string>(),
      )
      return {
        provides: [
          provide(kv, {
            async get(key) {
              if (o.gate) await o.gate
              const v = data.get(key)
              return v === undefined ? undefined : `${o.label ?? ''}${v}`
            },
            async set(key, value) {
              data.set(key, value)
            },
          }),
        ],
      }
    },
  })
