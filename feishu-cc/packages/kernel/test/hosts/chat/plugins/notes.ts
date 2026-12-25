import { chat } from '../host.ts'
import { kv } from './kv-api.ts'

/** Consumes the kv service (declared dependency). Resolves it at call time, so a new provider is picked up. */
export const notes = (o: { onSetup?: () => void } = {}) =>
  chat.plugin({
    name: 'notes',
    version: '1.0.0',
    deps: [kv],
    setup() {
      o.onSetup?.()
    },
    command: {
      async note(args, msg, ctx) {
        await ctx.use(kv).set(`note:${msg.user}`, args.join(' '))
        return 'noted'
      },
      async recall(_args, msg, ctx) {
        return (await ctx.use(kv).get(`note:${msg.user}`)) ?? '(nothing)'
      },
    },
  })
