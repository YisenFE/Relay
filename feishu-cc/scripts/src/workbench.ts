// The Bench runPlan uses on this machine. Each copy is `<scratch>/<n>/<workspace path>` holding the workspace's files
// (tracked, and new ones git does not ignore, as they are on disk), beside a `node_modules` link to the repository's
// and a copy of its `tsconfig.base.json` (ROOT_FILES): module resolution from the workspace walks up to the link, a
// workspace's tsconfig extends `../../tsconfig.base.json` and finds the copy, and a test that reaches
// `<workspace>/../..` (the kernel's tarball test) lands in the copy. The workspace is copied whole, not linked: a test
// that resolves the real path of a linked file, as tsc and Node do, would load the unmutated original (the reason
// mutator's worker needs a second look).
//
// A copy is a git repository of its own, so a reset is `git checkout` plus `git clean`: written files come back and
// whatever the last run left (dist/, .tmp/) goes. Each command runs in a process group of its own, killed whole when
// it ends or times out, so a hung child process cannot outlive its mutant; and when the runner itself is stopped, or
// the gate that started it is gone (processes.ts, untilStopped), it kills the groups still running and deletes the
// copies before it goes.

import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runPlan, type Bench, type Command, type Plan, type Result, type Run } from './mutants.ts'
import { killGroup, untilStopped } from './processes.ts'
import { failures, parseRecords } from './tests.ts'

/**
 * Lines of a failed run's output kept as the reason when the command does not use the gate's reporter: failing tests
 * (the spec and TAP reporters' marks, never a passing test's name), assertion values, compiler errors.
 */
const WHY =
  /^(?:✖ |not ok \d+ - |AssertionError|actual:|expected:|error TS\d+|[A-Za-z]*Error(?: \[\w+\])?:)|test timed out after \d+ms/

/**
 * Files of the repository's root that a workspace's files refer to by a relative path, copied to the same place
 * relative to the copy of the workspace when the repository has them: the compiler settings every workspace extends.
 */
const ROOT_FILES = ['tsconfig.base.json']

export interface Workbench extends Bench {
  /** Kills the commands still running and deletes every copy; safe to call twice. */
  dispose(): void
}

export function createWorkbench(root: string, workspace: string, log: (line: string) => void): Workbench {
  return new NodeWorkbench(root, workspace, log)
}

class NodeWorkbench implements Workbench {
  private readonly root: string
  private readonly workspace: string
  private readonly scratch = mkdtempSync(join(tmpdir(), 'feishu-cc-mutants-'))
  private readonly files: readonly string[]
  /** The process groups of the commands running now. */
  private readonly running = new Set<number>()
  readonly log: (line: string) => void

  constructor(root: string, workspace: string, log: (line: string) => void) {
    this.root = root
    this.workspace = workspace
    this.log = log
    this.files = listFiles(join(root, workspace))
  }

  copy(index: number): Promise<string> {
    return Promise.resolve(makeCopy(this.root, this.workspace, this.files, join(this.scratch, String(index))))
  }

  reset(copy: string): Promise<void> {
    git(copy, ['checkout', '-q', '--', '.'])
    git(copy, ['clean', '-fdxq', '-e', '/node_modules'])
    return Promise.resolve()
  }

  write(copy: string, path: string, text: string): Promise<void> {
    writeFileSync(join(copy, this.workspace, path), text)
    return Promise.resolve()
  }

  exec(copy: string, command: Command): Promise<Run> {
    return exec(join(copy, this.workspace), command, this.running)
  }

  now(): number {
    return performance.now()
  }

  dispose(): void {
    for (const group of this.running) killGroup(group)
    this.running.clear()
    rmSync(this.scratch, { recursive: true, force: true })
  }
}

/** The workspace's files as git sees them, relative to it: tracked and untracked, but not those deleted on disk. */
function listFiles(dir: string): string[] {
  const listed = git(dir, [
    '-c',
    'core.quotePath=false',
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ])
  return [...new Set(listed.split('\0'))].filter((file) => file !== '' && existsSync(join(dir, file)))
}

function makeCopy(root: string, workspace: string, files: readonly string[], copy: string): string {
  for (const file of files) {
    mkdirSync(dirname(join(copy, workspace, file)), { recursive: true })
    cpSync(join(root, workspace, file), join(copy, workspace, file))
  }
  for (const file of ROOT_FILES.filter((name) => existsSync(join(root, name))))
    cpSync(join(root, file), join(copy, file))
  symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'))
  git(copy, ['init', '-q'])
  writeFileSync(join(copy, '.git', 'info', 'exclude'), '/node_modules\n')
  git(copy, ['add', '-A'])
  return copy
}

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: Number.POSITIVE_INFINITY })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${result.stderr}`)
  return result.stdout
}

async function exec(cwd: string, command: Command, running: Set<number>): Promise<Run> {
  const [program = '', ...args] = command.argv
  // A nested node --test that inherits NODE_TEST_CONTEXT reports to an outer runner and exits 0 whatever happens.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env
  const child = spawn(program, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  if (child.pid !== undefined) running.add(child.pid)
  let out = ''
  const collect = (chunk: Buffer): void => {
    out += chunk.toString('utf8')
  }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const closed = new Promise<void>((resolve) => {
    child.on('close', () => {
      resolve()
    })
  })
  // An object, since the timer's callback sets it: a plain boolean would read as false to the compiler.
  const limit = { reached: false }
  const timer = setTimeout(() => {
    limit.reached = true
    killGroupOf(child.pid)
  }, command.timeoutMs)
  const status = await new Promise<number | null>((resolve) => {
    child.on('exit', resolve)
    child.on('error', (error) => {
      out += `${error.message}\n`
      resolve(null)
    })
  })
  clearTimeout(timer)
  killGroupOf(child.pid)
  if (child.pid !== undefined) running.delete(child.pid)
  // The output ends once every holder of the pipes is gone; a process that left the group may hold them, not for long.
  await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5000).unref())])
  child.stdout.destroy()
  child.stderr.destroy()
  if (limit.reached)
    return { status: 'timed out', why: [`timed out after ${String(command.timeoutMs / 1000)} s`, ...whyLines(out)] }
  if (status === 0) return { status: 'passed' }
  return { status: 'failed', ...failed(cwd, command, out) }
}

/** What failed: from the gate's reporter when the command uses it, else from the lines of the output. */
function failed(cwd: string, command: Command, out: string): { why: string[]; failing: string[] } {
  const events = command.events === undefined ? undefined : join(cwd, command.events)
  if (events === undefined || !existsSync(events)) return { why: whyLines(out), failing: [] }
  const { files, why } = failures(parseRecords(readFileSync(events, 'utf8'), events))
  return { why: why.length > 0 ? why.slice(0, 4) : whyLines(out), failing: files }
}

function whyLines(out: string): string[] {
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => WHY.test(line))
    .slice(0, 4)
}

/** Kills the process group a command started, if it did start. */
function killGroupOf(pid: number | undefined): void {
  if (pid !== undefined) killGroup(pid)
}

/**
 * Runs `plan` in copies of the workspace, and deletes them afterwards, also when the runner is stopped or the gate
 * that started it is gone.
 */
export async function runInCopies(
  root: string,
  workspace: string,
  plan: Plan,
  log: (line: string) => void,
): Promise<Result> {
  const workbench = createWorkbench(root, workspace, log)
  return untilStopped(
    () => {
      workbench.dispose()
    },
    () => runPlan(plan, workbench),
  )
}
