// The core seam (brief, "在哪里测") for the core's transaction and the plugin stores: the real SQLite in a temporary
// directory, opened with the bridge's own migrations, and the `core` plugin in a kernel of its own. A write to a table
// of the test's own, on the core's connection, stands in for a core action here; test/core-tables.test.ts commits and
// rolls back real ones with plugin store writes.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createKernel, type Kernel, KernelError } from '@excitedjs/dreamux-kernel'
import { Core } from '../src/core/core.ts'
import { MIGRATIONS } from '../src/core/migrations.ts'
import { Pairing } from '../src/core/pairing.ts'
import { openStore, userVersion } from '../src/core/store.ts'
import { ASYNC_REFUSED } from '../src/core/transaction.ts'
import { host, type Transaction, transaction } from '../src/host/contract.ts'
import { CORE, corePlugin } from '../src/host/core-plugin.ts'
import { fakeThreads } from './core-world.ts'
import { defaultConfig, FakeClock, scratch } from './helpers.ts'

function setup(t: TestContext) {
  const opening = openStore(join(scratch(t, ''), 'state.db'), MIGRATIONS, 0)
  assert.equal(opening.kind, 'open')
  const db = opening.db
  t.after(() => {
    db.close()
  })
  db.exec('CREATE TABLE stand_in (n INTEGER NOT NULL)')
  const clock = new FakeClock()
  const kernel: Kernel<typeof host.members> = createKernel(host, { onError: () => undefined })
  const core = new Core(db, {
    clock,
    config: defaultConfig,
    home: '/home/u',
    log: { write: () => undefined },
    hooks: kernel.root,
    threads: fakeThreads,
    pairing: new Pairing(clock),
  })
  return { db, clock, core }
}

/** A write on the core's connection, as a core action makes one. */
function coreWrite(db: DatabaseSync, n: number): void {
  db.prepare('INSERT INTO stand_in (n) VALUES (?)').run(n)
}

function standIn(db: DatabaseSync): number[] {
  return db
    .prepare('SELECT n FROM stand_in ORDER BY n')
    .all()
    .map((row) => Number(row['n']))
}

function rows(db: DatabaseSync): unknown[] {
  return db
    .prepare('SELECT plugin, key, value, updated_at FROM plugin_kv ORDER BY plugin, key')
    .all()
    .map((row) => ({ ...row }))
}

function columnsOf(db: DatabaseSync, table: string): unknown[] {
  return db
    .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
    .all(table)
    .map((row) => row['name'])
}

test('the bridge migrates a new store to version 7: plugin_kv, the core tables of ticket 33, inbound.settled_at, sessions.forgotten_at and sessions.reported, the tables of ticket 39, sessions.holding, sessions.holding_since and inbound.requeued, inbound.move', (t) => {
  const { db } = setup(t)
  assert.equal(MIGRATIONS.length, 7)
  assert.equal(userVersion(db), 7)
  assert.deepEqual(columnsOf(db, 'plugin_kv'), ['plugin', 'key', 'value', 'updated_at'])
  assert.deepEqual(columnsOf(db, 'sessions'), [
    'session_id',
    'agent',
    'config_dir',
    'cwd',
    'transcript_path',
    'kind',
    'liveness',
    'detached_since',
    'state',
    'waiting_for',
    'prompt_id',
    'capabilities',
    'name',
    'last_seen',
    'forgotten_at',
    'reported',
    'holding',
    'holding_since',
  ])
  assert.deepEqual(columnsOf(db, 'bindings'), ['session_id', 'chat_id', 'root_message_id', 'thread_id'])
  assert.deepEqual(columnsOf(db, 'takeover'), ['session_id', 'enabled', 'since', 'source'])
  assert.deepEqual(columnsOf(db, 'inbound'), [
    'key',
    'kind',
    'session_id',
    'thread_id',
    'path',
    'state',
    'attempt',
    'confirmed_by',
    'result',
    'reason',
    'notice_card',
    'origin_card',
    'spawn',
    'waiting_since',
    'waiting_for',
    'create_time',
    'text',
    'send_text',
    'attachments',
    'settled_at',
    'requeued',
    'move',
  ])
  assert.deepEqual(columnsOf(db, 'sync_cursor'), ['session_id', 'last_uuid', 'open_card_id', 'synced_at'])
  assert.deepEqual(columnsOf(db, 'questions'), [
    'question_id',
    'session_id',
    'tool_use_id',
    'kind',
    'card_message_id',
    'status',
    'payload',
    'answer',
    'opened_at',
  ])
  assert.deepEqual(columnsOf(db, 'cards'), [
    'message_id',
    'session_id',
    'prompt_id',
    'role',
    'state',
    'open',
    'recorded_at',
  ])
})

test('version 3 gives each settled inbound row its create_time as when it settled, and leaves the open ones open', (t) => {
  const path = join(scratch(t, ''), 'state.db')
  const old = openStore(path, MIGRATIONS.slice(0, 2), 0)
  assert.equal(old.kind, 'open')
  const states = ['received', 'awaiting_pick', 'queued', 'sent', 'submitting', 'delivered', 'failed', 'discarded']
  for (const [i, state] of states.entries())
    old.db
      .prepare(
        `INSERT INTO inbound (key, kind, path, state, attempt, create_time, text) VALUES (?, 'prompt', 'live', ?, 1, ?, '')`,
      )
      .run(state, state, 1000 + i)
  old.db.close()
  const opening = openStore(path, MIGRATIONS, 0)
  assert.equal(opening.kind, 'open')
  t.after(() => {
    opening.db.close()
  })
  assert.equal(userVersion(opening.db), MIGRATIONS.length)
  assert.deepEqual(
    opening.db
      .prepare('SELECT key, settled_at FROM inbound ORDER BY create_time')
      .all()
      .map((row) => [row['key'], row['settled_at']]),
    [
      ['received', null],
      ['awaiting_pick', null],
      ['queued', null],
      ['sent', null],
      ['submitting', null],
      ['delivered', 1005],
      ['failed', 1006],
      ['discarded', 1007],
    ],
  )
})

test('version 4 leaves each session of an older store not forgotten and not reported', (t) => {
  const path = join(scratch(t, ''), 'state.db')
  const old = openStore(path, MIGRATIONS.slice(0, 3), 0)
  assert.equal(old.kind, 'open')
  old.db.exec(`INSERT INTO sessions (session_id, agent, config_dir, cwd, transcript_path, kind, liveness, capabilities,
    last_seen) VALUES ('s1', 'a', 'd', 'c', 't', 'terminal', 'attached', '[]', 0)`)
  old.db.close()
  const opening = openStore(path, MIGRATIONS, 0)
  assert.equal(opening.kind, 'open')
  t.after(() => {
    opening.db.close()
  })
  assert.equal(userVersion(opening.db), MIGRATIONS.length)
  assert.deepEqual(
    { ...opening.db.prepare('SELECT liveness, forgotten_at, reported FROM sessions').get() },
    { liveness: 'attached', forgotten_at: null, reported: 0 },
  )
})

test('version 6 leaves each session of an older store with no holder’s answer, and each message not queued again', (t) => {
  const path = join(scratch(t, ''), 'state.db')
  const old = openStore(path, MIGRATIONS.slice(0, 5), 0)
  assert.equal(old.kind, 'open')
  old.db.exec(`INSERT INTO sessions (session_id, agent, config_dir, cwd, transcript_path, kind, liveness, capabilities,
    last_seen) VALUES ('s1', 'a', 'd', 'c', 't', 'terminal', 'attached', '[]', 0)`)
  old.db.exec(`INSERT INTO inbound (key, kind, session_id, path, state, attempt, create_time, text)
    VALUES ('om_1', 'prompt', 's1', 'live', 'queued', 2, 0, '')`)
  old.db.close()
  const opening = openStore(path, MIGRATIONS, 0)
  assert.equal(opening.kind, 'open')
  t.after(() => {
    opening.db.close()
  })
  assert.equal(userVersion(opening.db), MIGRATIONS.length)
  assert.deepEqual(
    { ...opening.db.prepare('SELECT liveness, holding, holding_since FROM sessions').get() },
    { liveness: 'attached', holding: null, holding_since: null },
  )
  assert.deepEqual(
    { ...opening.db.prepare('SELECT state, attempt, requeued FROM inbound').get() },
    {
      state: 'queued',
      attempt: 2,
      requeued: 0,
    },
  )
})

test('version 7 leaves each message of an older store with no session move', (t) => {
  const path = join(scratch(t, ''), 'state.db')
  const old = openStore(path, MIGRATIONS.slice(0, 6), 0)
  assert.equal(old.kind, 'open')
  old.db.exec(`INSERT INTO inbound (key, kind, session_id, path, state, attempt, create_time, text)
    VALUES ('om_1', 'slash', 's1', 'live', 'sent', 1, 0, '/clear')`)
  old.db.close()
  const opening = openStore(path, MIGRATIONS, 0)
  assert.equal(opening.kind, 'open')
  t.after(() => {
    opening.db.close()
  })
  assert.equal(userVersion(opening.db), MIGRATIONS.length)
  assert.deepEqual(
    { ...opening.db.prepare('SELECT state, text, move FROM inbound').get() },
    { state: 'sent', text: '/clear', move: null },
  )
})

test('the core tables refuse a value of an enumerated column outside its list, and a second topic for a session or session for a topic', (t) => {
  const { db } = setup(t)
  /** A valid row of each table, as column → SQL literal, which a test overrides one column of. */
  const valid: Record<string, Record<string, string>> = {
    sessions: {
      agent: "'a'",
      config_dir: "'d'",
      cwd: "'c'",
      transcript_path: "'t'",
      kind: "'terminal'",
      capabilities: "'[]'",
      last_seen: '0',
    },
    takeover: { enabled: '1', since: '0', source: "'s'" },
    inbound: { kind: "'prompt'", path: "'live'", state: "'received'", attempt: '1', create_time: '0', text: "''" },
  }
  let n = 0
  const insert = (table: string, column: string, value: string) => {
    const row = { ...valid[table], [column]: `'${value}'` }
    const key = table === 'inbound' ? 'key' : 'session_id'
    const columns = [key, ...Object.keys(row)].join(', ')
    const values = [`'k${String(n++)}'`, ...Object.values(row)].join(', ')
    db.exec(`INSERT INTO ${table} (${columns}) VALUES (${values})`)
  }
  const enumerated: [string, string, string[]][] = [
    ['sessions', 'kind', ['terminal', 'bg']],
    ['sessions', 'liveness', ['attached', 'blocked', 'detached']],
    ['sessions', 'state', ['busy', 'waiting', 'idle']],
    ['sessions', 'holding', ['answering', 'handover', 'silent']],
    ['inbound', 'kind', ['prompt', 'slash', 'chat_command']],
    ['inbound', 'path', ['live', 'catchup', 'pick', 'new', 'watch']],
    ['inbound', 'move', ['pending', 'landed']],
    [
      'inbound',
      'state',
      [
        'received',
        'awaiting_pick',
        'queued',
        'sent',
        'submitting',
        'delivered',
        'dropped',
        'failed',
        'unknown',
        'rejected',
        'discarded',
        'handled',
      ],
    ],
  ]
  for (const [table, column, values] of enumerated) {
    for (const value of values) insert(table, column, value)
    assert.throws(
      () => {
        insert(table, column, 'other')
      },
      /CHECK constraint failed/,
      `${table}.${column}`,
    )
  }
  db.exec(`INSERT INTO sessions (session_id, agent, config_dir, cwd, transcript_path, kind, capabilities, last_seen,
    reported) VALUES ('r1', 'a', 'd', 'c', 't', 'terminal', '[]', 0, 1)`)
  assert.throws(
    () => {
      db.exec(`INSERT INTO sessions (session_id, agent, config_dir, cwd, transcript_path, kind, capabilities, last_seen,
        reported) VALUES ('r2', 'a', 'd', 'c', 't', 'terminal', '[]', 0, 2)`)
    },
    /CHECK constraint failed/,
    'sessions.reported',
  )
  for (const [i, requeued] of [0, 1].entries())
    db.exec(`INSERT INTO inbound (key, kind, path, state, attempt, create_time, text, requeued)
      VALUES ('q${String(i)}', 'prompt', 'live', 'queued', 1, 0, '', ${String(requeued)})`)
  assert.throws(
    () => {
      db.exec(`INSERT INTO inbound (key, kind, path, state, attempt, create_time, text, requeued)
        VALUES ('q2', 'prompt', 'live', 'queued', 1, 0, '', 2)`)
    },
    /CHECK constraint failed/,
    'inbound.requeued',
  )
  db.exec(`INSERT INTO takeover (session_id, enabled, since, source) VALUES ('t0', 0, 0, 's')`)
  assert.throws(
    () => {
      db.exec(`INSERT INTO takeover (session_id, enabled, since, source) VALUES ('t2', 2, 0, 's')`)
    },
    /CHECK constraint failed/,
    'takeover.enabled',
  )
  assert.equal(
    db.prepare('SELECT attachments FROM inbound LIMIT 1').get()?.['attachments'],
    '[]',
    'attachments default to an empty list',
  )
  const bind = (session: string, thread: string) =>
    db
      .prepare(`INSERT INTO bindings (session_id, chat_id, root_message_id, thread_id) VALUES (?, 'c', 'r', ?)`)
      .run(session, thread)
  bind('s1', 't1')
  assert.throws(() => bind('s1', 't2'), /UNIQUE constraint failed: bindings.session_id/)
  assert.throws(() => bind('s2', 't1'), /UNIQUE constraint failed: bindings.thread_id/)
})

test('a plugin store gets, sets, deletes and lists its keys, values going through JSON and back', (t) => {
  const { db, clock, core } = setup(t)
  const store = core.store('notes')
  assert.equal(store.get('missing'), undefined)
  store.set('b', { list: [1, 'two', null, true], nested: { x: 1.5 } })
  store.set('a', 'text')
  clock.advance(1000)
  store.set('a', 7)
  store.set('odd', Number.NaN)
  assert.deepEqual(store.get('b'), { list: [1, 'two', null, true], nested: { x: 1.5 } })
  assert.equal(store.get('a'), 7, 'a second set replaces the value')
  assert.equal(store.get('odd'), null, 'as JSON writes it')
  assert.deepEqual(store.list(), [
    { key: 'a', value: 7 },
    { key: 'b', value: { list: [1, 'two', null, true], nested: { x: 1.5 } } },
    { key: 'odd', value: null },
  ])
  store.delete('odd')
  store.delete('never-there')
  assert.deepEqual(
    store.list().map((e) => e.key),
    ['a', 'b'],
  )
  const start = Date.UTC(2026, 11, 9, 8, 0, 0)
  assert.deepEqual(rows(db), [
    { plugin: 'notes', key: 'a', value: '7', updated_at: start + 1000 },
    { plugin: 'notes', key: 'b', value: '{"list":[1,"two",null,true],"nested":{"x":1.5}}', updated_at: start },
  ])
})

test("a plugin store reaches only its own plugin's keys, whatever the other plugin calls them", (t) => {
  const { core } = setup(t)
  const mine = core.store('mine')
  const theirs = core.store('theirs')
  theirs.set('shared', 'theirs')
  theirs.set('only-theirs', 1)
  assert.equal(mine.get('shared'), undefined)
  mine.set('shared', 'mine')
  assert.equal(mine.get('shared'), 'mine')
  assert.equal(theirs.get('shared'), 'theirs')
  assert.equal(mine.get('only-theirs'), undefined)
  assert.deepEqual(mine.list(), [{ key: 'shared', value: 'mine' }])
  mine.delete('only-theirs')
  assert.equal(theirs.get('only-theirs'), 1, 'deleting reaches only its own keys')
  const again = core.store('mine')
  assert.equal(again.get('shared'), 'mine', 'another handle of the same plugin sees the same data')
})

test('a transaction commits two plugin store writes and a core write together, and returns what fn returned', (t) => {
  const { db, core } = setup(t)
  const store = core.store('p')
  const result = core.transaction(() => {
    store.set('a', 1)
    store.set('b', 2)
    coreWrite(db, 1)
    assert.ok(db.isTransaction, 'fn runs inside a transaction')
    return 'done'
  })
  assert.equal(result, 'done')
  assert.equal(db.isTransaction, false)
  assert.deepEqual(store.list(), [
    { key: 'a', value: 1 },
    { key: 'b', value: 2 },
  ])
  assert.deepEqual(standIn(db), [1])
})

test('a transaction whose fn throws rolls back the plugin store writes and the core write, and throws the error on', (t) => {
  const { db, core } = setup(t)
  const store = core.store('p')
  store.set('kept', 'before')
  const boom = new Error('boom')
  assert.throws(
    () =>
      core.transaction(() => {
        store.set('a', 1)
        store.set('kept', 'changed')
        coreWrite(db, 1)
        throw boom
      }),
    (error) => error === boom,
  )
  assert.equal(db.isTransaction, false)
  assert.deepEqual(store.list(), [{ key: 'kept', value: 'before' }])
  assert.deepEqual(standIn(db), [])
})

test('a transaction whose fn returns a Promise is refused, and nothing fn wrote before returning it stays', async (t) => {
  const { db, core } = setup(t)
  const store = core.store('p')
  let resolved = false
  assert.throws(
    () =>
      core.transaction(async () => {
        store.set('a', 1)
        coreWrite(db, 1)
        await Promise.resolve()
        resolved = true
      }),
    { name: 'TypeError', message: ASYNC_REFUSED },
  )
  assert.deepEqual(store.list(), [])
  assert.deepEqual(standIn(db), [])
  await Promise.resolve()
  assert.ok(resolved, 'the fn was an async function that ran')
})

test('a transaction whose fn returns a row with a column named then is not refused: that is no Promise', (t) => {
  const { db, core } = setup(t)
  const store = core.store('p')
  const row = db.prepare(`SELECT 'a column named then' AS "then"`).get()
  assert.equal(
    core.transaction(() => {
      store.set('a', 1)
      return row
    }),
    row,
  )
  assert.deepEqual(store.list(), [{ key: 'a', value: 1 }])
})

test('a transaction inside a transaction is a savepoint: its failure, caught, undoes only its own writes', (t) => {
  const { db, core } = setup(t)
  const store = core.store('p')
  core.transaction(() => {
    store.set('outer', 1)
    assert.throws(() =>
      core.transaction(() => {
        store.set('inner', 1)
        coreWrite(db, 2)
        throw new Error('inner fails')
      }),
    )
    const inner = core.transaction(() => {
      store.set('second', 2)
      return core.transaction(() => 'deep')
    })
    assert.equal(inner, 'deep')
    coreWrite(db, 1)
  })
  assert.deepEqual(
    store.list().map((e) => e.key),
    ['outer', 'second'],
  )
  assert.deepEqual(standIn(db), [1])
  assert.throws(() =>
    core.transaction(() => {
      core.transaction(() => {
        store.set('lost', 1)
      })
      throw new Error('outer fails')
    }),
  )
  assert.equal(store.get('lost'), undefined, 'an inner transaction that committed goes with the outer one that failed')
})

/** A kernel with the `core` plugin and a consumer that keeps the facade its setup() got, as a plugin may (spec §5.5). */
async function throughKernel(core: Core): Promise<Transaction> {
  const kernel = createKernel(host, { onError: () => undefined })
  let facade: Transaction | undefined
  const consumer = host.plugin({
    name: 'consumer',
    version: '1',
    deps: [transaction],
    setup(ctx) {
      facade = ctx.use(transaction)
    },
  })
  await kernel.use(corePlugin(core))
  await kernel.use(consumer)
  assert.ok(facade, 'the consumer activated')
  assert.deepEqual(
    kernel.explain().plugins.map((p) => [p.name, p.state]),
    [
      [CORE, 'active'],
      ['consumer', 'active'],
    ],
  )
  return facade
}

test('through the kernel service, a transaction returns at once and its writes commit', async (t) => {
  const { db, core } = setup(t)
  const facade = await throughKernel(core)
  const store = core.store('consumer')
  const result = facade.transaction(() => {
    store.set('a', 1)
    coreWrite(db, 1)
    return 42
  })
  assert.equal(result, 42, 'the value itself, not a Promise')
  assert.equal(store.get('a'), 1)
  assert.deepEqual(standIn(db), [1])
})

test('through the kernel service, an error fn throws arrives at once as a KernelError with it as the cause, and nothing stays', async (t) => {
  const { db, core } = setup(t)
  const facade = await throughKernel(core)
  const store = core.store('consumer')
  const boom = new Error('boom')
  let thrown: unknown
  try {
    facade.transaction(() => {
      store.set('a', 1)
      coreWrite(db, 1)
      throw boom
    })
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown instanceof KernelError, 'thrown synchronously, wrapped by the kernel')
  assert.equal(thrown.code, 'HANDLER')
  assert.equal(thrown.plugin, CORE, 'the kernel blames the provider (spec §18)')
  assert.equal(thrown.cause, boom)
  assert.equal(store.get('a'), undefined)
  assert.deepEqual(standIn(db), [])
  let refused: unknown
  try {
    void facade.transaction(async () => {
      store.set('b', 1)
      await Promise.resolve()
    })
  } catch (error) {
    refused = error
  }
  assert.ok(refused instanceof KernelError)
  assert.ok(refused.cause instanceof TypeError)
  assert.equal(refused.cause.message, ASYNC_REFUSED)
  assert.equal(store.get('b'), undefined)
})
