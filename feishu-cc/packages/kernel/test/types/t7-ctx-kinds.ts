// T7 (feishu-cc ticket 20): setup() and scope handlers get a SetupCtx; every hook handler (a host-hook key, a `taps`
// handler, a hook key of a fragment) gets a Ctx, which has no `resource`. Taking it there is a type error, and so is
// handing a hook handler's ctx to code that needs a SetupCtx. The other way round compiles: a hook handler's ctx has
// no member of its own, so a SetupCtx is a Ctx. The misuse is written as a destructuring, not a call: tsc flags it the
// same, and a call of the error type it leaves is a lint finding (no-unsafe-call).
import {
  defineHost,
  hook,
  scope,
  service,
  type Ctx,
  type PluginSetupCtx,
  type SetupCtx,
} from '@excitedjs/dreamux-kernel'

const room = scope<{ id: string }>('room')
const host = defineHost({ inbound: hook.notify<[text: string]>('inbound'), room })
const pub = hook.notify<[n: number]>('team/pub') // published by another plugin
const kv = service<{ get(k: string): string }>('kv', { get: true })

// Code that only a fragment being built may run, and code any handler may run.
const openCache = (ctx: SetupCtx) =>
  ctx.resource('cache', (previous: Map<string, string> | undefined) => previous ?? new Map<string, string>())
const read = (ctx: Ctx<never, typeof kv>) => ctx.use(kv).get('x')
// A plugin's setup ctx named from its declarations, as PluginCtx names its handlers' ctx.
const openStats = (ctx: PluginSetupCtx<[], [typeof kv], []>) =>
  ctx.resource('stats', () => ({ seen: ctx.use(kv).get('seen') }))

host.plugin({
  name: 'p',
  version: '1.0.0',
  deps: [kv],
  optional: [pub],
  setup(ctx) {
    const cache = openCache(ctx)
    openStats(ctx)
    read(ctx) // a SetupCtx is a Ctx
    return {
      inbound: (text, inner) => {
        cache.set(text, read(inner))
        // @ts-expect-error a hook key of a setup() fragment: its ctx has no resource
        const { resource: _late } = inner
      },
    }
  },
  room: (data, ctx) => {
    const cache = openCache(ctx) // a scope handler gets a SetupCtx too
    cache.set(data.id, '')
  },
  inbound: (_text, ctx) => {
    // @ts-expect-error a host-hook handler's ctx has no resource
    const { resource: _late } = ctx
    // @ts-expect-error a hook handler's ctx is not a SetupCtx
    openCache(ctx)
  },
  taps: (tap) => [
    tap(pub, (_n, ctx) => {
      // @ts-expect-error a `taps` handler's ctx has no resource
      const { resource: _late } = ctx
    }),
  ],
})
