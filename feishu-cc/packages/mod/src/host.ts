// What the instance needs from Claude Code, as one interface: src/hooks.ts builds it from `$`, tests give a fake, so
// everything that decides runs, and is tested, in Node.

import type { Activity, CommandResult, Figures } from './protocol.ts'

/**
 * What the mod keeps for the process on the session it is on. Kept by Claude Code (`$.state`), it outlasts a reload of
 * the mod and the mod turned off and on again, and is gone once the process moves to another session; another process
 * on the same session keeps its own (measured). The session and the pid are kept with it, so that a value that is not
 * this process's on this session is not taken for one. types/contract.d.ts declares the same shape to Claude Code.
 */
export interface Kept {
  readonly sessionId: string
  readonly pid: number
  /** When the person last used the process on the session, in ms since the epoch (protocol rule 2). */
  readonly usedAt: number
  /** How many uses the mod has counted in the process (protocol rule 2). */
  readonly useSeq: number
  /** The newest load of the mod in the process (protocol rule 16). */
  readonly loadSeq: number
  /** The wall clock at the latest use, while the bridge has not adopted it (protocol rule 2). */
  readonly observedAt?: number
}

export type SubmitOutcome = { readonly entered: true } | { readonly entered: false; readonly reason: string }

/** What Claude Code counts of the session, without what the instance knows: its version, and when it was read. */
export type Measured = Omit<Figures, 'at' | 'version'>

export interface Host {
  /** Calls `fn` once after `ms`: the instance's only way to wait, since a hooks module has no timers. */
  after(ms: number, fn: () => void): void
  /** The time, in ms since the epoch. */
  now(): number
  /**
   * Shows `text` under the prompt: whether the session is `takenOver`, with the link of its topic, or, with both left
   * out, what went wrong.
   */
  status(text: string, takenOver?: boolean, topicUrl?: string): void
  /** A line in Claude Code's debug log, for what went wrong where nobody sees it otherwise. */
  debug(text: string): void
  /** What the session is doing now, read fresh: whether a command may start is decided on it. */
  activity(): Promise<Activity>
  /**
   * Enters `text` as the person's own prompt, as their Enter would: at once with no turn running; else in that turn once
   * the tool calls under way end, or as the next turn when it calls none. Resolves as it entered.
   */
  submit(text: string): Promise<SubmitOutcome>
  /** Runs `/name args`; resolves the command's output text, if it printed any. */
  runCommand(name: string, args: string): Promise<string | undefined>
  abortTurn(turnId: string): Promise<void>
  /** The session the process is on now, read fresh; undefined when it cannot be read. */
  sessionId(): Promise<string | undefined>
  /** The transcript file of the session the process is on now, read fresh. */
  transcriptPath(): Promise<string>
  /** What Claude Code counts of the session the process is on, read fresh; undefined when it cannot be read. */
  measured(): Promise<Measured | undefined>
  /** What is kept for the process on its session now; undefined when nothing is, or it cannot be read. */
  kept(): Promise<Kept | undefined>
  /** Keeps `value` for the process on its session now; rejects when Claude Code does not keep it. */
  keep(value: Kept): Promise<void>
}

/** What a submit came to, as the bridge is told. */
export function submitResult(outcome: SubmitOutcome): CommandResult {
  return outcome.entered ? { outcome: 'accepted' } : { outcome: 'dropped', reason: outcome.reason }
}
