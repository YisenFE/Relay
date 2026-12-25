// The state store's migrations (spec §4.2): migration N (from 0) takes the store from version N to N + 1. Each table
// of §4.2 comes in as a new migration with the first ticket that uses it (plugin_kv with ticket 28; sessions, bindings,
// takeover and inbound with 33; sync_cursor, questions and cards with 39), and so does a column a later ticket needs
// (inbound.settled_at with 35; sessions.forgotten_at and sessions.reported with 36; sessions.holding,
// sessions.holding_since and inbound.requeued with M6's 17; inbound.move with M6's 18). Each is a named top-level function
// this list only refers to, so that the quality tools measure it (CONTRIBUTING.md, "What the tools must see"). A
// migration once released is never edited: a change is a new migration.

import type { DatabaseSync } from 'node:sqlite'
import type { Migration } from './store.ts'

/**
 * Version 1: the plugin store (spec §4.2 `plugin_kv`). One row per plugin and key; the value is JSON text the core
 * never reads, and `updated_at` is milliseconds since the epoch on the injected clock.
 */
export function createPluginKv(db: DatabaseSync): void {
  db.exec(`CREATE TABLE plugin_kv (
    plugin TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (plugin, key)
  ) STRICT, WITHOUT ROWID`)
}

/** The statements of version 2; once released, never edited. */
const CORE_TABLES = `CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  config_dir TEXT NOT NULL,
  cwd TEXT NOT NULL,
  transcript_path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('terminal', 'bg')),
  liveness TEXT CHECK (liveness IN ('attached', 'blocked', 'detached')),
  detached_since INTEGER,
  state TEXT CHECK (state IN ('busy', 'waiting', 'idle')),
  waiting_for TEXT,
  prompt_id TEXT,
  capabilities TEXT NOT NULL,
  name TEXT,
  last_seen INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE bindings (
  session_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  root_message_id TEXT NOT NULL,
  thread_id TEXT NOT NULL UNIQUE
) STRICT, WITHOUT ROWID;
CREATE TABLE takeover (
  session_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  since INTEGER NOT NULL,
  source TEXT NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE inbound (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('prompt', 'slash', 'chat_command')),
  session_id TEXT,
  thread_id TEXT,
  path TEXT NOT NULL CHECK (path IN ('live', 'catchup', 'pick', 'new', 'watch')),
  state TEXT NOT NULL CHECK (state IN (
    'received', 'awaiting_pick', 'queued', 'sent', 'submitting', 'delivered',
    'dropped', 'failed', 'unknown', 'rejected', 'discarded', 'handled'
  )),
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  confirmed_by TEXT,
  result TEXT,
  reason TEXT,
  notice_card TEXT,
  origin_card TEXT,
  spawn TEXT,
  waiting_since INTEGER,
  waiting_for TEXT,
  create_time INTEGER NOT NULL,
  text TEXT NOT NULL,
  send_text TEXT,
  attachments TEXT NOT NULL DEFAULT '[]'
) STRICT, WITHOUT ROWID;
CREATE INDEX inbound_queue ON inbound (session_id, state, create_time, key)`

/**
 * Version 2: the core's tables of ticket 33 (spec §4.2): `sessions`, `bindings` (a session and a topic one to one,
 * both ways), `takeover` and `inbound`. Each enumerated column lists every value of spec §4.4 and §4.2, those later
 * tickets reach included, since SQLite cannot change a CHECK in place; they are written out here rather than taken
 * from src/core/model.ts, so that a later change there cannot change what this migration made. Times are ms on the
 * injected clock; lists and structured values are JSON text.
 */
export function createCoreTables(db: DatabaseSync): void {
  db.exec(CORE_TABLES)
}

/** The statements of version 3; once released, never edited. */
const SETTLED_AT = `ALTER TABLE inbound ADD COLUMN settled_at INTEGER;
UPDATE inbound SET settled_at = create_time
  WHERE state NOT IN ('received', 'awaiting_pick', 'queued', 'sent', 'submitting')`

/**
 * Version 3 (ticket 35): when each `inbound` row settled, in ms on the injected clock, null while it is open, so that
 * a settled row is deleted 7 days after it settled (spec §4.2 `inbound`). A row settled before this version takes its
 * create_time, the earliest it can have settled.
 */
export function addSettledAt(db: DatabaseSync): void {
  db.exec(SETTLED_AT)
}

/** The statements of version 4; once released, never edited. */
const FORGOTTEN_REPORTED = `ALTER TABLE sessions ADD COLUMN forgotten_at INTEGER;
ALTER TABLE sessions ADD COLUMN reported INTEGER NOT NULL DEFAULT 0 CHECK (reported IN (0, 1))`

/**
 * Version 4 (ticket 36): when each session was forgotten (spec §9.6), in ms on the injected clock, null while it is
 * not; and whether its agent adapter has reported its liveness since the bridge started (spec §4.4 "适配插件不在或还没
 * 报上会话时"), 0 or 1, cleared at every start. A session of an older store is not forgotten and not reported.
 */
export function addForgottenReported(db: DatabaseSync): void {
  db.exec(FORGOTTEN_REPORTED)
}

/** The statements of version 5; once released, never edited. */
const OUTPUT_TABLES = `CREATE TABLE sync_cursor (
  session_id TEXT PRIMARY KEY,
  last_uuid TEXT NOT NULL,
  open_card_id TEXT,
  synced_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE questions (
  question_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  tool_use_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('choice', 'plan', 'notice')),
  card_message_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('open', 'answered', 'expired')),
  payload TEXT NOT NULL,
  answer TEXT,
  opened_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE UNIQUE INDEX questions_open_per_tool_use ON questions (session_id, tool_use_id) WHERE status = 'open';
CREATE INDEX questions_by_session ON questions (session_id, status, opened_at, question_id);
CREATE TABLE cards (
  message_id TEXT PRIMARY KEY,
  session_id TEXT,
  prompt_id TEXT,
  role TEXT NOT NULL,
  state TEXT NOT NULL,
  open INTEGER NOT NULL CHECK (open IN (0, 1)),
  recorded_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX cards_by_session ON cards (session_id, recorded_at, message_id)`

/**
 * Version 5 (ticket 39): the tables of the sync, questions and cards services (spec §4.2 `sync_cursor`, `questions`,
 * `cards`). Only the closed lists get a CHECK (a question's kind and status, a card's `open`); a card's role and state
 * are the writing plugins' words, which later milestones add to, and SQLite cannot change a CHECK in place. A tool
 * call has at most one open question, held by a partial unique index besides the action's own check; a question with
 * no tool call (`tool_use_id` null) is not held by it. A card's session is the one it belongs to, wherever it was sent;
 * null for a card of no one session. Times are ms on the injected clock; a question's payload and answer are JSON text
 * the core never reads.
 */
export function createOutputTables(db: DatabaseSync): void {
  db.exec(OUTPUT_TABLES)
}

/** The statements of version 6; once released, never edited. */
const HOLDING_REQUEUED = `ALTER TABLE sessions ADD COLUMN holding TEXT CHECK (holding IN ('answering', 'handover', 'silent'));
ALTER TABLE sessions ADD COLUMN holding_since INTEGER;
ALTER TABLE inbound ADD COLUMN requeued INTEGER NOT NULL DEFAULT 0 CHECK (requeued IN (0, 1))`

/**
 * Version 6 (M6 ticket 17): whether each session's holder answers, as its agent adapter says it (spec §4.2
 * `sessions.holding`: `answering`, `handover`, `silent`, null until said) and since when, in ms on the injected clock;
 * and whether each message stands queued because it was handed to a holder before and came back (`inbound.requeued`,
 * 0 or 1), so that it is decided again as queued again, not as arriving. A session of an older store has no holder's
 * answer, and a message of one is not queued again.
 */
export function addHoldingRequeued(db: DatabaseSync): void {
  db.exec(HOLDING_REQUEUED)
}

/** The statement of version 7; once released, never edited. */
const MOVE = `ALTER TABLE inbound ADD COLUMN move TEXT CHECK (move IN ('pending', 'landed'))`

/**
 * Version 7 (M6 ticket 18): whether each message is a command that moves its terminal to another session, a barrier in
 * its session's queue (spec §4.2 `inbound.move`): `pending` once the agent adapter classified it so as it was routed,
 * `landed` once the process registered on the new session; null for any other. A message of an older store moves
 * nothing.
 */
export function addMove(db: DatabaseSync): void {
  db.exec(MOVE)
}

export const MIGRATIONS: readonly Migration[] = [
  createPluginKv,
  createCoreTables,
  addSettledAt,
  addForgottenReported,
  createOutputTables,
  addHoldingRequeued,
  addMove,
]
