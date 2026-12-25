import { chat } from '../host.ts'

/**
 * Room-scoped state and taps: counts messages per room (disposed with the room), greets on `/hello`,
 * and adds a per-message reply tap for messages that end in '!'. Reconfigure = use(greeter(newConfig)).
 */
export const greeter = (config: { greeting: string; version?: string }, log: string[] = []) =>
  chat.plugin({
    name: 'greeter',
    version: config.version ?? '1.0.0',
    setup() {
      if (!config.greeting) throw new Error('greeting must not be empty')
    },
    room(r, ctx) {
      // The counter survives upgrades and reconfigures: the next version adopts the same object.
      const seen = ctx.resource('seen', (previous: { count: number } | undefined) => previous ?? { count: 0 })
      return {
        inbound(msg) {
          seen.count++
          log.push(`${r.id}:${msg.text}`)
        },
        command: { hello: (_args, msg) => `${config.greeting}, ${msg.user} (#${seen.count} in ${r.id})` },
        dispose(reason) {
          log.push(`dispose ${r.id} ${reason} after ${seen.count}`)
        },
      }
    },
    message(m) {
      if (m.text.endsWith('!')) return { reply: (text) => `${text} (excited)` }
      return undefined
    },
  })
