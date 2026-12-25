import { chat } from '../host.ts'
import { render } from './card-api.ts'

/** `/card <title>` renders a card through its own published hook. `style` distinguishes versions. */
export const card = (o: { version?: string; upper?: boolean } = {}) =>
  chat.plugin({
    name: 'card',
    version: o.version ?? '1.0.0',
    publishes: [render],
    command: {
      async card(args, msg, ctx) {
        const title = args.join(' ') || 'untitled'
        const c = await ctx.call(
          render,
          { title: o.upper ? title.toUpperCase() : title, body: `for ${msg.user}`, buttons: [] },
          msg,
        )
        return JSON.stringify(c)
      },
    },
  })
