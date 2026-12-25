// The real shell of the `claude-code` plugin's records port (spec §7.2 "在场"; protocol rule 1): Claude Code's record
// of each of its processes, `<configDir>/sessions/<pid>.json`, an undocumented file of its own, read synchronously
// (about 0.25 ms for every record of two config dirs, docs/research/m6-adapter-endpoint.md §2). The reference bridge
// (packages/mod/e2e/bridge.ts) imports this module too, so it imports nothing of the kernel.

import { readdirSync, readFileSync } from 'node:fs'
import { type ProcessStart, UNREADABLE } from './process-start.ts'

/** What Claude Code's record of a process says, as far as the bridge reads it. */
interface ProcessRecord {
  readonly sessionId: string
  /** The process's start as Claude Code wrote it (macOS: the text of `ps -o lstart=` in UTC, measured). */
  readonly procStart: string | undefined
}

/** The record of process `pid` in `configDir`; UNREADABLE when it cannot be read or names no session. */
function processRecord(configDir: string, pid: number): ProcessRecord | typeof UNREADABLE {
  try {
    const record: unknown = JSON.parse(readFileSync(`${configDir}/sessions/${String(pid)}.json`, 'utf8'))
    // A record of `null` throws here, as one that is no JSON does: both read as unreadable.
    const { sessionId, procStart } = record as { sessionId?: unknown; procStart?: unknown }
    if (typeof sessionId !== 'string') return UNREADABLE
    return { sessionId, procStart: typeof procStart === 'string' ? procStart : undefined }
  } catch {
    return UNREADABLE
  }
}

/**
 * The session Claude Code's record of a process names (`<configDir>/sessions/<pid>.json`, protocol rule 1); UNREADABLE
 * when the file cannot be read or does not name one. An undocumented file of Claude Code's: what cannot be read counts
 * as the process still being on the session.
 */
export function recordedSession(configDir: string, pid: number): string | typeof UNREADABLE {
  const record = processRecord(configDir, pid)
  return record === UNREADABLE ? UNREADABLE : record.sessionId
}

/**
 * The sessions Claude Code's records in `configDirs` show a running process on (protocol rule 1: a terminal that is no
 * member, with its mod off or without it, is present too), all of them from one read of each folder, so that the check
 * every 2 s reads the records once for every session (spec §7.2 "多久查一次"). A folder that cannot be read shows
 * nothing. A record whose `procStart` is not the start read for its pid now is stale, left by a process that is gone and
 * whose pid another has: it shows nothing. Only where the bridge reads starts as Claude Code writes them
 * (`compareStart`; macOS, measured): elsewhere, and when either start is missing, a record is taken as current.
 */
export function recordedSessions(
  configDirs: Iterable<string>,
  startOf: (pid: number) => ProcessStart,
  compareStart = process.platform === 'darwin',
): ReadonlySet<string> {
  const shown = new Set<string>()
  for (const configDir of configDirs) {
    let names: string[]
    try {
      names = readdirSync(`${configDir}/sessions`)
    } catch {
      continue
    }
    for (const name of names) {
      const pid = Number(/^(\d+)\.json$/.exec(name)?.[1])
      if (!Number.isInteger(pid)) continue
      const record = processRecord(configDir, pid)
      if (shows(record, startOf(pid), compareStart)) shown.add(record.sessionId)
    }
  }
  return shown
}

/** Whether Claude Code's records in `configDirs` show a running process on `sessionId` (`recordedSessions`). */
export function recordedOn(
  configDirs: Iterable<string>,
  sessionId: string,
  startOf: (pid: number) => ProcessStart,
  compareStart = process.platform === 'darwin',
): boolean {
  return recordedSessions(configDirs, startOf, compareStart).has(sessionId)
}

/** Whether a record shows a running process, whose start was read as `start` (`recordedSessions`). */
function shows(
  record: ProcessRecord | typeof UNREADABLE,
  start: ProcessStart,
  compareStart: boolean,
): record is ProcessRecord {
  if (start === undefined || record === UNREADABLE) return false
  const stale =
    compareStart && typeof start === 'string' && record.procStart !== undefined && record.procStart !== start
  return !stale
}
