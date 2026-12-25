// The `bindings` service (spec §4.3): a session and its topic, one to one in both directions. The table's keys hold the
// constraint (session_id is the primary key, thread_id unique), and each write checks it first, so that it is refused
// with a reason rather than by SQLite. Unbinding takes back what nobody confirmed on the session (ticket 36, spec §4.4
// "事实变化时").

import { withdrawAll } from './changes.ts'
import { type Read, type Row, text } from './columns.ts'
import type { Binding, Thread } from './model.ts'
import { type Parts, Refused } from './parts.ts'

/** The `bindings` service as plugins call it. */
export interface BindingsService {
  get(sessionId: string): Binding | undefined
  byThread(threadId: string): Binding | undefined
  /** The binding whose topic is under the message `rootMessageId`, a header card. */
  byRoot(rootMessageId: string): Binding | undefined
  /**
   * The session's binding; when it has none, a topic is made through the port, outside any transaction, and then
   * bound in one. Calls for a session whose topic is being made share that one. Rejects with what the port threw, and
   * then nothing is bound; or when the topic the port gave is bound to another session already.
   */
  ensure(sessionId: string): Promise<Binding>
  /** Moves the topic to `sessionId` (spec §9.7); refused when that session has a topic of its own, or the topic none. */
  rebind(threadId: string, sessionId: string): Binding
  /**
   * Removes the session's binding; whether it had one. Removing one turns away every message of the session that
   * nobody confirmed, the one handed to the holder first included (spec §17 item 1).
   */
  unbind(sessionId: string): boolean
}

export class Bindings implements BindingsService {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  get(sessionId: string): Binding | undefined {
    return findBinding(this.parts, 'session_id', sessionId)
  }

  byThread(threadId: string): Binding | undefined {
    return findBinding(this.parts, 'thread_id', threadId)
  }

  byRoot(rootMessageId: string): Binding | undefined {
    return findBinding(this.parts, 'root_message_id', rootMessageId)
  }

  ensure(sessionId: string): Promise<Binding> {
    return ensureBinding(this.parts, sessionId)
  }

  rebind(threadId: string, sessionId: string): Binding {
    return this.parts.commits.run(() => rebindThread(this.parts, threadId, sessionId))
  }

  unbind(sessionId: string): boolean {
    return this.parts.commits.run(() => {
      const removed = this.parts.db.prepare('DELETE FROM bindings WHERE session_id = ?').run(sessionId).changes > 0
      if (removed) {
        this.parts.commits.raise({ hook: 'binding.changed', sessionId, binding: null })
        withdrawAll(this.parts, sessionId, 'rejected', { code: 'unbound' })
      }
      return removed
    })
  }
}

/**
 * Moves the topic `threadId` to `sessionId` (`bindings.rebind`; the core itself as a move from Feishu lands, spec §9.7
 * step 2): one `binding.changed` for the session it leaves, one for the session it goes to. Refused when that session
 * has a topic of its own, or the topic none. Call it inside a transaction.
 */
export function rebindThread(parts: Parts, threadId: string, sessionId: string): Binding {
  const current = findBinding(parts, 'thread_id', threadId)
  if (current === undefined) throw new Refused(`topic ${threadId} is bound to no session`)
  if (current.sessionId === sessionId) return current
  refuseBound(parts, sessionId)
  parts.db.prepare('UPDATE bindings SET session_id = ? WHERE thread_id = ?').run(sessionId, threadId)
  const binding: Binding = { ...current, sessionId }
  parts.commits.raise({ hook: 'binding.changed', sessionId: current.sessionId, binding: null })
  parts.commits.raise({ hook: 'binding.changed', sessionId, binding })
  return binding
}

/** The binding of `sessionId`; undefined when it has none. */
export function bindingOf(parts: Parts, sessionId: string): Binding | undefined {
  return findBinding(parts, 'session_id', sessionId)
}

/**
 * The session's binding; when it has none, a topic is made through the port, outside any transaction, and then bound
 * in one (spec §4.3 `bindings.ensure`). Calls for a session whose topic is being made share that making.
 */
export async function ensureBinding(parts: Parts, sessionId: string): Promise<Binding> {
  const known = findBinding(parts, 'session_id', sessionId)
  if (known !== undefined) return known
  const making = parts.topics.get(sessionId) ?? makeTopic(parts, sessionId)
  parts.topics.set(sessionId, making)
  try {
    return await making
  } finally {
    parts.topics.delete(sessionId)
  }
}

async function makeTopic(parts: Parts, sessionId: string): Promise<Binding> {
  const thread = await parts.threads.create(sessionId)
  return parts.commits.run(() => bind(parts, sessionId, thread))
}

function bind(parts: Parts, sessionId: string, thread: Thread): Binding {
  refuseBound(parts, sessionId)
  const holder = findBinding(parts, 'thread_id', thread.threadId)
  if (holder !== undefined)
    throw new Refused(`topic ${thread.threadId} is bound to session ${holder.sessionId} already`)
  parts.db
    .prepare('INSERT INTO bindings (session_id, chat_id, root_message_id, thread_id) VALUES (?, ?, ?, ?)')
    .run(sessionId, thread.chatId, thread.rootMessageId, thread.threadId)
  const binding: Binding = { sessionId, ...thread }
  parts.commits.raise({ hook: 'binding.changed', sessionId, binding })
  return binding
}

/** The binding whose `column` is `value`: a session, a topic, or the one message a topic is under. */
function findBinding(
  parts: Parts,
  column: 'session_id' | 'thread_id' | 'root_message_id',
  value: string,
): Binding | undefined {
  const row = parts.db.prepare(`SELECT * FROM bindings WHERE ${column} = ?`).get(value)
  return row === undefined ? undefined : readBinding(row)
}

/** Refuses when `sessionId` is bound to a topic already. */
function refuseBound(parts: Parts, sessionId: string): void {
  const known = findBinding(parts, 'session_id', sessionId)
  if (known !== undefined) throw new Refused(`session ${sessionId} is bound to topic ${known.threadId} already`)
}

function readBinding(row: Row): Binding {
  const r: Read = { table: 'bindings', row }
  return {
    sessionId: text(r, 'session_id'),
    chatId: text(r, 'chat_id'),
    rootMessageId: text(r, 'root_message_id'),
    threadId: text(r, 'thread_id'),
  }
}
