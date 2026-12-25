// The making of an instance at session.start: only in an interactive terminal session, only when installed into this
// session's configuration directory. The hooks module starts it once everything else is in place.

import { BridgeClient, type Transport } from './client.ts'
import { belongsTo, launchOf, pidOf } from './environment.ts'
import type { InstallConfig } from './install.ts'
import type { Host } from './host.ts'
import { Instance } from './instance.ts'
import { STATUS } from './status.ts'
import { MOD_VERSION } from './version.ts'

/** The part of `session.start` that decides whether the mod takes part in the session. */
export interface SessionSurface {
  readonly surface: string | null
  readonly isInteractive: boolean
}

/**
 * Only an interactive terminal session is taken over; that includes background sessions. `claude -p`, VS Code and the
 * desktop app are left alone.
 */
export function shouldActivate(session: SessionSurface): boolean {
  return session.surface === 'terminal' && session.isInteractive
}

/** What the hooks module reads about the session and its process at session.start. */
export interface Facts {
  readonly instanceId: string
  /** When this load of the mod began, in ms since the epoch. */
  readonly loadedAt: number
  readonly sessionId: string
  readonly transcriptPath: string
  readonly cwd: string
  /** `CLAUDE_PID` from `$.process.hookEnv()`, as it is. */
  readonly pid: string | undefined
  /** When the process started, in ms since the epoch; undefined when it could not be read. */
  readonly startedAt: number | undefined
  /** Whether no prompt or command came on the session in this process before this load (`promptId` absent). */
  readonly enteredNow: boolean
  /** `CLAUDE_JOB_DIR` from the process environment; set in a background session only. */
  readonly jobDir: string | undefined
  /** `CLAUDE_CONFIG_DIR` from the process environment, as it is. */
  readonly configDirEnv: string | undefined
  readonly claudeVersion: string
}

type Admission =
  | { readonly ok: true; readonly config: InstallConfig; readonly pid: number }
  | { readonly ok: false; readonly status: string }

/** Whether the mod takes part in this session, or the status line that says why not. */
function admit(config: InstallConfig | undefined, facts: Facts): Admission {
  if (config === undefined) return { ok: false, status: STATUS.notInstalled }
  if (!belongsTo(facts.transcriptPath, config.configDir)) return { ok: false, status: STATUS.wrongConfigDir }
  const pid = pidOf(facts.pid)
  return pid === undefined ? { ok: false, status: STATUS.noProcessId } : { ok: true, config, pid }
}

/** Makes an instance, not yet started, or shows on the status line why the mod stays out of this session. */
export function boot(
  host: Host,
  config: InstallConfig | undefined,
  transportTo: (socketPath: string) => Transport,
  facts: Facts,
): Instance | undefined {
  const admission = admit(config, facts)
  if (!admission.ok) {
    host.status(admission.status)
    return undefined
  }
  const { pid } = admission
  const identity = {
    instanceId: facts.instanceId,
    loadedAt: facts.loadedAt,
    startedAt: facts.startedAt,
    enteredNow: facts.enteredNow,
    cwd: facts.cwd,
    pid,
    launch: launchOf(facts.jobDir),
    configDir: admission.config.configDir,
    configDirEnv: facts.configDirEnv ?? null,
    claudeVersion: facts.claudeVersion,
    modVersion: MOD_VERSION,
  }
  return new Instance(
    host,
    new BridgeClient(transportTo(admission.config.socketPath), admission.config.token),
    identity,
    facts.sessionId,
  )
}
