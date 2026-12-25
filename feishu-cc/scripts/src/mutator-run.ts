// mutator, run so that it leaves nothing behind (main/mutator.ts). Its test runs create temporary files that mutants
// keep them from deleting, so the command gets a temporary directory of its own, deleted when it ends. And when this
// process is told to end, or the gate that started it is gone, it kills mutator: mutator's test runs are in sessions of
// their own, which their watchdogs end once mutator is gone (watchdog.ts).

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { untilStopped } from './processes.ts'

/** How a command ended: its exit status, or the signal that ended it. */
export type Ended = { readonly status: number } | { readonly signal: NodeJS.Signals }

/** Runs the command to its end, with a temporary directory of its own (TMPDIR). */
export async function runMutator(command: string, args: readonly string[], cwd: string): Promise<Ended> {
  const temp = mkdtempSync(join(tmpdir(), 'feishu-cc-run-'))
  const child = spawn(command, args, { cwd, stdio: 'inherit', env: { ...process.env, TMPDIR: temp } })
  const dispose = (): void => {
    child.kill('SIGKILL')
    // A test run that is being killed may still write: try again until the directory stays empty.
    rmSync(temp, { recursive: true, maxRetries: 10, retryDelay: 100 })
  }
  return untilStopped(
    dispose,
    () =>
      new Promise<Ended>((resolve, reject) => {
        child.on('error', reject)
        child.on('exit', (status, signal) => {
          resolve(signal === null ? { status: Number(status) } : { signal })
        })
      }),
  )
}

/** Ends this process the way the command ended. */
export function endAs(ended: Ended): void {
  if ('signal' in ended) process.kill(process.pid, ended.signal)
  else process.exitCode = ended.status
}
