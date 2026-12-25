// Runs mutants of a workspace in copies of it, several at once. Used twice: the catalog step runs a workspace's
// hand-written mutation catalog (catalog.ts), and the mutator step takes a second look at mutator's results in full
// copies (mutation.ts, planSecondLook): its survivors with tests a mutator worker cannot run, the baseline survivors
// mutator killed, and the unmutated tests as a canary for the load.
//
// A mutant is the full text of each file it changes and the command that must fail for it to count as killed. Every
// distinct command first runs on the unmutated copy: a red baseline would count every mutant as killed, so nothing
// runs then; its time may set the mutants' time limit (timeLimit). A run cut off at its time limit runs once more, and
// so do an unmutated run that failed and a failed run of a mutant that is expected to survive (`retryWhenKilled`): a
// loaded machine fails a test now and then, and twice is the code's doing.

import { array, flag, integer, object, oneOf, parseJson, strings, text, Where } from './parse.ts'

export interface Command {
  readonly argv: readonly string[]
  /** The time limit of a run; with `timesUnmutated`, of the unmutated run, and the least a mutant's run gets. */
  readonly timeoutMs: number
  /** When set, a mutant's run may take this many times as long as the unmutated run of the command took. */
  readonly timesUnmutated?: number
  /** Where the command has the gate's test reporter (main/gate-reporter.ts) write, relative to the workspace: then a
   *  failed run says which test files failed. Absent for a command that does not use it. */
  readonly events?: string
}

export interface Mutant {
  readonly id: string
  /** Paths relative to the workspace, with their mutated text. */
  readonly files: readonly { readonly path: string; readonly text: string }[]
  readonly command: Command
  readonly retryWhenKilled: boolean
}

export interface Plan {
  readonly copies: number
  readonly mutants: readonly Mutant[]
}

/** How one run of a command ended. `why` holds the lines of its output that say what failed. */
export type Run =
  | { readonly status: 'passed' }
  | { readonly status: 'failed'; readonly why: readonly string[]; readonly failing: readonly string[] }
  | { readonly status: 'timed out'; readonly why: readonly string[] }

export interface BaselineResult {
  readonly argv: readonly string[]
  readonly run: Run
}

/** A mutant's run, after the second attempt when there was one: passed means it survived; timed out, twice. */
export interface Outcome {
  readonly id: string
  readonly run: Run
}

export interface Result {
  readonly baselines: readonly BaselineResult[]
  /** Empty when a baseline failed. */
  readonly outcomes: readonly Outcome[]
}

/** What runPlan needs from the machine; the node implementation is workbench.ts. */
export interface Bench {
  /** Makes copy number `index` and returns its handle. */
  copy(index: number): Promise<string>
  /** Puts the copy back as it was made: written files restored, files the last run left removed. */
  reset(copy: string): Promise<void>
  write(copy: string, path: string, text: string): Promise<void>
  exec(copy: string, command: Command): Promise<Run>
  /** A clock in milliseconds, for the time an unmutated run takes. */
  now(): number
  log(line: string): void
}

/**
 * The time limit of a run of `command`, given how long its unmutated run took (`unmutatedMs`, undefined while that
 * run has not finished, as for the unmutated run itself): `timeoutMs`, or with `timesUnmutated` that many times the
 * unmutated run's time when that is longer.
 */
export function timeLimit(command: Command, unmutatedMs: number | undefined): number {
  if (command.timesUnmutated === undefined || unmutatedMs === undefined) return command.timeoutMs
  return Math.max(command.timeoutMs, Math.ceil(command.timesUnmutated * unmutatedMs))
}

export async function runPlan(plan: Plan, bench: Bench): Promise<Result> {
  if (plan.mutants.length === 0) return { baselines: [], outcomes: [] }
  // One copy always (it runs the baselines), more up to the plan's count, never more than there are mutants.
  const extra = Math.max(0, Math.min(plan.copies, plan.mutants.length) - 1)
  const first = await bench.copy(0)
  const others = await Promise.all(Array.from({ length: extra }, (_, index) => bench.copy(index + 1)))
  const { baselines, times } = await runBaselines(plan, bench, first)
  if (!baselines.every((baseline) => baseline.run.status === 'passed')) return { baselines, outcomes: [] }
  const queue = plan.mutants.map((mutant, slot) => {
    const timeoutMs = timeLimit(mutant.command, times.get(JSON.stringify(mutant.command)))
    return { mutant: { ...mutant, command: { ...mutant.command, timeoutMs } }, slot }
  })
  const outcomes: Outcome[] = []
  await Promise.all([first, ...others].map((copy) => drain(queue, copy, bench, outcomes)))
  return { baselines, outcomes }
}

/**
 * Each distinct command once on the unmutated copy, in the order the mutants first use it, and how long the run that
 * counted took, by the command's JSON: the second run when the first did not pass, which it says.
 */
async function runBaselines(
  plan: Plan,
  bench: Bench,
  copy: string,
): Promise<{ baselines: BaselineResult[]; times: Map<string, number | undefined> }> {
  const commands = new Map(plan.mutants.map((m) => [JSON.stringify(m.command), m.command]))
  const baselines: BaselineResult[] = []
  const times = new Map<string, number | undefined>()
  for (const [key, command] of commands) {
    let took: number | undefined
    const timed = async (): Promise<Run> => {
      const started = bench.now()
      const run = await once(bench, copy, [], command)
      took = bench.now() - started
      return run
    }
    const run = await attempt(timed, (first) => {
      if (first.status === 'passed') return false
      bench.log(`[baseline] ${first.status} once, runs again: ${first.why.join(' | ')} (${command.argv.join(' ')})`)
      return true
    })
    const limit = seconds(timeLimit(command, took))
    const shown = {
      passed: `green, each mutant may take ${limit}`,
      failed: 'RED twice',
      'timed out': 'timed out twice',
    }
    bench.log(`[baseline] ${shown[run.status]}: ${command.argv.join(' ')}`)
    baselines.push({ argv: command.argv, run })
    times.set(key, took)
  }
  return { baselines, times }
}

function seconds(ms: number): string {
  return `${String(Math.ceil(ms / 1000))} s`
}

/** Takes mutants off the queue until it is empty; each outcome goes to its mutant's slot, so they keep plan order. */
async function drain(
  queue: { readonly mutant: Mutant; readonly slot: number }[],
  copy: string,
  bench: Bench,
  outcomes: Outcome[],
): Promise<void> {
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { mutant, slot } = next
    const again = (r: Run): boolean => r.status === 'timed out' || (mutant.retryWhenKilled && r.status === 'failed')
    const run = await attempt(() => once(bench, copy, mutant.files, mutant.command), again)
    const shown = { passed: 'tests passed', failed: 'tests failed', 'timed out': 'timed out twice' }[run.status]
    bench.log(`## ${mutant.id}: ${shown}`)
    outcomes[slot] = { id: mutant.id, run }
  }
}

/** Runs once, and once more when `again` says the first run does not count. */
async function attempt(run: () => Promise<Run>, again: (run: Run) => boolean): Promise<Run> {
  const first = await run()
  return again(first) ? run() : first
}

async function once(bench: Bench, copy: string, files: Mutant['files'], command: Command): Promise<Run> {
  await bench.reset(copy)
  for (const file of files) await bench.write(copy, file.path, file.text)
  return bench.exec(copy, command)
}

// --- across the process boundary (a step writes a plan and reads the result; main/copies.ts the other way) --------

export function readPlan(value: unknown, where: Where): Plan {
  const whole = object(value, where, ['copies', 'mutants'])
  return {
    copies: integer(whole['copies'], where.key('copies'), 1),
    mutants: array(whole['mutants'], where.key('mutants')).map((m, at) => planMutant(m, where.key('mutants').item(at))),
  }
}

function planMutant(value: unknown, where: Where): Mutant {
  const m = object(value, where, ['id', 'files', 'command', 'retryWhenKilled'])
  const files = array(m['files'], where.key('files')).map((file, at) => {
    const w = where.key('files').item(at)
    const f = object(file, w, ['path', 'text'])
    return { path: text(f['path'], w.key('path')), text: text(f['text'], w.key('text')) }
  })
  return {
    id: text(m['id'], where.key('id')),
    files,
    command: command(m['command'], where.key('command')),
    retryWhenKilled: flag(m['retryWhenKilled'], where.key('retryWhenKilled')),
  }
}

function command(value: unknown, where: Where): Command {
  const c = object(value, where, ['argv', 'timeoutMs', 'timesUnmutated', 'events'])
  return {
    argv: strings(c['argv'], where.key('argv')),
    timeoutMs: integer(c['timeoutMs'], where.key('timeoutMs'), 1),
    ...(c['timesUnmutated'] === undefined
      ? {}
      : { timesUnmutated: integer(c['timesUnmutated'], where.key('timesUnmutated'), 1) }),
    ...(c['events'] === undefined ? {} : { events: text(c['events'], where.key('events')) }),
  }
}

export function parseResult(json: string): Result {
  const where = new Where('the mutant result')
  return readResult(parseJson(json, where), where)
}

export function readResult(value: unknown, where: Where): Result {
  const whole = object(value, where, ['baselines', 'outcomes'])
  return {
    baselines: array(whole['baselines'], where.key('baselines')).map((value, at) => {
      const w = where.key('baselines').item(at)
      const b = object(value, w, ['argv', 'run'])
      return { argv: strings(b['argv'], w.key('argv')), run: run(b['run'], w.key('run')) }
    }),
    outcomes: array(whole['outcomes'], where.key('outcomes')).map((value, at) => {
      const w = where.key('outcomes').item(at)
      const o = object(value, w, ['id', 'run'])
      return { id: text(o['id'], w.key('id')), run: run(o['run'], w.key('run')) }
    }),
  }
}

function run(value: unknown, where: Where): Run {
  const r = object(value, where, ['status', 'why', 'failing'])
  const status = oneOf(r['status'], ['passed', 'failed', 'timed out'], where.key('status'))
  if (status === 'passed') return { status }
  const why = strings(r['why'], where.key('why'))
  if (status === 'timed out') return { status, why }
  return { status, why, failing: strings(r['failing'], where.key('failing')) }
}
