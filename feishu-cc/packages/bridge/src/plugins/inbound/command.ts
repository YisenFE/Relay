// What a slash command did, read back from the transcript (spec §11.4): Claude Code's own answer to the mod says nothing
// for a command such as `/effort`, whose words only the transcript has, nor that a skill's command opened a turn.

import type { Clock, Inbound, Json, SessionsService, SessionUpdate } from '../../host/contract.ts'

/** What became of a slash command: a turn of its own, whose cards tell the rest; or what it printed, if anything. */
export type Became = { readonly turn: true } | { readonly turn: false; readonly printed: string }

/** How long the transcript may take to have the command, and how often it is read for it. */
const WAIT_MS = 500
const READS = 3

/** How far Feishu's clock, which says when the command was sent, may be ahead of this machine's. */
const SKEW_MS = 5000

/** Whether the command ran without Claude Code giving any words of it. */
function ranSilently({ result }: Inbound): boolean {
  return result?.outcome === 'ran' && (result.text ?? '').trim() === ''
}

/** What became of the slash command `row`: what the transcript says, asked only when its own result has no words. */
export async function became(row: Inbound, sessions: SessionsService, clock: Clock): Promise<Became> {
  if (!ranSilently(row)) return { turn: false, printed: '' }
  for (let read = 1; ; read += 1) {
    const history = await sessions.history(row.sessionId ?? '', null)
    const found = history === undefined ? undefined : foundIn(history.updates, row)
    if (found !== undefined) return found
    if (history === undefined || read === READS) return { turn: false, printed: '' }
    await new Promise<void>((resolve) => {
      clock.setTimeout(resolve, WAIT_MS)
    })
  }
}

function foundIn(updates: readonly SessionUpdate[], { text, createTime }: Inbound): Became | undefined {
  const typed = oneLine(text)
  const at = updates.findLast(
    ({ kind, content }) =>
      STARTS.has(kind) && oneLine(textOf(content)) === typed && isSince(content, createTime - SKEW_MS),
  )
  if (at === undefined) return undefined
  if (at.kind === 'message_chunk') return { turn: true }
  const printed = updates.find(({ kind, promptId }) => kind === 'command_output' && promptId === at.promptId)
  return { turn: false, printed: printed === undefined ? '' : textOf(printed.content) }
}

/** The updates a command shows as: one Claude Code ran by itself, or the input of the turn it opened. */
const STARTS: ReadonlySet<string> = new Set(['command', 'message_chunk'])

/** Whether it was written after `time`, or does not say: the same command may have been run before. */
function isSince(content: Json, time: number): boolean {
  const { at } = content as { readonly at?: number | null }
  return (at ?? time) >= time
}

function textOf(content: Json): string {
  const { text = '' } = content as { readonly text?: string }
  return text
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}
