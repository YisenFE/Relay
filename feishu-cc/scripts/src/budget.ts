// How much of the machine the gate takes. Its person keeps working on the machine while the gate runs, so by default
// the gate runs at a low priority and at most half the cores' worth of test files at once, in every step: the test
// step, the mutants in mutator's workers, the second look's copies and the catalog's. Before this, the catalog's copies
// each ran node --test at node's default concurrency (a file per core but one), about 70 test processes on 18 cores,
// and held the machine's load at 57 to 95. FEISHU_CC_GATE_PROCESSES sets the number instead, such as the number of
// cores on a machine nobody is using.

import type { GateConfig } from './gate-config.ts'

export const BUDGET_VARIABLE = 'FEISHU_CC_GATE_PROCESSES'
/** The nice value the gate runs at; its child processes inherit it. */
export const GATE_NICE = 15

const CONCURRENCY = '--test-concurrency='

/**
 * How many test files may run at once: the variable's value, or half the cores; the problem with a bad value. The value
 * is at most the cores: more never helps, and past 2^32 - 1 node's test runner stops with ERR_OUT_OF_RANGE.
 */
export function processBudget(value: string | undefined, cores: number): number | string {
  if (value === undefined) return Math.max(1, Math.floor(cores / 2))
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > cores)
    return `${BUDGET_VARIABLE}=${value}: must be a whole number of test processes from 1 to ${String(cores)}, the cores of this machine`
  return Number(value)
}

/**
 * The config with its runs cut to the budget. The test step takes at most `budget` files at once. mutator keeps its
 * workers, up to the budget, and each mutant's run takes the budget's share of them: a run ends on its slowest files
 * with the others' slots idle, so more workers with fewer files each keep the budget busier. The second look runs as
 * many copies as workers, each with the same share.
 */
export function withinBudget(config: GateConfig, budget: number): GateConfig {
  const { workers, run, confirm } = config.mutator
  const kept = Math.min(workers, budget)
  const share = Math.floor(budget / kept)
  return {
    ...config,
    test: { ...config.test, flags: limited(config.test.flags, budget) },
    mutator: {
      workers: kept,
      run: { ...run, flags: limited(run.flags, share) },
      confirm: confirm === undefined ? undefined : { ...confirm, flags: limited(confirm.flags, share) },
    },
  }
}

/** The files each of the catalog's `copies` runs at once. */
export function catalogShare(budget: number, copies: number): number {
  return Math.max(1, Math.floor(budget / copies))
}

/**
 * A catalog mutant's command, holding its node --test to `concurrency` files at once: its own --test-concurrency, in
 * either form, gives way to one flag before --test (capped). A command that is not node --test, or no concurrency
 * given, is left as it is.
 */
export function withConcurrency(argv: readonly string[], concurrency: number | undefined): readonly string[] {
  const [program, ...args] = argv
  if (concurrency === undefined || !args.includes('--test') || !/(^|\/)node$/.test(String(program))) return argv
  const { rest, own } = withoutConcurrency(args)
  const at = rest.indexOf('--test')
  return [String(program), ...rest.slice(0, at), `${CONCURRENCY}${String(capped(own, concurrency))}`, ...rest.slice(at)]
}

/**
 * Lowers the gate's priority to GATE_NICE, never raises it (that needs privileges). When it cannot, it says why and the
 * gate runs on as it is.
 */
export function lowerPriority(
  os: { getPriority(): number; setPriority(priority: number): void },
  say: (line: string) => void,
): void {
  const now = os.getPriority()
  if (now >= GATE_NICE) return
  try {
    os.setPriority(GATE_NICE)
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    say(`could not lower the gate's priority to ${String(GATE_NICE)} (${why}); it runs at ${String(now)}`)
  }
}

/** The flags with one --test-concurrency, at the end, of at most `most`. */
function limited(flags: readonly string[], most: number): string[] {
  const { rest, own } = withoutConcurrency(flags)
  return [...rest, `${CONCURRENCY}${String(capped(own, most))}`]
}

/**
 * The arguments without their --test-concurrency, written `=<n>` or apart (`--test-concurrency <n>`), and the value node
 * would take from them: the last one's.
 */
function withoutConcurrency(args: readonly string[]): { rest: string[]; own: string | undefined } {
  const rest: string[] = []
  let own: string | undefined
  for (let i = 0; i < args.length; i += 1) {
    const arg = String(args[i])
    if (arg === '--test-concurrency') {
      i += 1
      own = args[i]
    } else if (arg.startsWith(CONCURRENCY)) own = arg.slice(CONCURRENCY.length)
    else rest.push(arg)
  }
  return { rest, own }
}

/** A run's own concurrency held to `most`. node takes 0 as no limit, so one that is not a whole number from 1 is `most`. */
function capped(own: string | undefined, most: number): number {
  const value = Number(own)
  return Number.isInteger(value) && value >= 1 ? Math.min(value, most) : most
}
