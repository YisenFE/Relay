// T1: handler parameter and return types are inferred from the hook kind.
import { createKernel, defineHost, hook } from '@excitedjs/dreamux-kernel'

const w = hook.waterfall<number, [label: string]>('w')
const f = hook.first<[id: string], { ok: boolean }>('f')
const c = hook.collect<[], string>('c')
const n = hook.notify<[x: number]>('n')
const p = hook.parallel<[x: number]>('p')
const k = hook.first<[args: string[]], string>('k', { keyed: true })
const host = defineHost({ w, f, c, n, p, k })

host.plugin({
  name: 'ok',
  version: '1.0.0',
  w: (value, label) => {
    const v: number = value
    const l: string = label
    return v + l.length
  },
  f: async (id) => (id ? { ok: true } : null),
  c: () => 'contribution',
  n: (x) => {
    const y: number = x
    void y
  },
  p: {
    order: 'pre',
    handler: async (x) => {
      void x
    },
  },
  k: { help: (args) => args.join(' '), ping: { order: 'post', handler: () => 'pong' } },
})

host.plugin({
  name: 'wrong',
  version: '1.0.0',
  // @ts-expect-error a waterfall over number must return a number (or nothing)
  w: () => 'nope',
  // @ts-expect-error a first hook returns its result type (or null/undefined)
  f: () => 42,
  // @ts-expect-error collect contributes strings here
  c: () => 1,
  // @ts-expect-error a keyed hook is tapped with a { key: handler } record
  k: (args: string[]) => args[0],
})

host.plugin({
  name: 'unknown-key',
  version: '1.0.0',
  // @ts-expect-error not a host hook (typo): object literals are checked like Rollup's Plugin type
  tranform: () => {},
})

const kernel = createKernel(host)
export async function calls() {
  const a: number = await kernel.root.call(w, 1, 'label')
  const b: { ok: boolean } | undefined = await kernel.root.call(f, 'id')
  const cs: string[] = await kernel.root.call(c)
  const nothing: void = await kernel.root.call(n, 1)
  const answer: string | undefined = await kernel.root.call(k, 'help', ['x'])
  const timed: number = await kernel.root.call(w.with({ timeout: 100 }), 1, 'label')
  // @ts-expect-error argument types come from the hook
  await kernel.root.call(w, 'one', 'label')
  // @ts-expect-error a keyed call takes the key first
  await kernel.root.call(k, ['x'])
  return [a, b, cs, nothing, answer, timed]
}
