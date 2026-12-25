// What mutator's test command does after a run of the tests failed (main/after-failure.ts; gate-config.ts,
// mutatorCommand): print the run's first failure, and run the tests once more when the run had no mutant in it.
//
// The print: the test file process that failed first recorded what failed (first-failure.ts) and ended the run. mutator
// shows only the last 20 lines of a failed unmutated run, and the runner's own report there names the files it
// cancelled, not the test that failed. So the record is printed last.
//
// Once more: mutator runs the tests unmutated before any mutant, once in the workspace to time them, and once for each
// file in a worker that holds the file unchanged (workers.py, `_probe_worker`). One failure there, under load, gives
// that file no mutant run, and mutator exits 2: no verdict for the whole workspace (ticket 43 lost a 5 h 51 min rewrite
// so). A run with no mutant in it decides no kill, so running it again weakens no evidence. The command cannot be told
// which run it is; what it can see is whether the code it ran is the workspace's own:
// - outside a worker (`<root>/target/mutation-workers/run-*/worker-*`, as mutator finds one in runner.py), mutator
//   mutates nothing: its workers hold every mutant, and the source stays put (workers.py, `run_mutants`);
// - in a worker, mutator writes the mutant over the worker's copy of the file before the run and puts the original
//   back after it, so the run had no mutant only when every regular file of the worker (the copies; the rest are links
//   to the real tree) has the bytes of the file at its place in the real tree. A file the real tree lacks, or anything
//   that is neither a file, a directory nor a link, leaves that unproven: no second run.
// A mutant's run is never run twice, so mutator's verdict on every mutant stays its single run's. The two runs of an
// unmutated one are noted in the file the step names (mutator-step.ts), which it prints: a test that fails now and
// then is still reported when the second run passes and mutator says nothing.

import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { filled, integer, oneOf, Where } from './parse.ts'

/** What the command asks: after which run, how it ended, where the record is, and where to note a second run. */
export interface Order {
  readonly attempt: 'first' | 'again'
  readonly status: number
  readonly record: string
  readonly notes: string
}

/** One entry of a directory, by what it is itself (a link is not followed). */
export interface Entry {
  readonly name: string
  readonly kind: 'file' | 'directory' | 'link' | 'other'
}

/** What the command asks of the machine. */
export interface Host {
  readonly cwd: string
  /** The file's bytes, or undefined when there is no file there. */
  read(path: string): Buffer | undefined
  remove(path: string): void
  entries(directory: string): readonly Entry[]
  append(path: string, text: string): void
  print(text: string): void
}

/** The machine through node, for a run in `cwd`. */
export function nodeHost(cwd: string): Host {
  return {
    cwd,
    read: readFile,
    remove: (path) => {
      rmSync(path, { force: true })
    },
    entries: (directory) =>
      readdirSync(directory, { withFileTypes: true }).map((d) => ({ name: d.name, kind: kindOf(d) })),
    append: (path, text) => {
      appendFileSync(path, text)
    },
    print: (text) => {
      process.stdout.write(text)
    },
  }
}

function readFile(path: string): Buffer | undefined {
  return existsSync(path) && statSync(path).isFile() ? readFileSync(path) : undefined
}

function kindOf(entry: Dirent): Entry['kind'] {
  if (entry.isSymbolicLink()) return 'link'
  if (entry.isDirectory()) return 'directory'
  return entry.isFile() ? 'file' : 'other'
}

const ARGUMENTS = new Where('after-failure').key('arguments')

/** `<first|again> <status> <record> <notes>`. */
export function parseOrder(argv: readonly string[]): Order {
  if (argv.length !== 4)
    ARGUMENTS.fail(`takes an attempt, a status, a record and a notes file, not ${String(argv.length)} arguments`)
  return {
    attempt: oneOf(argv[0], ['first', 'again'], ARGUMENTS.item(0)),
    status: integer(Number(argv[1]), ARGUMENTS.item(1), 1),
    record: filled(argv[2], ARGUMENTS.item(2)),
    notes: filled(argv[3], ARGUMENTS.item(3)),
  }
}

/**
 * Prints the failure, and returns the command's exit status: 0 to run the tests again (after a first run that had no
 * mutant in it), otherwise the failed run's.
 */
export function afterFailure(order: Order, host: Host): number {
  const recorded = host.read(order.record)?.toString('utf8').trimEnd()
  host.remove(order.record)
  host.print(
    recorded === undefined
      ? `The tests failed (exit ${String(order.status)}) with no failure recorded by a test file: the output above says why.\n`
      : `The run's first failure:\n${recorded}\n`,
  )
  const where = unmutated(host.cwd, host)
  if (where === undefined) return order.status
  const what = recorded === undefined ? `exit ${String(order.status)}` : summary(recorded)
  if (order.attempt === 'again') {
    host.append(order.notes, `the unmutated tests failed again in ${where}: ${what}\n`)
    return order.status
  }
  host.append(order.notes, `the unmutated tests failed in ${where}, and ran again: ${what}\n`)
  host.print(`No mutant was in this run (${where} holds the workspace's own code): running the tests once more.\n`)
  return 0
}

/** The record's first two lines, the test and the first line of its error, on one line. */
function summary(recorded: string): string {
  return recorded
    .split('\n')
    .slice(0, 2)
    .map((line) => line.trim())
    .join(': ')
}

/** A worker of mutator that `cwd` is in, and the real tree it mirrors. */
export interface Worker {
  readonly worker: string
  readonly real: string
}

/** A worker's path, as mutator's runner.py finds one: `.*` takes as much as it can, so the innermost matches. */
const WORKER = /^.*\/target\/mutation-workers\/run-[^/]*\/worker-[^/]*(?=\/|$)/
const WORKERS = '/target/mutation-workers/'

/** The innermost `<root>/target/mutation-workers/run-*\/worker-*` that holds `cwd`, an absolute path. */
export function workerOf(cwd: string): Worker | undefined {
  const worker = WORKER.exec(cwd)?.[0]
  return worker === undefined ? undefined : { worker, real: worker.slice(0, worker.lastIndexOf(WORKERS)) }
}

/**
 * Where the code a run in `cwd` ran is the workspace's own, said for the log; undefined when that is not proven, as for
 * a worker that holds a mutant.
 */
export function unmutated(cwd: string, host: Pick<Host, 'read' | 'entries'>): string | undefined {
  const found = workerOf(cwd)
  if (found === undefined) return "the workspace (mutator's run that times the tests)"
  return sameAsReal(found, '', host) ? "mutator's worker" : undefined
}

/** Whether every regular file under `relative` in the worker has the bytes of the file at its place in the real tree. */
function sameAsReal(found: Worker, relative: string, host: Pick<Host, 'read' | 'entries'>): boolean {
  return host.entries(join(found.worker, relative)).every((entry) => {
    const path = join(relative, entry.name)
    if (entry.kind === 'link') return true
    if (entry.kind === 'directory') return sameAsReal(found, path, host)
    if (entry.kind === 'other') return false
    const real = host.read(join(found.real, path))
    const copy = host.read(join(found.worker, path))
    return real !== undefined && copy !== undefined && real.equals(copy)
  })
}
