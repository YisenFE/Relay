// Commands the terminal has not finished (protocol rule 15; spec §4.4 "M6 加的行" "终端还没执行完上一条", §7.2 "先确认、
// 后执行" item 10): the plugin times each command from the moment it answered its `execute`, or, when that moment is not
// in this generation's memory (after a restart), from the first poll that lists it in `running`. Past a minute for a
// message, or five for a slash command (which may run for minutes, as /compact does; the two are Claude Code's, so
// they are the adapter's), while the latest poll of the instance that runs it still lists it in `running`, the core is
// told (`delivery.stuck`), which raises `inbound.stuck` once for each command. Judged when its time comes and as each
// poll arrives, so a command a poll lists only later is told then. Its kind, and whether it still waits on the
// terminal, come from the core's queue: a command that is no longer its message's current attempt in `submitting`
// (reported, unknown, queued again) is forgotten, and so is one no poll said runs by its last limit (five minutes), which
// a poll that lists it later times anew from then. A message is not timed while a turn runs, which it waits for in
// Claude Code. The timers stop with the generation (its dispose()).

import { commandId as idOf, delivery, type Inbound } from '../../host/contract.ts'
import type { Generation } from './generation.ts'

/** How long a message may run in the terminal before the person is told it has not finished (rule 15). */
export const SUBMIT_STUCK_MS = 60_000

/** How long a slash command may run before the person is told (rule 15: a few minutes). */
export const SLASH_STUCK_MS = 300_000

/** A command being timed. */
interface Timed {
  readonly sessionId: string
  /** The instance that runs it, whose polls say whether it still does. */
  readonly instanceId: string
  readonly since: number
  /** Cancels its timers. */
  readonly cancel: () => void
}

/** The commands one generation times, by id, and what each instance's latest poll said it runs. */
export class Stuck {
  private readonly generation: Generation
  private readonly timed = new Map<string, Timed>()
  private readonly running = new Map<string, ReadonlySet<string>>()

  constructor(generation: Generation) {
    this.generation = generation
  }

  /** The instance was answered `execute` for the command on the session: timed from now. */
  executed(sessionId: string, instanceId: string, commandId: string): void {
    this.time(sessionId, instanceId, commandId)
  }

  /**
   * A poll of the instance arrived, saying what it runs: each command in it timed from now unless it is already, and
   * judged.
   */
  polled(sessionId: string, instanceId: string, running: readonly string[]): void {
    this.running.set(instanceId, new Set(running))
    for (const commandId of running)
      this.judge(commandId, this.timed.get(commandId) ?? this.time(sessionId, instanceId, commandId))
  }

  /** The instance is gone: what its polls said it runs goes. */
  gone(instanceId: string): void {
    this.running.delete(instanceId)
  }

  /** Every timer stops: the generation is disposed. */
  stop(): void {
    for (const { cancel } of this.timed.values()) cancel()
  }

  /** Times the command from now, judged again at each limit: how it is timed. */
  private time(sessionId: string, instanceId: string, commandId: string): Timed {
    const { clock } = this.generation.parts
    const cancels: (() => void)[] = []
    const timed: Timed = {
      sessionId,
      instanceId,
      since: clock.now(),
      cancel: () => {
        for (const each of cancels) each()
      },
    }
    for (const ms of [SUBMIT_STUCK_MS, SLASH_STUCK_MS])
      cancels.push(
        clock.setTimeout(() => {
          this.judge(commandId, timed)
        }, ms),
      )
    this.timed.set(commandId, timed)
    return timed
  }

  /**
   * Tells the core the command is stuck when it has run past its kind's limit and its instance's latest poll lists it
   * running; forgets it once told, and once it no longer waits on the terminal.
   */
  private judge(commandId: string, timed: Timed): void {
    const { ctx, clock } = this.generation.parts
    const row = ctx
      .use(delivery)
      .queue(timed.sessionId)
      .find((each) => isAttempt(each, commandId))
    if (row === undefined) {
      this.forget(commandId, timed)
      return
    }
    // It waits for the turn running to take it, however long: timed anew from the first poll after that ends.
    if (row.kind === 'prompt' && this.generation.events.running(timed.sessionId) !== undefined) {
      this.forget(commandId, timed)
      return
    }
    const elapsed = clock.now() - timed.since
    if (elapsed < (row.kind === 'slash' ? SLASH_STUCK_MS : SUBMIT_STUCK_MS)) return
    if (this.running.get(timed.instanceId)?.has(commandId) !== true) {
      // Past the last limit no timer judges it again: a poll that lists it later times it anew.
      if (elapsed >= SLASH_STUCK_MS) this.forget(commandId, timed)
      return
    }
    ctx.use(delivery).stuck(commandId, elapsed)
    this.forget(commandId, timed)
  }

  private forget(commandId: string, timed: Timed): void {
    timed.cancel()
    this.timed.delete(commandId)
  }
}

/**
 * Whether the row is the message whose current attempt `commandId` names (protocol rule 8). In the session's queue that
 * is one confirmed with no result yet, `submitting`: a message queued again is a new attempt.
 */
function isAttempt(row: Inbound, commandId: string): boolean {
  return idOf(row.key, row.attempt) === commandId
}
