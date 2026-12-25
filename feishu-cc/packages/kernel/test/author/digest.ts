import { chat } from '../hosts/chat/host.ts'
import { sections } from './digest-api.ts'

/** `/digest` answers with every contributed section. Publishes `digest/sections`. */
export const digest = chat.plugin({
  name: 'digest',
  version: '1.0.0',
  publishes: [sections],
  command: {
    async digest(_args, msg, ctx) {
      const parts = await ctx.call(sections, msg.user) // ctx is bound to the message scope: room taps are seen
      return parts.length ? parts.join(' | ') : '(nothing today)'
    },
  },
})
