// What the mod learns about its process at session.start, read from the outside once and turned into protocol values
// here. Runs in the mod's environment as well as in Node: standard JavaScript only.

import type { SessionState } from 'claude-code'
import type { Activity, Launch } from './protocol.ts'

/** What `printenv NAME` came to: exit 0 prints the value and a newline, exit 1 means the variable is unset. */
export interface PrintenvResult {
  readonly exitCode: number
  readonly stdout: string
}

export function printenvValue(result: PrintenvResult): string | undefined {
  if (result.exitCode !== 0) return undefined
  return result.stdout.endsWith('\n') ? result.stdout.slice(0, -1) : result.stdout
}

/** `CLAUDE_JOB_DIR` is `<config dir>/jobs/<short id>` in a background session and absent anywhere else. */
export function launchOf(jobDir: string | undefined): Launch {
  const jobId = jobDir?.replace(/\/+$/, '').split('/').pop()
  return jobId === undefined || jobId === '' ? { kind: 'terminal' } : { kind: 'background', jobId }
}

/** A session of this configuration directory keeps its transcript under `<config dir>/projects/`. */
export function belongsTo(transcriptPath: string, configDir: string): boolean {
  return transcriptPath.startsWith(`${configDir.replace(/\/+$/, '')}/projects/`)
}

/**
 * `session.state` as Claude Code gives it; `$.session.info().state` may be absent before anything was said. A session
 * starts idle, and Claude Code does not raise that first state (types of `session.state`). `waitingFor` is
 * present exactly while waiting, Claude Code says; where it is not, it is reported absent rather than made up.
 */
export function activityOf(state: SessionState | undefined): Activity {
  if (state === undefined) return { status: 'idle' }
  if (state.status !== 'waiting') return { status: state.status }
  return state.waitingFor === undefined ? { status: 'waiting' } : { status: 'waiting', waitingFor: state.waitingFor }
}

/** `CLAUDE_PID` from `$.process.hookEnv()`, absent or not: the process the bridge watches to tell the session is open. */
export function pidOf(value: string | undefined): number | undefined {
  const pid = value !== undefined && /^[1-9]\d*$/.test(value) ? Number(value) : Number.NaN
  return Number.isSafeInteger(pid) ? pid : undefined
}

/** `startedAt` from Claude Code's record of a running process (`<config dir>/sessions/<pid>.json`), in ms since the epoch. */
export function recordedStart(text: string): number | undefined {
  let record: unknown
  try {
    record = JSON.parse(text)
  } catch {
    return undefined
  }
  const value =
    typeof record === 'object' && record !== null ? (record as Record<string, unknown>)['startedAt'] : undefined
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

/** When a process started, from what `ps -o etime=` printed (`[[dd-]hh:]mm:ss`) at `now`, to the second. */
export function elapsedStart(etime: string, now: number): number | undefined {
  const match = /^\s*(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(etime)
  if (match === null) return undefined
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = match
  const elapsed = ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)
  return now - elapsed * 1000
}
