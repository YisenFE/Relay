// The status summary's recent problems (spec §18, "最近的问题"), and host notices (spec §18, "宿主提示"): what the host
// tells the user, such as a state store it rebuilt or a configuration key it ignored. A host notice goes to the log, to
// the recent problems, and to the plugins as host.notice; the notices raised before the plugins are installed (and
// checked after loading) are held and sent once they are, and none is sent again to a plugin installed later (spec
// §5.4 `host.notice`). A problem that is no notice, such as a call the dispatch queue saw refused, goes to the log and
// the recent problems only. What the kernel reports to onError joins the recent problems too (the fault boundary,
// ticket 31), logged by the boundary itself.

import type { Clock } from './clock.ts'
import type { Log } from './log.ts'

/** How many recent problems the status summary keeps. */
export const RECENT_PROBLEMS = 20

/** One entry of the status summary's recent problems. */
export interface Problem {
  /** ISO 8601, UTC. */
  readonly time: string
  readonly event: string
  /** What happened and what it means, in words the user reads. */
  readonly message: string
}

export class Problems {
  private readonly log: Log
  private readonly clock: Clock
  /** Oldest first, at most RECENT_PROBLEMS. */
  private readonly list: Problem[]
  /** Sends a host notice to the plugins once they are installed; until then it holds it. */
  private broadcast: (notice: Problem) => void
  /** The notices raised before the plugins were installed, oldest first. */
  private readonly held: Problem[]

  constructor(log: Log, clock: Clock) {
    this.log = log
    this.clock = clock
    this.list = []
    this.held = []
    this.broadcast = (notice) => {
      this.held.push(notice)
    }
  }

  /**
   * Raises a host notice: a warning in the log, with `detail`, an entry of the recent problems, and host.notice to the
   * plugins, held until they are installed.
   */
  notice(event: string, message: string, detail: Readonly<Record<string, unknown>> = {}): void {
    this.broadcast(this.record(event, message, detail))
  }

  /** Records a problem that is no host notice: a warning in the log, with `detail`, and an entry of the recent problems. */
  record(event: string, message: string, detail: Readonly<Record<string, unknown>> = {}): Problem {
    this.log.write('warn', event, { detail: { message, ...detail } })
    return this.remember(event, message)
  }

  /** Adds an entry to the recent problems, and nothing else: the caller logs it as it needs. */
  remember(event: string, message: string): Problem {
    const problem = { time: new Date(this.clock.now()).toISOString(), event, message }
    this.list.push(problem)
    this.list.splice(0, this.list.length - RECENT_PROBLEMS)
    return problem
  }

  /**
   * The plugins are installed and checked: every notice held until now goes to `broadcast`, oldest first, and every
   * later one as it is raised. Called once, when the start's reload has run.
   */
  release(broadcast: (notice: Problem) => void): void {
    this.broadcast = broadcast
    for (const problem of this.held) broadcast(problem)
  }

  /** The recent problems, oldest first. */
  recent(): readonly Problem[] {
    return [...this.list]
  }
}
