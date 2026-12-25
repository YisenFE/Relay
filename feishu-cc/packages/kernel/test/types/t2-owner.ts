// T2: only the owner can call a published hook; everyone else gets a tap-only face.
import { createKernel, defineHost, hook } from '@excitedjs/dreamux-kernel'

const pub = hook.waterfall<string>('owner/pub')
const other = hook.waterfall<number>('other/pub')
// Known edge: a *structurally identical* hook (same kind and types, different id) is interchangeable at
// the type level, because ids are not literal types; the runtime owner check rejects it (see K2 test).
const inbound = hook.notify<[text: string]>('inbound')
const host = defineHost({ inbound })

host.plugin({
  name: 'owner',
  version: '1.0.0',
  publishes: [pub],
  async inbound(text, ctx) {
    const s: string = await ctx.call(pub, text)
    // @ts-expect-error owner of `owner/pub` only, not of `other/pub`
    await ctx.call(other, s.length)
    // @ts-expect-error host hooks are called by the host, not by plugins
    await ctx.call(inbound, s)
  },
  setup() {
    return {
      taps: (tap) => [
        tap(pub, (s, ctx) => {
          void ctx.call(pub, s)
          return s
        }),
      ],
    } // strict ctx inside setup fragments
  },
})

host.plugin({
  name: 'tapper',
  version: '1.0.0',
  taps: (tap) => [tap(pub, (s) => s.toUpperCase())],
  async inbound(text, ctx) {
    // @ts-expect-error tapper does not publish owner/pub
    await ctx.call(pub, text)
  },
})

host.plugin({
  name: 'wrong',
  version: '1.0.0',
  taps: (tap) => [
    // @ts-expect-error a tap must return the waterfall's value type
    tap(pub, () => 1),
  ],
})
// @ts-expect-error a handle has no call capability of its own
pub.call('x')

const kernel = createKernel(host)
// @ts-expect-error the host may only call host hooks
void kernel.root.call(pub, 'x')
