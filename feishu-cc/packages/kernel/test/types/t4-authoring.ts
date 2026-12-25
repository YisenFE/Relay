// T4: authoring types added by the review. A plugin factory can name its return type (PluginOf), the way a
// Rollup plugin writes `(): Plugin`; the precisely typed object from host.plugin() is assignable to it.
import { defineHost, hook, provide, service, type PluginOf } from '@excitedjs/dreamux-kernel'

const host = defineHost({ run: hook.waterfall<string>('run') })
const beforeEmit = hook.waterfall<{ html: string }>('html/beforeEmit')
const kv = service<{ get(): string }>('kv', { get: true })

export function html(o: { title: string }): PluginOf<typeof host> {
  return host.plugin({
    name: 'html',
    version: '1.0.0',
    publishes: [beforeEmit],
    deps: [kv],
    run: async (s, ctx) => (await ctx.call(beforeEmit, { html: o.title + s + ctx.use(kv).get() })).html,
  })
}
export const store = (): PluginOf<typeof host> =>
  host.plugin({ name: 'store', version: '1.0.0', provides: [provide(kv, { get: () => 'x' })] })
// A plugin that taps a published hook through the strictly typed `taps` callback still names its type (issue 18).
export const inject = (): PluginOf<typeof host> =>
  host.plugin({
    name: 'inject',
    version: '1.0.0',
    deps: [kv],
    taps: (tap) => [tap(beforeEmit, (p, ctx) => ({ html: p.html + ctx.use(kv).get() }))],
    setup: () => ({ taps: (tap) => [tap(beforeEmit, (p, ctx) => ({ html: p.html + ctx.use(kv).get() }))] }),
  })

// @ts-expect-error a plugin needs a version
export const broken: PluginOf<typeof host> = { name: 'broken' }
// @ts-expect-error host-hook handlers are still checked against the host's hook types
export const wrong: PluginOf<typeof host> = { name: 'wrong', version: '1', run: (s: string) => s.length }
