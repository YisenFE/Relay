// Adversarial type probes (ported from judgements/correctness-tests/d1-declarative/types/probe.ts).
// Every expect-error directive below must fire; tsc reports an unused directive for a hole.
// Port note: P6a/P6b fired in D1 only because the ctx of top-level tap() handlers was `never` (unusable,
// see P10 below). In the final kernel that ctx is the plugin's strict ctx (the `taps` callback, issue 18;
// t6-strict-taps.ts probes it there); here the same two checks are probed in host-key handlers inside
// setup fragments and scope handlers, and the runtime side is a test (test/types.test.ts: P6-runtime).
import { createKernel, defineHost, hook, provide, scope, service } from '@excitedjs/dreamux-kernel'

const room = scope<{ id: string }>('room')
const host = defineHost({
  run: hook.waterfall<string>('run'),
  cmd: hook.first<[string], string>('cmd', { keyed: true }),
  room,
})
const beforeEmit = hook.waterfall<{ html: string }>('html/beforeEmit')
const twin = hook.waterfall<{ html: string }>('other/twin') // same types, different id
const kv = service<{ get(): string }>('kv', { get: true })
const other = service<{ put(v: string): void }>('other', { put: true })
const k = createKernel(host)

// P1 non-owner calls a published hook
host.plugin({
  name: 'p1',
  version: '1',
  run: (s, ctx) => {
    // @ts-expect-error P1
    void ctx.call(beforeEmit, { html: '' })
    return s
  },
})
// P2 use of an undeclared service
host.plugin({
  name: 'p2',
  version: '1',
  deps: [kv],
  run: (s, ctx) => {
    // @ts-expect-error P2
    ctx.use(other)
    return s
  },
})
// P3 waterfall handler returning the wrong type
host.plugin({
  name: 'p3',
  version: '1',
  // @ts-expect-error P3
  run: () => 42,
})
// P4a keyed hook tapped without a key record
host.plugin({
  name: 'p4',
  version: '1',
  // @ts-expect-error P4a
  cmd: () => 'x',
})
// P4b keyed hook called without a key
// @ts-expect-error P4b
void k.root.call(host.cmd, ['x'])
// P5 (documented hole, kept as a positive probe): a structural twin of an owned hook type-checks;
// the runtime owner check rejects it (mechanisms test K2).
host.plugin({
  name: 'p5',
  version: '1',
  publishes: [beforeEmit],
  run: async (s, ctx) => {
    await ctx.call(twin, { html: '' })
    return s
  },
})
// P6a undeclared service, strict position: a host-key handler in the fragment returned by an arrow setup
host.plugin({
  name: 'p6a',
  version: '1',
  deps: [kv],
  setup: () => ({
    run: (s, ctx) => {
      // @ts-expect-error P6a
      ctx.use(other)
      return s
    },
  }),
})
// P6b unowned call, strict position: a host-key handler in a scope handler's fragment
host.plugin({
  name: 'p6b',
  version: '1',
  room: () => ({
    run: async (s, ctx) => {
      // @ts-expect-error P6b
      await ctx.call(beforeEmit, { html: s })
      return s
    },
  }),
})
// P7 tap on a key that is not a host hook (typo)
host.plugin({
  name: 'p7',
  version: '1',
  // @ts-expect-error P7
  rnu: (s: string) => s,
})
// P8 provide() with an implementation that does not match the token
// @ts-expect-error P8
provide(kv, { get: () => 42 })
// P9 typed service consumption (no casts), negative check
host.plugin({
  name: 'p9',
  version: '1',
  deps: [kv],
  run: (s, ctx) => {
    const ok: string = ctx.use(kv).get()
    // @ts-expect-error P9
    const bad: number = ctx.use(kv).get()
    return s + ok + bad
  },
})
// P10 (the author judge's trap, now gone): the ctx of a top-level tap() handler is usable, not `never`,
// for the plugin's own hook and declared service, in top-level taps and in arrow and method setups alike.
host.plugin({
  name: 'p10',
  version: '1',
  publishes: [twin],
  deps: [kv],
  taps: (tap) => [
    tap(beforeEmit, async (p, ctx) => {
      await ctx.call(twin, p)
      return { html: p.html + ctx.use(kv).get() }
    }),
  ],
  setup: () => ({
    taps: (tap) => [
      tap(beforeEmit, async (p, ctx) => {
        await ctx.call(twin, p)
        return p
      }),
    ],
  }),
})
// P11 tap() still types the handler's parameters and return from the hook kind
host.plugin({
  name: 'p11',
  version: '1',
  taps: (tap) => [
    // @ts-expect-error P11
    tap(beforeEmit, (p) => p.html.length),
  ],
})
