// The commands as the protocol carries them and as the core keeps them (protocol rules 4 to 8; spec §7.2 "先确认、后执行"):
// what the core may list turned into the protocol's commands, and the protocol's results and `unfinished` turned into
// the core's. The adapter's own commands, the aborts, are told apart by their id's prefix and never reach `delivery`
// (spec §7.5 "适配插件里的 `abort`", ticket 28): every endpoint that takes a command id asks `isAbort` first.

import { type Command, type CommandResult, type Unfinished } from '@feishu-cc/mod/protocol'
import type { Listed, Result, UnfinishedCommand } from '../../host/contract.ts'
import { slashCommand } from './classify.ts'

/** The prefix of an abort's id, an id of the adapter's own: `abort:<uuid>` (spec §7.5, ticket 28). */
export const ABORT_PREFIX = 'abort:'

/** Whether `id` names one of the adapter's aborts, not an attempt at a message the core keeps. */
export function isAbort(id: string): boolean {
  return id.startsWith(ABORT_PREFIX)
}

/** A command the core may list, as a poll's answer carries it: a slash command by its name and arguments. */
export function commandOf(listed: Listed): Command {
  if (listed.kind !== 'slash') return { kind: 'submit', id: listed.id, text: listed.text }
  const { name, args } = slashCommand(listed.text)
  return { kind: 'slash', id: listed.id, name, args }
}

/**
 * A result of a message's command as the core takes it (`delivery.report`); undefined for `aborted` and `stale`, which
 * only an abort reports and the core has no state for (spec §4.2 "不在核心表里的").
 */
export function resultOf(result: CommandResult): Result | undefined {
  // The protocol's readers leave an optional field that is absent out, so a `ran` with no text has no `text` key, as
  // the core's type has it.
  return result.outcome === 'aborted' || result.outcome === 'stale' ? undefined : result
}

/** A registration's `unfinished`, the aborts left out, as `delivery.reconcile` takes it (protocol rule 7). */
export function unfinishedOf(unfinished: readonly Unfinished[]): UnfinishedCommand[] {
  const taken: UnfinishedCommand[] = []
  for (const item of unfinished) {
    if (isAbort(item.id)) continue
    const result = item.phase === 'finished' ? resultOf(item.result) : undefined
    taken.push(result === undefined ? { id: item.id } : { id: item.id, result })
  }
  return taken
}
