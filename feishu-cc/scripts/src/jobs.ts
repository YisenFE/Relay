// The work the gate hands to a process of its own (main/copies.ts): running mutants in copies of a workspace, and
// planning or running its mutation catalog. Those are asynchronous and the steps are not, so a step writes a job file,
// runs the process and reads what it wrote to the job's `out`.

import { runCatalog } from './catalog-run.ts'
import { readPlan, type Plan } from './mutants.ts'
import { filled, flag, integer, object, oneOf, parseJson, strings, Where } from './parse.ts'
import { runInCopies } from './workbench.ts'

/** What to do. */
export type Work =
  | { readonly kind: 'mutants'; readonly plan: Plan }
  /** `run` false: only plan the catalog, which checks every find text and the survivor list. `concurrency`: the test
   *  files each copy's node --test runs at once (budget.ts). `only`: run just the mutants that edit one of these files
   *  (scope.ts); unset, all of them. */
  | {
      readonly kind: 'catalog'
      readonly copies: number
      readonly run: boolean
      readonly concurrency?: number
      readonly only?: readonly string[]
    }

/** Work for one workspace, and the file its result goes to. */
export type Job = Work & { readonly root: string; readonly workspace: string; readonly out: string }

export function parseJob(json: string, source: string): Job {
  const where = new Where(source)
  const whole = object(parseJson(json, where), where)
  const kind = oneOf(whole['kind'], ['mutants', 'catalog'], where.key('kind'))
  const place = {
    root: filled(whole['root'], where.key('root')),
    workspace: filled(whole['workspace'], where.key('workspace')),
    out: filled(whole['out'], where.key('out')),
  }
  if (kind === 'mutants') {
    object(whole, where, ['kind', 'root', 'workspace', 'out', 'plan'])
    return { kind, ...place, plan: readPlan(whole['plan'], where.key('plan')) }
  }
  object(whole, where, ['kind', 'root', 'workspace', 'out', 'copies', 'run', 'concurrency', 'only'])
  return {
    kind,
    ...place,
    copies: integer(whole['copies'], where.key('copies'), 1),
    run: flag(whole['run'], where.key('run')),
    ...(whole['concurrency'] === undefined
      ? {}
      : { concurrency: integer(whole['concurrency'], where.key('concurrency'), 1) }),
    ...(whole['only'] === undefined ? {} : { only: strings(whole['only'], where.key('only')) }),
  }
}

/** Does the job; the JSON to write to its `out`. */
export async function runJob(job: Job, log: (line: string) => void): Promise<string> {
  const result =
    job.kind === 'mutants'
      ? await runInCopies(job.root, job.workspace, job.plan, log)
      : await runCatalog(
          job.root,
          job.workspace,
          { copies: job.copies, run: job.run, only: job.only },
          log,
          job.concurrency,
        )
  return `${JSON.stringify(result)}\n`
}
