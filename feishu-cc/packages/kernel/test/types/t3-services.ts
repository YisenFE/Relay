// T3: services are consumed typed, without casts, and only when declared.
import { defineHost, hook, provide, service } from '@excitedjs/dreamux-kernel'

interface KV {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
}
const kv = service<KV>('kv', { get: true, set: true })
const audit = service<{ write(line: string): void }>('audit', { write: true })
const host = defineHost({ tick: hook.notify('tick') })

// @ts-expect-error the method list must name every method of the contract (the facade is built from it)
service<KV>('kv-incomplete', { get: true })

host.plugin({
  name: 'provider',
  version: '1.0.0',
  provides: [kv],
  setup(ctx) {
    const m = ctx.resource('data', (previous: Map<string, string> | undefined) => previous ?? new Map<string, string>())
    const size: number = m.size
    void size
    return {
      provides: [
        provide(kv, {
          get: async (k) => m.get(k),
          set: async (k, v) => {
            m.set(k, v)
          },
        }),
      ],
    }
  },
})

host.plugin({
  name: 'consumer',
  version: '1.0.0',
  deps: [kv, 'provider'],
  optional: [audit],
  async setup(ctx) {
    const store = ctx.use(kv) // a facade: safe to keep, every call reaches the live provider
    const pending: Promise<number> = ctx.resource('async-thing', async (previous: number | undefined) => previous ?? 1)
    return {
      tick: async () => {
        await store.set('seen', String(await pending))
      },
    }
  },
  async tick(ctx) {
    const v: string | undefined = await ctx.use(kv).get('a')
    ctx.use(audit)?.write(`read ${v}`)
    // @ts-expect-error an optional service may be absent
    ctx.use(audit).write('x')
  },
})

host.plugin({
  name: 'undeclared',
  version: '1.0.0',
  tick(ctx) {
    // @ts-expect-error kv is not in deps/optional
    void ctx.use(kv)
  },
})

// @ts-expect-error provide() checks the implementation against the token's type
provide(kv, { get: async (k: string) => k.length })
