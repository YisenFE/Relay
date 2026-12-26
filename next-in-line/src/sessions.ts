// Which Claude Code sessions are open on this machine, and whether each is running or has stopped.
// Source: the state file every Claude Code process keeps, `<config dir>/sessions/<pid>.json`. It is undocumented, so
// anything unreadable is skipped rather than guessed at.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type Status = 'busy' | 'idle' | 'waiting' | 'shell'

export interface Session {
  readonly id: string
  readonly pid: number
  readonly name: string
  readonly cwd: string
  readonly configDir: string
  /** A session of `claude --bg` has no window; `jobId` is what `claude attach` takes. */
  readonly jobId: string | undefined
  /** `shell`: the turn is over, a background command is still running. */
  readonly status: Status
  readonly waitingFor: string | undefined
  readonly statusSince: number
  /** The session shows a finished batch (`receiving/`) and waits for the user to take it. */
  readonly showsBatch: boolean
}

/** Every `~/.claude*` that has a `sessions` directory. */
export function configDirs(home = homedir()): string[] {
  return readdirSync(home)
    .filter(name => name === '.claude' || name.startsWith('.claude-'))
    .map(name => join(home, name))
    .filter(dir => statSync(join(dir, 'sessions'), { throwIfNoEntry: false })?.isDirectory() === true)
}

export function openSessions(dirs: readonly string[], alive: (pid: number) => boolean = isAlive, batches = join(homedir(), '.local/state/receiving')): Session[] {
  return dirs.flatMap(dir =>
    readdirSync(join(dir, 'sessions'))
      .filter(name => name.endsWith('.json'))
      .flatMap(name => read(join(dir, 'sessions', name), dir))
      .filter(session => alive(session.pid))
      .map(session => ({ ...session, showsBatch: session.status === 'shell' && isShown(join(batches, `${session.id}.json`), alive) })),
  )
}

/** Whether the mark the receiving page leaves while it is open is there, and not left behind by one that was killed. */
function isShown(mark: string, alive: (pid: number) => boolean): boolean {
  try {
    const { pid } = JSON.parse(readFileSync(mark, 'utf8'))
    return typeof pid === 'number' && alive(pid)
  } catch {
    return false
  }
}

function read(path: string, configDir: string): Session[] {
  try {
    const j = JSON.parse(readFileSync(path, 'utf8'))
    if (j.entrypoint !== 'cli' || !['busy', 'idle', 'waiting', 'shell'].includes(j.status)) return []
    if (typeof j.sessionId !== 'string' || typeof j.pid !== 'number' || typeof j.statusUpdatedAt !== 'number') return []
    const { sessionId: id, pid, cwd = '', status, waitingFor, statusUpdatedAt: statusSince } = j
    return [{ id, pid, name: j.name || id.slice(0, 8), cwd, configDir, jobId: j.kind === 'bg' ? j.jobId : undefined, status, waitingFor, statusSince, showsBatch: false }]
  } catch {
    return [] // being written right now, or a version that lays it out differently
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
