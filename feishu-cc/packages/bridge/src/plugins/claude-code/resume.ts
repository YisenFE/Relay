// The `resume` op (spec §7.7 "续接"; protocol rules 1 and 17): a session no process holds open, resumed in the
// background with `claude --bg --resume <session id>` and nothing else, in its working directory, its process's
// `CLAUDE_CONFIG_DIR` set back as it was.
// - First the check every 2 s runs, the same function in the same transaction (liveness.ts), its changed liveness
//   reported as ever. A session a process is still on, a member or one whose mod is off or absent, is not resumed:
//   true at once, and where its messages go is the liveness just reported (attached: they are delivered; blocked:
//   taken back).
// - A job of the session's whose state.json says `failed` is removed first (`claude rm`): woken again, it would start
//   an empty process with the session's id; so when it cannot be removed, the session is not resumed, and the answer
//   says so. The removal is awaited (up to 45 s), so the check runs again after it: a process that came onto the
//   session meanwhile is not resumed over, true as above.
// - What the process ran with is the plugin's store's, kept at its registration; with none, as when the store was
//   lost, it is guessed from the core's config dir, and logged (`claude-code.config-dir-guessed`).
// - Its exit status says nothing of a resume that fails, so once started its job's state.json is read every second
//   for 20 s at most (`ResumeWatch`): `failed` since it was started removes the job, and is the answer, for the
//   person; a member registered, the 20 s gone, or the call aborted, true. Until then a process on the session that has
//   not registered is taken for the resume's own, and does not block it (unregistered.ts).

import type { AdapterAnswer, Clock, Session, SessionRequest } from '../../host/contract.ts'
import { sessions } from '../../host/contract.ts'
import { type Generation, type Launch, launchKey } from './generation.ts'
import { background, instanceEnv, runCommand } from './launch.ts'
import { checkLiveness } from './liveness.ts'

/** How often a started resume's job is read. */
export const WATCH_EVERY_MS = 1000

/** How long a started resume's job is read for: past the 10.6 to 13.2 s a failure took to show (spec §7.7). */
export const WATCH_LIMIT_MS = 20_000

/** Resumes the session asked, unless a process is on it; the answer once the watch of its job ends. */
export async function resumeSession(
  generation: Generation,
  request: SessionRequest,
  signal: AbortSignal,
): Promise<AdapterAnswer> {
  const { sessionId } = request
  if (occupied(generation, sessionId)) return true
  const { ctx, ports } = generation.parts
  const session = ctx.use(sessions).get(sessionId)
  if (session === undefined) return { failed: `会话 ${sessionId} 没有登记过` }
  const launch = launchOf(generation, session)
  const jobId = sessionId.slice(0, 8)
  const failedBefore = ports.readJob(session.configDir, jobId)?.['state'] === 'failed'
  const removed = !failedBefore || (await remove(generation, jobId, launch))
  if (occupied(generation, sessionId)) return true
  if (!removed) return { failed: '上次续接失败留下的后台任务没能清掉，这次没有续接' }
  return generation.unregistered.during(sessionId, () => resumed(generation, session, launch, signal))
}

/** Starts the resume and watches its job; the answer once the watch ends. */
async function resumed(
  generation: Generation,
  session: Session,
  launch: Launch,
  signal: AbortSignal,
): Promise<AdapterAnswer> {
  const { ctx, ports, clock } = generation.parts
  const { sessionId } = session
  const since = clock.now()
  const args = ['--bg', '--resume', sessionId]
  const started = await background(generation, args, launch.cwd, launch.configDirEnv, 'resume')
  if ('failed' in started) return started
  const watch = new ResumeWatch({
    clock,
    since,
    read: () => ports.readJob(session.configDir, started.jobId),
    attached: () => ctx.use(sessions).get(sessionId)?.liveness === 'attached',
    remove: () => remove(generation, started.jobId, launch),
  })
  return watch.watch(signal)
}

/** Runs `claude rm` on the job; whether it did, which its log line tells too (`claude-code.ran`). */
async function remove(generation: Generation, jobId: string, launch: Launch): Promise<boolean> {
  const exit = await runCommand(generation, ['rm', jobId], launch.cwd, launch.configDirEnv)
  return exit.outcome === 'exited' && exit.code === 0
}

/** Whether the check every 2 s, run now, finds a process on the session, registered or not: attached or blocked. */
function occupied(generation: Generation, sessionId: string): boolean {
  const liveness = checkLiveness(generation, { atOnce: sessionId }).get(sessionId)
  return liveness === 'attached' || liveness === 'blocked'
}

/** What the process of `session` ran with: as its registration said, or else guessed from its config dir (§3.4). */
function launchOf(generation: Generation, session: Session): Launch {
  const { store, ports, log } = generation.parts
  const kept = store.get(launchKey(session.sessionId)) as Launch | undefined
  if (kept !== undefined) return kept
  const configDirEnv = instanceEnv(session.configDir, ports.home)
  log.write('warn', 'claude-code.config-dir-guessed', {
    session: session.sessionId,
    detail: { configDir: session.configDir, configDirEnv },
  })
  return { configDirEnv, cwd: session.cwd }
}

/** What a watch of a started resume reads and does. */
export interface WatchParts {
  readonly clock: Clock
  /** When the resume was started, on `clock`: a failure written before is an earlier one's. */
  readonly since: number
  /** The job's state.json, as now. */
  readonly read: () => Readonly<Record<string, unknown>> | undefined
  /** Whether the session has a member registered. */
  readonly attached: () => boolean
  /** Removes the failed job. */
  readonly remove: () => Promise<unknown>
}

/** The watch of one started resume, on its clock (spec §7.7 "退出码不可信"). */
export class ResumeWatch {
  private readonly parts: WatchParts
  private cancel: (() => void) | undefined
  private settle: ((answer: AdapterAnswer) => void) | undefined
  private unlisten: (() => void) | undefined

  constructor(parts: WatchParts) {
    this.parts = parts
  }

  /** Reads the job every second; the answer once it failed, a member registered, 20 s went by or `signal` aborted. */
  watch(signal: AbortSignal): Promise<AdapterAnswer> {
    if (signal.aborted) return Promise.resolve(true)
    return new Promise((resolve) => {
      this.settle = resolve
      const aborted = (): void => {
        this.end(true)
      }
      signal.addEventListener('abort', aborted)
      this.unlisten = () => {
        signal.removeEventListener('abort', aborted)
      }
      this.next(1)
    })
  }

  /** Reads the job for the `nth` time a second from now. */
  private next(nth: number): void {
    this.cancel = this.parts.clock.setTimeout(() => {
      void this.read(nth)
    }, WATCH_EVERY_MS)
  }

  private async read(nth: number): Promise<void> {
    if (this.parts.attached()) {
      this.end(true)
      return
    }
    const failed = failureSince(this.parts.read(), this.parts.since)
    if (failed !== undefined) {
      await this.parts.remove()
      this.end({ failed })
      return
    }
    if (nth * WATCH_EVERY_MS >= WATCH_LIMIT_MS) this.end(true)
    else this.next(nth + 1)
  }

  /** Answers, once: what comes after the first answer changes nothing. */
  private end(answer: AdapterAnswer): void {
    this.cancel?.()
    this.unlisten?.()
    const settle = this.settle
    this.settle = undefined
    settle?.(answer)
  }
}

/**
 * Why the resume failed, for the person, when `job` failed no earlier than `since`: a failure of this resume, not one
 * an earlier left (spec §7.7); with Claude Code's `detail`, when its state.json gives one. Undefined when it did not.
 */
export function failureSince(job: Readonly<Record<string, unknown>> | undefined, since: number): string | undefined {
  if (job?.['state'] !== 'failed') return undefined
  const at = job['updatedAt']
  const time = typeof at === 'string' ? Date.parse(at) : typeof at === 'number' ? at : Number.NaN
  // Not `time < since`: a time that cannot be read (NaN) is no failure of this resume either.
  if (!(time >= since)) return undefined
  const detail = job['detail']
  return typeof detail === 'string' && detail !== ''
    ? `Claude Code 没能续接这个会话：${detail}`
    : 'Claude Code 没能续接这个会话'
}
