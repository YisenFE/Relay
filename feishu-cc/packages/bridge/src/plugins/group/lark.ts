// What was said in a group, read with `lark-cli` as the person (spec §15.4): the bot itself may read no group's messages
// without `im:message.group_msg`. The command runs through the account's login shell, as `claude` does
// (claude-code/claude-run.ts), so that it is found where the person installed it.

import { inLoginShell } from '../claude-code/claude-run.ts'
import type { ClaudeExit, ClaudeRun } from '../claude-code/plugin.ts'

/** Where to read: a chat, its latest messages up to `until` (ms); or a topic, its latest messages. */
export type Place = { readonly chat: string; readonly until: number } | { readonly thread: string }

/** A message as it was read. */
export interface Said {
  readonly messageId: string
  readonly name: string
  /** Whether an app said it, a bot among them. */
  readonly app: boolean
  /** When, as `lark-cli` writes it: `2026-12-28 10:31`. */
  readonly at: string
  readonly text: string
}

/** Reads `place`: its latest messages, 50 at most, oldest first. Rejects when they cannot be read. */
export type ReadChat = (place: Place) => Promise<readonly Said[]>

/** How long a reading may take: `inbound.rewrite`, which waits for it, has 70 s with the downloads. */
export const READ_LIMIT_MS = 10_000

/** `lark-cli` run by `run` through the login shell `shell`, in `home`. */
export function larkReader(
  run: (run: ClaudeRun) => Promise<ClaudeExit>,
  { shell, home }: { readonly shell: string; readonly home: string },
): ReadChat {
  return async (place) => {
    const argv = [...inLoginShell(shell, 'lark-cli "$@"', 'lark-cli'), ...argumentsFor(place)]
    const exit = await run({ argv, cwd: home, configDir: null, timeoutMs: READ_LIMIT_MS })
    if (exit.outcome === 'timedOut') throw new Error('lark-cli took too long')
    if (exit.code !== 0) throw new Error(`lark-cli exited with ${String(exit.code)}: ${exit.stderr.slice(-500)}`)
    return messagesOf(exit.stdout)
  }
}

function argumentsFor(place: Place): string[] {
  const latest = ['--as', 'user', '--order', 'desc', '--page-size', '50', '--no-reactions']
  if ('thread' in place) return ['im', '+threads-messages-list', '--thread', place.thread, ...latest]
  return ['im', '+chat-messages-list', '--chat-id', place.chat, '--end', new Date(place.until).toISOString(), ...latest]
}

/** The messages of what `lark-cli` wrote, newest first there; a shell's startup files may have written before it. */
export function messagesOf(stdout: string): readonly Said[] {
  const { data } = fieldsOf(JSON.parse(stdout.slice(Math.max(stdout.search(/^\{/m), 0))))
  const { messages } = fieldsOf(data)
  if (!Array.isArray(messages)) throw new Error('lark-cli gave no messages')
  return messages.flatMap(saidOf).toReversed()
}

function saidOf(item: unknown): Said[] {
  const { message_id: messageId, content, create_time: at, deleted, sender } = fieldsOf(item)
  const { name, sender_type: type } = fieldsOf(sender)
  if (typeof messageId !== 'string' || typeof content !== 'string' || deleted === true) return []
  const known = typeof name === 'string' && name !== '' ? name : '（不知道是谁）'
  return [{ messageId, name: known, app: type === 'app', at: typeof at === 'string' ? at : '', text: content }]
}

function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null ? (value as Readonly<Record<string, unknown>>) : {}
}
