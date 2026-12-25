// Loads a workspace's mutation catalog (catalog.ts) and plans it; with `run`, also runs the plan in copies of the
// workspace unless the catalog itself is broken. Called from main/copies.ts, in a process of its own: loading
// mutations.mjs is asynchronous, and the gate's steps are not. Every mutant is planned, so that every find text is
// checked; with `only` (scope.ts), just the mutants that edit one of those files run.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withConcurrency } from './budget.ts'
import { CATALOG, parseCatalog, parseSurvivors, planCatalog, SURVIVORS, type CatalogReport } from './catalog.ts'
import { runInCopies } from './workbench.ts'

/** What to do with the catalog: how many copies, whether to run it, and which files' mutants (all when unset). */
export interface CatalogRun {
  readonly copies: number
  readonly run: boolean
  readonly only?: readonly string[] | undefined
}

export async function runCatalog(
  root: string,
  workspace: string,
  { copies, run, only }: CatalogRun,
  log: (line: string) => void,
  concurrency?: number,
): Promise<CatalogReport> {
  const dir = join(root, workspace)
  // A module namespace object: its default export, or undefined when it has none.
  const exported: unknown = Reflect.get(await import(pathToFileURL(join(dir, CATALOG)).href), 'default')
  const catalog = parseCatalog(exported)
  const survivors = parseSurvivors(readText(join(dir, SURVIVORS)))
  const { mutants, problems } = planCatalog(catalog, (file) => readText(join(dir, file)), survivors)
  const listed = catalog.map((m) => ({ id: m.id, note: m.note }))
  const nothing = { baselines: [], outcomes: [] }
  if (problems.length !== 0 || !run) return { problems, mutants: listed, result: nothing }
  const chosen = only === undefined ? mutants : mutants.filter((m) => m.files.some((f) => only.includes(f.path)))
  if (only !== undefined) {
    log(`[catalog] ${workspace}: ${String(chosen.length)} of ${String(mutants.length)} mutants edit a file in scope`)
    if (chosen.length === 0) return { problems, mutants: listed, result: nothing }
  }
  const each = concurrency === undefined ? '' : `, each running at most ${String(concurrency)} test files at once`
  log(`[catalog] ${workspace}: ${String(chosen.length)} mutants in ${String(copies)} copies${each}`)
  const shared = chosen.map((m) => ({
    ...m,
    command: { ...m.command, argv: withConcurrency(m.command.argv, concurrency) },
  }))
  return { problems, mutants: listed, result: await runInCopies(root, workspace, { copies, mutants: shared }, log) }
}

function readText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}
