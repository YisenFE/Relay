// Adversarial fixture (ported from the correctness judge's D1 suite): a small domain-free host with every hook kind
// and two nested scope kinds.
import { createKernel, defineHost, hook, scope, type KernelError } from '@excitedjs/dreamux-kernel'

export * from '@excitedjs/dreamux-kernel'

export const room = scope<{ id: string }>('room')
export const msg = scope<{ id: string }>('msg', { parent: room })

export const host = defineHost({
  run: hook.waterfall<string>('run'),
  fan: hook.collect<[string], string>('fan'),
  par: hook.parallel<[string]>('par'),
  note: hook.notify<[string]>('note'),
  cmd: hook.first<[string], string>('cmd', { keyed: true }),
  room,
  msg,
})

export function mk(o: { drain?: number; dispose?: number; setup?: number } = {}) {
  const errors: KernelError[] = []
  const k = createKernel(host, {
    onError: (e) => void errors.push(e),
    drainTimeoutMs: o.drain ?? 300,
    disposeTimeoutMs: o.dispose ?? 200,
    setupTimeoutMs: o.setup ?? 1000,
  })
  return { k, errors }
}

export const deferred = <T = void>() => {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
export const tick = () => new Promise<void>((r) => setImmediate(r))
/** Resolves to 'TIMEOUT' if `p` does not settle within `ms` (so a hang becomes an assertion, not a stuck test). */
export const within = <T>(p: Promise<T>, ms: number): Promise<T | 'TIMEOUT'> =>
  Promise.race([
    p,
    new Promise<'TIMEOUT'>((r) =>
      setTimeout(() => {
        r('TIMEOUT')
      }, ms).unref(),
    ),
  ])
export async function until(check: () => boolean, ms = 1000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not reached')
    await sleep(1)
  }
}
/** JSON-clean: only plain objects, arrays, strings, finite numbers, booleans, null (undefined-valued keys are tolerated). */
export function jsonClean(v: unknown, path = '$'): string[] {
  if (v === null || v === undefined || typeof v === 'string' || typeof v === 'boolean') return []
  if (typeof v === 'number') return Number.isFinite(v) ? [] : [`${path}: non-finite number`]
  if (Array.isArray(v)) return v.flatMap((x, i) => jsonClean(x, `${path}[${i}]`))
  if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype)
    return Object.entries(v).flatMap(([k, x]) => jsonClean(x, `${path}.${k}`))
  return [`${path}: ${typeof v === 'object' ? (v as object).constructor?.name : typeof v}`]
}
