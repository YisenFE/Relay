// What each hook kind does with the taps of one call (§5): the loop that runs them and the value the call returns.
import type { TapRec } from './records.ts'

/** One tap of a call in progress, as dispatch() runs it. */
export type Run = (t: TapRec, a: unknown[]) => Promise<unknown>

/** 'waterfall': each handler gets the value the last one returned; null and undefined keep it. */
export async function runWaterfall(taps: TapRec[], args: unknown[], run: Run): Promise<unknown> {
  let value = args[0]
  for (const t of taps) {
    const r = await run(t, [value, ...args.slice(1)])
    if (r !== undefined && r !== null) value = r
  }
  return value
}

/** 'first': the first result that is neither null nor undefined; the handlers after it do not run. */
export async function runFirst(taps: TapRec[], args: unknown[], run: Run): Promise<unknown> {
  for (const t of taps) {
    const r = await run(t, args)
    if (r !== undefined && r !== null) return r
  }
  return undefined
}

/** 'notify': one handler after the other. */
export async function runNotify(taps: TapRec[], args: unknown[], run: Run): Promise<undefined> {
  for (const t of taps) await run(t, args)
  return undefined
}

/** 'parallel': every handler at once. */
export async function runParallel(taps: TapRec[], args: unknown[], run: Run): Promise<undefined> {
  await Promise.all(taps.map((t) => run(t, args)))
  return undefined
}

/** 'collect': every handler at once, and the results that are not undefined. */
export async function runCollect(taps: TapRec[], args: unknown[], run: Run): Promise<unknown[]> {
  return (await Promise.all(taps.map((t) => run(t, args)))).filter((r) => r !== undefined)
}
