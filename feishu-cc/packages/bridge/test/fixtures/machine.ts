// The fake machine the `claude-code` fixture plugin (test/fixtures/claude-code-plugins/claude-code/) reads in place of
// the real shells of its first two ports (src/plugins/claude-code/plugin.ts): a process table and Claude Code's records
// of its processes. A pid runs, with the start `started`, unless a test says it is gone, reads as unreadable or runs
// with another start (another process took the pid); a test can also have a read of a pid throw, as a broken port would. Records are kept by config dir and pid, each naming the
// session its process is on. The runs of `claude` it was asked for are kept, each answered as `answer` says (by default
// as Claude Code backgrounds a session, and removes a job); background jobs' state.json by config dir and short id.
// One per test file, as a module is; each world resets it.

import { type ProcessStart, UNREADABLE } from '../../src/plugins/claude-code/process-start.ts'
import type { ClaudeExit, ClaudeRun, Records, StartOf } from '../../src/plugins/claude-code/plugin.ts'

/** The account's home on the fake machine: its default instance is `/u/.claude`. */
export const FAKE_HOME = '/u'

/** The command `claude` runs with on the fake machine while `claude.command` is not written. */
export const FAKE_COMMAND: readonly string[] = ['claude']

/** The short id of the job the fake `claude` backgrounds, by default. */
export const FAKE_JOB = '0b5e55ed'

/** How the fake `claude` answers a run. */
export type Answer = (run: ClaudeRun) => ClaudeExit | Promise<ClaudeExit>

/** As Claude Code answers: a `--bg` run backgrounds the job FAKE_JOB; any other exits 0 saying nothing. */
export function backgrounds(run: ClaudeRun): ClaudeExit {
  if (!run.argv.includes('--bg')) return { outcome: 'exited', code: 0, stdout: '', stderr: '' }
  const stdout = `backgrounded · ${FAKE_JOB} (idle — send a prompt to start)\n  claude agents   list sessions\n`
  return { outcome: 'exited', code: 0, stdout, stderr: '' }
}

/** What a read of a pid in `breaks` throws. */
export const BROKEN_READ = 'the fake process table broke'

export class FakeMachine {
  /** Pids with no process. */
  readonly gone = new Set<number>()
  /** Pids whose start cannot be read. */
  readonly unreadable = new Set<number>()
  /** Pids whose read throws. */
  readonly breaks = new Set<number>()
  /** Pids that run with another start than `started`: another process took the pid. */
  readonly starts = new Map<number, string>()
  /** The session each record names, by `recordKey`. */
  readonly records = new Map<string, string>()
  /** The runs of `claude`, in the order they were asked for. */
  readonly runs: ClaudeRun[] = []
  /** How the fake `claude` answers. */
  answer: Answer = backgrounds
  /** Background jobs' state.json, by `jobKey`. */
  readonly jobs = new Map<string, Readonly<Record<string, unknown>>>()

  /** Every pid runs, there is no record and no job, and `claude` was never run and answers as Claude Code does. */
  reset(): void {
    this.runs.length = 0
    this.answer = backgrounds
    this.jobs.clear()
    this.gone.clear()
    this.unreadable.clear()
    this.breaks.clear()
    this.starts.clear()
    this.records.clear()
  }

  /** The port: the start of `pid` as the table has it. */
  startOf(pid: number): ProcessStart {
    if (this.breaks.has(pid)) throw new Error(BROKEN_READ)
    if (this.unreadable.has(pid)) return UNREADABLE
    return this.gone.has(pid) ? undefined : (this.starts.get(pid) ?? 'started')
  }

  /** The port: the records as the table has them. */
  recordsPort(): Records {
    return {
      sessionOf: (configDir, pid) => this.records.get(recordKey(configDir, pid)) ?? UNREADABLE,
      shown: (configDirs, startOf) => this.shown(configDirs, startOf),
    }
  }

  /** The port: runs the fake `claude`, keeping the run. */
  runClaude(run: ClaudeRun): Promise<ClaudeExit> {
    this.runs.push(run)
    return Promise.resolve(this.answer(run))
  }

  /** The port: a job's state.json as the machine has it. */
  readJob(configDir: string, jobId: string): Readonly<Record<string, unknown>> | undefined {
    return this.jobs.get(jobKey(configDir, jobId))
  }

  /** The sessions the records of `configDirs` name for a pid that runs. */
  private shown(configDirs: Iterable<string>, startOf: StartOf): ReadonlySet<string> {
    const shown = new Set<string>()
    for (const configDir of configDirs) {
      for (const [key, on] of this.records) {
        const pid = Number(key.slice(configDir.length + 1))
        if (key.startsWith(`${configDir} `) && typeof startOf(pid) === 'string') shown.add(on)
      }
    }
    return shown
  }
}

/** The key of the record of `pid` in `configDir`. */
export function recordKey(configDir: string, pid: number): string {
  return `${configDir} ${String(pid)}`
}

/** The key of the state.json of the job `jobId` in `configDir`. */
export function jobKey(configDir: string, jobId: string): string {
  return `${configDir} ${jobId}`
}

export const machine = new FakeMachine()
