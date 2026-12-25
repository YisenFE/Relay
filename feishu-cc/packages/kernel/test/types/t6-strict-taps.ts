// T6 (issue 18): taps on published hooks are written `taps: (tap) => [tap(h, fn)]`. The `tap` the kernel passes
// in is typed with the plugin's own strict ctx, so a tap handler's ctx.call / ctx.use are checked like a
// host-key handler's: on the plugin object, in a setup() fragment and in a scope handler's fragment.
import { defineHost, hook, scope, service } from '@excitedjs/dreamux-kernel'

const room = scope<{ id: string }>('room')
const host = defineHost({ inbound: hook.notify<[text: string]>('inbound'), room })
const beforeCreate = hook.waterfall<{ skills: string[] }>('team/beforeCreate') // published by another plugin
const route = hook.first<[path: string], string>('team/route', { keyed: true }) // same, keyed
const mine = hook.notify<[n: number]>('relay/own')
const kv = service<{ get(k: string): string }>('kv', { get: true })
const cache = service<{ peek(): string }>('cache', { peek: true })
const feishu = service<{ bind(chat: string): Promise<void> }>('feishu', { bind: true })

host.plugin({
  name: 'relay',
  version: '1.0.0',
  publishes: [mine],
  deps: [kv],
  optional: [cache],
  taps: (tap) => [
    tap(beforeCreate, async (draft, ctx) => {
      await ctx.call(mine, 1) // published by this plugin
      const v: string = ctx.use(kv).get('x') // declared in deps, typed
      const c: string | undefined = ctx.use(cache)?.peek() // declared in optional: T | undefined
      // @ts-expect-error a service that is not in deps or optional
      await ctx.use(feishu).bind('oc_123')
      // @ts-expect-error a hook that is not in publishes
      await ctx.call(beforeCreate, draft)
      return { skills: [...draft.skills, v, c ?? ''] }
    }),
    tap(route, { team: (path, ctx) => ctx.use(kv).get(path) }),
  ],
  setup: () => ({
    taps: (tap) => [
      tap(beforeCreate, async (draft, ctx) => {
        await ctx.call(mine, 2)
        // @ts-expect-error setup() fragment: undeclared service
        ctx.use(feishu)
        // @ts-expect-error setup() fragment: unowned hook
        await ctx.call(beforeCreate, draft)
        return draft
      }),
    ],
  }),
  room(r) {
    return {
      taps: (tap) => [
        tap(route, {
          [r.id]: async (path, ctx) => {
            await ctx.call(mine, 3)
            // @ts-expect-error scope fragment: undeclared service
            ctx.use(feishu)
            // @ts-expect-error scope fragment: unowned hook
            await ctx.call(beforeCreate, { skills: [] })
            return path
          },
        }),
      ],
    }
  },
})

// @ts-expect-error the array form is gone: `taps` is a callback
host.plugin({ name: 'old', version: '1.0.0', taps: [] })
