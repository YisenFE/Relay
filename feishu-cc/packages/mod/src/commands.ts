// Running the bridge's commands: confirm each with `start`, run it in Claude Code, report its result with `done`
// (protocol rules 5 to 8). Commands run beside the poll loop, never in it, in two lanes (ledger.ts Lane): the loop
// keeps polling while a slash command runs, and an abort that arrives meanwhile runs at once.

import type { BridgeClient } from './client.ts'
import { type Host, submitResult } from './host.ts'
import { type Claim, Ledger, laneOf, type Task, type Unreported } from './ledger.ts'
import { messageOf } from './message.ts'
import type { Activity, CommandResult, Delivered, StartResponse, Unfinished } from './protocol.ts'
import { Rest } from './rest.ts'

export interface CommandsPorts {
  readonly host: Host
  readonly client: BridgeClient
  readonly instanceId: string
  /** The session the process is on now. */
  sessionId(): string
  /** The main loop's running turn, as turn.start told it. */
  turnId(): string | undefined
  /** Whether the bridge has this instance on the session: only then is a command asked about. */
  accepting(): boolean
  /** How long a retry of a request the bridge did not answer waits now. */
  retryDelay(): number
}

/**
 * How long a dialog has to stand open before it is the command's that runs: Claude Code says "dialog open" for a
 * moment as it asks its hooks about a switch of the model, 0.3 s (measured, 2.1.358), and none ever shows.
 */
export const DIALOG_MS = 3000

/** The slash command running in the session lane, and how to end its wait when it opens a dialog. */
interface Running {
  readonly dialogOpened: () => void
}

export class Commands {
  private readonly ports: CommandsPorts
  private readonly ledger = new Ledger()
  private readonly rest: Rest
  /** What the session did last: nothing. */
  private isIdle: boolean
  /** The results whose `done` is on its way: each goes once at a time, and none waits for another. */
  private readonly reporting = new Set<string>()
  /** The session lane is draining; a pump meanwhile asks it to look again before it stops. */
  private draining: boolean
  private drainAgain: boolean
  /** A retry of the requests the bridge did not answer is waiting on the clock. */
  private retrying: boolean
  private slash: Running | undefined
  /** The dialog open in the terminal, one object for each; undefined while none is. */
  private dialog: object | undefined
  /**
   * The session Claude Code said it has none bound for: no command is taken there until a turn runs in it (it was not
   * mounted yet) or the process moves to another session. Measured only as the process exits.
   */
  private unboundIn: string | undefined

  constructor(ports: CommandsPorts) {
    this.draining = false
    this.drainAgain = false
    this.retrying = false
    this.isIdle = false
    this.dialog = undefined
    this.ports = ports
    this.rest = new Rest(
      (ms, then) => {
        ports.host.after(ms, then)
      },
      () => {
        this.pump()
      },
    )
  }

  /** A poll goes out; its number, for `offer`. */
  polling(): number {
    return this.ledger.polling()
  }

  /**
   * Takes the commands of the answer to poll `poll`, given on `sessionId`; whether any was new. A command it cannot read
   * is answered.
   */
  offer(sessionId: string, commands: readonly Delivered[], poll: number): boolean {
    return this.ledger.offer(sessionId, commands.flatMap(taskOf), poll)
  }

  held(): string[] {
    return this.ledger.held()
  }

  running(): string[] {
    return this.ledger.runningIds()
  }

  unfinished(): Unfinished[] {
    return this.ledger.unfinished()
  }

  /** A registration was answered: the bridge has every result it listed. */
  registered(listed: readonly Unfinished[]): void {
    this.ledger.registered(listed)
  }

  dropHeld(): void {
    this.ledger.dropHeld()
  }

  /**
   * What the session does now. Unless it waits on the person, the session lane goes on. A dialog that stays open while a slash command runs
   * (DIALOG_MS) is that command's: it finishes in the terminal, so it is reported `dialog` and the lane is free for the next command, which
   * waits until it is closed (measured: `/resume` without arguments opens one, and its call returns only
   * when the person closes it, after which commands queued behind it run).
   */
  activityChanged(activity: Activity): void {
    if (activity.status === 'busy') this.unboundIn = undefined
    if (activity.status !== 'waiting' || activity.waitingFor !== 'dialog open') this.dialog = undefined
    else if (this.dialog === undefined) this.awaitDialog()
    // From idle to busy, a turn begins.
    if (activity.status === 'idle' || this.isIdle) this.rest.over()
    this.isIdle = activity.status === 'idle'
    if (activity.status !== 'waiting') this.pump()
  }

  /** A turn of the conversation begins, or a prompt went in that will have one. */
  turnBegins(): void {
    this.rest.over()
  }

  /** The process went to another session. */
  sessionMoved(): void {
    this.rest.moved()
  }

  /** The conversation's turn ended: a slash command may soon run, though a background agent keeps the session busy. */
  turnEnded(): void {
    this.rest.turnEnded()
  }

  /** Takes the dialog that opened now for the running command's, unless it closes or the command ends within DIALOG_MS. */
  private awaitDialog(): void {
    const dialog = {}
    this.dialog = dialog
    const { slash } = this
    if (slash === undefined) return
    this.ports.host.after(DIALOG_MS, () => {
      if (this.dialog === dialog && this.slash === slash) slash.dialogOpened()
    })
  }

  /**
   * Hands out what may run now: every immediate command at once, and the session lane its next, in turn. A command whose
   * start got no answer is asked about again whatever this instance's role now: the bridge answers `void` unless it
   * may run (protocol rule 5).
   */
  pump(): void {
    for (const claim of this.ledger.claimImmediate(this.taking())) void this.run(claim)
    if (this.draining) this.drainAgain = true
    else void this.drainSession()
  }

  /**
   * Reports every result the bridge has not taken, each on its own and beside the loop: a `done` the bridge is slow to
   * answer holds up no poll and no other report. One that gets no answer is sent again after the backoff, or handed
   * over in the next registration.
   */
  private reportFinished(): void {
    for (const item of this.ledger.unreported()) if (!this.reporting.has(item.id)) void this.report(item)
  }

  private async report({ sessionId, id, result }: Unreported): Promise<void> {
    this.reporting.add(id)
    try {
      await this.ports.client.done(sessionId, id, { instanceId: this.ports.instanceId, result })
      this.ledger.reported(id)
    } catch (error) {
      this.ports.host.debug(`the result of ${id} waits for the bridge: ${messageOf(error)}`)
      this.retryLater()
    } finally {
      this.reporting.delete(id)
    }
  }

  /**
   * One command after another, as each may run (Lane). A confirmation that got no answer stops the lane until the
   * retry; a pump that came meanwhile has the lane look once more when it stops for another reason.
   */
  private async drainSession(): Promise<void> {
    this.draining = true
    try {
      while (await this.drainedOne()) {
        // On to the next command, or a pump came while the lane looked: what it brought is looked at too.
      }
    } catch (error) {
      this.ports.host.debug(`the session lane stopped: ${messageOf(error)}`)
      this.retryLater()
    } finally {
      this.draining = false
    }
  }

  private lookAgain(): boolean {
    const again = this.drainAgain
    this.drainAgain = false
    return again
  }

  /**
   * Runs the next command the session may take now. Whether the lane goes on: it stops on a confirmation that got no
   * answer, and when nothing may run unless a pump came meanwhile.
   */
  private async drainedOne(): Promise<boolean> {
    const activity = await this.ports.host.activity()
    const claim = this.ledger.claimNext(activity, this.rest.resting, this.taking())
    return claim === undefined ? this.lookAgain() : this.run(claim)
  }

  /**
   * Confirm, run, report. A confirmation or a report whose answer is lost is sent again shortly, whatever the loop is
   * doing. A command for a session the process has since left is not run there. Resolves whether the bridge answered
   * the confirmation, once the command ran; but for a submit, which may take long to enter, at once: Claude Code keeps
   * the order of those that wait to.
   */
  private async run(claim: Claim): Promise<boolean> {
    const { task } = claim
    const answer = await this.confirm(claim)
    if (answer === undefined) return false
    if (answer.decision === 'void') {
      // The session lane keeps the place of a new attempt that is to come to this instance: one taking commands.
      const keep = laneOf(task) === 'session' && this.taking()
      this.ledger.voided(task.id, keep ? answer.again : undefined)
      return true
    }
    this.ledger.running(task.id)
    const ran = this.ran(claim)
    if (task.kind === 'submit') void ran.then(this.pump.bind(this))
    else await ran
    return true
  }

  private async ran({ sessionId, task }: Claim): Promise<void> {
    const result = sessionId === this.ports.sessionId() ? await this.execute(task) : { outcome: 'sessionLeft' as const }
    // It ran with no turn beside it, so none runs now but one it opened: told of already, or in a moment.
    if (task.kind === 'slash' && this.ports.turnId() === undefined) this.rest.turnEnded()
    if (task.kind === 'submit' && result.outcome === 'accepted') this.rest.over()
    this.ledger.finished(task.id, result)
    this.reportFinished()
  }

  /** The bridge's answer, or undefined when no answer came: the command is asked about again shortly. */
  private async confirm({ sessionId, task }: Claim): Promise<StartResponse | undefined> {
    try {
      return await this.ports.client.start(sessionId, task.id, { instanceId: this.ports.instanceId })
    } catch (error) {
      this.ports.host.debug(`the start of ${task.id} got no answer: ${messageOf(error)}`)
      this.ports.host.after(this.ledger.unanswered(task.id), () => {
        this.ledger.due(task.id)
        this.pump()
      })
      return undefined
    }
  }

  /** Once, after the loop's current backoff; a registration that goes out first hands the results over instead. */
  private retryLater(): void {
    if (this.retrying) return
    this.retrying = true
    this.ports.host.after(this.ports.retryDelay(), () => {
      this.retrying = false
      this.retried()
    })
  }

  /**
   * Results go to the bridge whether or not this instance holds the session (protocol rule 10), and so do the starts
   * that got no answer; new commands only while it holds the session (pump).
   */
  private retried(): void {
    this.reportFinished()
    this.pump()
  }

  /** Whether a command may be taken now: the bridge has this instance on the session, and Claude Code still has it. */
  private taking(): boolean {
    return this.ports.accepting() && this.unboundIn !== this.ports.sessionId()
  }

  /**
   * Claude Code refuses a call with "not available in this mode" once no session is bound in the process (measured as
   * the process exits: "$.prompt.submit is not available in this mode: no session is bound in this process"). Nothing
   * ran then: the command is left to whoever holds the session next (`sessionLeft`, protocol rule 6), not reported
   * failed, and this instance takes no more commands there until a turn runs in it.
   */
  private async execute(task: Task): Promise<CommandResult> {
    try {
      return await this.dispatch(task)
    } catch (error) {
      this.ports.host.debug(`${task.kind} ${task.id} failed: ${messageOf(error)}`)
      if (!messageOf(error).includes(NOT_AVAILABLE)) return { outcome: 'failed', error: messageOf(error) }
      this.unboundIn = this.ports.sessionId()
      return { outcome: 'sessionLeft' }
    }
  }

  private async dispatch(task: Task): Promise<CommandResult> {
    switch (task.kind) {
      case 'submit':
        return submitResult(await this.ports.host.submit(task.text))
      case 'slash':
        return this.runSlash(task.name, task.args)
      case 'abort':
        return this.abort(task.turnId)
      case 'unreadable':
        return { outcome: 'unsupported', reason: task.reason }
    }
  }

  /** The command's output, or `dialog` once it opened a dialog that stays; its later end is not reported then. */
  private async runSlash(name: string, args: string): Promise<CommandResult> {
    const dialog = new Promise<CommandResult>((resolve) => {
      this.slash = {
        dialogOpened: () => {
          resolve({ outcome: 'dialog' })
        },
      }
    })
    // One that opened as the bridge was asked whether the command may run is said to be open once only.
    if (this.dialog !== undefined) this.awaitDialog()
    try {
      const ran = this.ports.host.runCommand(name, args).then(ranResult)
      const result = await Promise.race([ran, dialog])
      if (result.outcome === 'dialog') void this.lateEnd(name, ran)
      return result
    } finally {
      this.slash = undefined
    }
  }

  private async lateEnd(name: string, ran: Promise<CommandResult>): Promise<void> {
    try {
      await ran
      this.ports.host.debug(`/${name} ended in the terminal`)
    } catch (error) {
      this.ports.host.debug(`/${name} ended in the terminal: ${messageOf(error)}`)
    }
  }

  /**
   * Only the turn the bridge means: by now it may have ended and the next begun. Claude Code refuses the abort only
   * when the turn it names is not running (measured: "no turn is running", "<id> is not the running turn"), which can
   * happen after the check above, since its turn.complete reaches the mod later: that is stale too.
   */
  private async abort(turnId: string): Promise<CommandResult> {
    if (this.ports.turnId() !== turnId) return { outcome: 'stale' }
    try {
      await this.ports.host.abortTurn(turnId)
      return { outcome: 'aborted' }
    } catch (error) {
      this.ports.host.debug(`abort of ${turnId}: ${messageOf(error)}`)
      return { outcome: 'stale' }
    }
  }
}

/** What runs for a delivered command: the command, or an answer that this mod cannot read it; one without an id, nothing. */
function taskOf(item: Delivered): Task[] {
  if (item.ok) return [item.command]
  return item.id === undefined ? [] : [{ kind: 'unreadable', id: item.id, reason: item.reason }]
}

/**
 * How Claude Code words a call it cannot take because no session is bound in the process (Commands.execute); the
 * end-to-end check fails if the Claude Code it runs no longer has these words.
 */
export const NOT_AVAILABLE = 'is not available in this mode: no session is bound'

function ranResult(text: string | undefined): CommandResult {
  return text === undefined ? { outcome: 'ran' } : { outcome: 'ran', text }
}
