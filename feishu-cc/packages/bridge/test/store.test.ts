// The core seam's schema versions (brief, "在哪里测"): the real SQLite, the store in a temporary directory, and a
// sequence of the test's own migrations, so that nothing here depends on the tables of spec §4.2.

import assert from 'node:assert/strict'
import {
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import {
  type Migration,
  openStore,
  type SetAside,
  sqliteCode,
  type StoreOpening,
  userVersion,
} from '../src/core/store.ts'
import { scratch } from './helpers.ts'

const NOW = Date.UTC(2026, 11, 9, 8, 0, 0)
const ASIDE = '.corrupt-2026-12-09T08-00-00.000Z'

/** A store path in a fresh directory, and the migrations each recording that it ran. */
function setup(t: TestContext) {
  const dir = scratch(t, '')
  const ran: string[] = []
  const table =
    (name: string): Migration =>
    (db) => {
      ran.push(name)
      db.exec(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY)`)
    }
  return { dir, path: join(dir, 'state.db'), ran, table }
}

function opened(opening: StoreOpening, t: TestContext): DatabaseSync {
  assert.equal(
    opening.kind,
    'open',
    JSON.stringify(opening, (_, v: unknown) => (v instanceof Error ? v.message : v)),
  )
  t.after(() => {
    if (opening.db.isOpen) opening.db.close()
  })
  return opening.db
}

/** The corrupt store an opening set aside, if any. */
function setAsideBy(opening: StoreOpening): SetAside | undefined {
  assert.equal(opening.kind, 'open')
  return opening.rebuilt
}

function tables(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => String(row['name']))
}

/** A store at `path` made by some other code: WAL mode, as every store is, at `version`, holding one table. */
function storeAt(path: string, version: number): void {
  const db = new DatabaseSync(path)
  db.exec(
    `PRAGMA journal_mode = WAL; CREATE TABLE other (a); INSERT INTO other VALUES (1); PRAGMA user_version = ${String(version)}`,
  )
  db.close()
}

function versionOf(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return userVersion(db)
  } finally {
    db.close()
  }
}

test('a missing store is created with every migration, at the latest version, and nothing set aside', (t) => {
  const world = setup(t)
  const opening = openStore(world.path, [world.table('a'), world.table('b')], NOW)
  const db = opened(opening, t)
  assert.equal(setAsideBy(opening), undefined)
  assert.equal(userVersion(db), 2)
  assert.deepEqual(world.ran, ['a', 'b'])
  assert.deepEqual(tables(db), ['a', 'b'])
  assert.deepEqual(readdirSync(world.dir).sort(), ['state.db', 'state.db-shm', 'state.db-wal'])
})

test('with no migrations a new store is at version 0', (t) => {
  const world = setup(t)
  assert.equal(userVersion(opened(openStore(world.path, [], NOW), t)), 0)
})

test('an older store gets the migrations it lacks, in order, and none it has', (t) => {
  const world = setup(t)
  opened(openStore(world.path, [world.table('a')], NOW), t).close()
  world.ran.length = 0
  const db = opened(openStore(world.path, [world.table('a'), world.table('b'), world.table('c')], NOW), t)
  assert.deepEqual(world.ran, ['b', 'c'])
  assert.equal(userVersion(db), 3)
  assert.deepEqual(tables(db), ['a', 'b', 'c'])
})

test('a migration that throws is rolled back with its version, and the next opening starts from it', (t) => {
  const world = setup(t)
  const failing: Migration = (db) => {
    world.ran.push('b (fails)')
    db.exec('CREATE TABLE b (id INTEGER PRIMARY KEY)')
    throw new Error('migration b failed')
  }
  const opening = openStore(world.path, [world.table('a'), failing, world.table('c')], NOW)
  assert.equal(opening.kind, 'unopenable')
  assert.equal(opening.error instanceof Error && opening.error.message, 'migration b failed')
  assert.deepEqual(world.ran, ['a', 'b (fails)'])
  assert.equal(versionOf(world.path), 1, 'a stayed, b went back with its version bump')
  assert.ok(!readdirSync(world.dir).some((name) => name.includes('corrupt')), 'nothing set aside')
  world.ran.length = 0
  const db = opened(openStore(world.path, [world.table('a'), world.table('b'), world.table('c')], NOW), t)
  assert.deepEqual(world.ran, ['b', 'c'])
  assert.equal(userVersion(db), 3)
  assert.deepEqual(tables(db), ['a', 'b', 'c'])
})

test('a migration that ends its own transaction before throwing still fails the opening', (t) => {
  const world = setup(t)
  const ending: Migration = (db) => {
    db.exec('ROLLBACK')
    throw new Error('gave up')
  }
  const opening = openStore(world.path, [ending], NOW)
  assert.equal(opening.kind, 'unopenable')
  assert.equal(versionOf(world.path), 0)
})

test('after opening, the journal is WAL, synchronous FULL and fullfsync on, on the store’s own connection', (t) => {
  const world = setup(t)
  const db = opened(openStore(world.path, [world.table('a')], NOW), t)
  assert.equal(db.prepare('PRAGMA journal_mode').get()?.['journal_mode'], 'wal')
  assert.equal(db.prepare('PRAGMA synchronous').get()?.['synchronous'], 2, 'FULL')
  assert.equal(db.prepare('PRAGMA fullfsync').get()?.['fullfsync'], 1)
  const other = new DatabaseSync(world.path)
  t.after(() => {
    other.close()
  })
  assert.equal(other.prepare('PRAGMA fullfsync').get()?.['fullfsync'], 0, 'fullfsync is per connection, off by default')
})

test('a store newer than the code is neither opened for writing nor changed', (t) => {
  const world = setup(t)
  storeAt(world.path, 1000)
  const before = readFileSync(world.path)
  const opening = openStore(world.path, [world.table('a'), world.table('b')], NOW)
  assert.deepEqual(opening, { kind: 'newer', found: 1000, latest: 2 })
  assert.deepEqual(world.ran, [])
  assert.deepEqual(readFileSync(world.path), before, 'the file is byte for byte as it was')
  assert.equal(versionOf(world.path), 1000)
  assert.ok(!readdirSync(world.dir).some((name) => name.includes('corrupt')))
})

test('a file that is not a database is set aside with its -wal and -shm, and a new store made', (t) => {
  const world = setup(t)
  const junk = 'not an SQLite database, and long enough to be read as a header '.repeat(10)
  writeFileSync(world.path, junk)
  writeFileSync(`${world.path}-wal`, 'its wal')
  writeFileSync(`${world.path}-shm`, 'its shm')
  const opening = openStore(world.path, [world.table('a')], NOW)
  const db = opened(opening, t)
  const aside = `${world.path}${ASIDE}`
  assert.deepEqual(setAsideBy(opening), { path: aside, problem: 'file is not a database' })
  assert.equal(readFileSync(aside, 'utf8'), junk)
  assert.equal(readFileSync(`${aside}-wal`, 'utf8'), 'its wal')
  // SQLite itself rewrites the -shm, an index it derives from the WAL, when it reads a store that has a -wal.
  assert.ok(existsSync(`${aside}-shm`))
  assert.equal(userVersion(db), 1)
  assert.deepEqual(tables(db), ['a'])
})

test('a store SQLite calls malformed is set aside and a new one made', (t) => {
  const world = setup(t)
  const db = new DatabaseSync(world.path)
  db.exec('CREATE TABLE t (a); CREATE INDEX i ON t (a)')
  const insert = db.prepare('INSERT INTO t VALUES (?)')
  for (let i = 0; i < 2000; i++) insert.run(`${'x'.repeat(50)}${String(i)}`)
  db.close()
  overwrite(world.path, 4096, Buffer.alloc(4096, 0x41))
  const opening = openStore(world.path, [], NOW)
  opened(opening, t)
  assert.deepEqual(setAsideBy(opening), {
    path: `${world.path}${ASIDE}`,
    problem: 'database disk image is malformed',
  })
})

test('a store whose quick_check is not ok is set aside, with what quick_check said', (t) => {
  const world = setup(t)
  storeAt(world.path, 1)
  freelistCount(world.path, 5)
  assert.equal(versionOf(world.path), 1, 'the store still opens and reads')
  const opening = openStore(world.path, [world.table('a')], NOW)
  const db = opened(opening, t)
  assert.equal(setAsideBy(opening)?.path, `${world.path}${ASIDE}`)
  assert.match(String(setAsideBy(opening)?.problem), /^quick_check: .*Freelist: size is 0 but should be 5/s)
  assert.deepEqual(tables(db), ['a'], 'the new store, not the old one')
})

test('a second corrupt store set aside at the same time gets a name of its own', (t) => {
  const world = setup(t)
  for (const content of ['first junk', 'second junk']) {
    writeFileSync(world.path, content.repeat(100))
    opened(openStore(world.path, [], NOW), t).close()
  }
  assert.equal(readFileSync(`${world.path}${ASIDE}`, 'utf8'), 'first junk'.repeat(100))
  assert.equal(readFileSync(`${world.path}${ASIDE}-2`, 'utf8'), 'second junk'.repeat(100))
})

test('a store that cannot be opened for its permissions is unopenable, and left as it was', (t) => {
  const world = setup(t)
  // Read-only (0444) needs no migration here: SQLite would open it read-only without a word, and fail only on a write.
  for (const [mode, code] of [
    [0o000, 14],
    [0o444, 'EACCES'],
  ] as const) {
    const path = join(world.dir, `mode-${mode.toString(8)}.db`)
    storeAt(path, 1)
    const before = readFileSync(path)
    chmodSync(path, mode)
    const opening = openStore(path, [world.table('a')], NOW)
    chmodSync(path, 0o600)
    assert.equal(opening.kind, 'unopenable', `mode ${mode.toString(8)}`)
    const { error } = opening
    assert.equal(sqliteCode(error) ?? (error instanceof Error && 'code' in error ? error.code : undefined), code)
    assert.deepEqual(readFileSync(path), before)
    assert.equal(versionOf(path), 1)
  }
  assert.deepEqual(world.ran, [])
  assert.ok(!readdirSync(world.dir).some((name) => name.includes('corrupt')))
})

test('a corrupt store that cannot be renamed, or a new one that cannot be made, is unopenable', (t) => {
  const world = setup(t)
  writeFileSync(world.path, 'junk'.repeat(100))
  chmodSync(world.dir, 0o500)
  const renaming = openStore(world.path, [], NOW)
  const making = openStore(join(world.dir, 'missing.db'), [], NOW)
  chmodSync(world.dir, 0o700)
  const error = renaming.kind === 'unopenable' ? renaming.error : undefined
  assert.ok(error instanceof Error && 'code' in error && error.code === 'EACCES', String(error))
  assert.equal(making.kind === 'unopenable' && sqliteCode(making.error), 14)
  assert.equal(readFileSync(world.path, 'utf8'), 'junk'.repeat(100))
  assert.equal(existsSync(join(world.dir, 'missing.db')), false)
})

test('sqliteCode reads the primary result code from an extended one, and nothing from other errors', () => {
  assert.equal(sqliteCode({ errcode: 5 }), 5)
  assert.equal(sqliteCode({ errcode: 261 }), 5, 'SQLITE_BUSY_RECOVERY')
  for (const error of [new Error('plain'), { errcode: '5' }, null, 'text', 5])
    assert.equal(sqliteCode(error), undefined)
})

function overwrite(path: string, at: number, bytes: Buffer): void {
  const fd = openSync(path, 'r+')
  try {
    writeSync(fd, bytes, 0, bytes.length, at)
  } finally {
    closeSync(fd)
  }
}

/** Writes a wrong count of free pages into the header (offset 36): the store opens, and quick_check reports it. */
function freelistCount(path: string, count: number): void {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(count)
  overwrite(path, 36, bytes)
}
