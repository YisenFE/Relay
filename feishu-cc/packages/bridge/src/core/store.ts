// The state store (spec §4.2, "结构版本、迁移与损坏"): state.db, opened with node:sqlite, its schema version in
// PRAGMA user_version and brought up to date by a list of migrations, each run in one transaction with the version
// bump. Opening answers what it found; the host turns that into a stall, a notice or nothing (spec §3.4).

import { accessSync, constants, existsSync, renameSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

/** One step of the schema: it takes the store from version N to N + 1, where N is its index in the list. */
export type Migration = (db: DatabaseSync) => void

/** A corrupt store set aside: where its file went, and what showed it was corrupt. */
export interface SetAside {
  readonly path: string
  readonly problem: string
}

/** What opening the store found. */
export type StoreOpening =
  /** Open and up to date; `rebuilt` when a corrupt store was set aside and this one is new. */
  | { readonly kind: 'open'; readonly db: DatabaseSync; readonly rebuilt: SetAside | undefined }
  /** Written by a newer version of the code (`found` is past `latest`): neither opened for writing nor changed. */
  | { readonly kind: 'newer'; readonly found: number; readonly latest: number }
  /** It cannot be opened, and is not corrupt (a permission, a migration that threw…): left as it was. */
  | { readonly kind: 'unopenable'; readonly error: unknown }

/** SQLite's primary result codes the bridge tells apart ("database is locked", corrupt, not a database); an
 * extended code keeps the primary one in its low byte. */
export const SQLITE_BUSY = 5
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26

/** The primary SQLite result code of an error node:sqlite threw; undefined for any other error. */
export function sqliteCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('errcode' in error)) return undefined
  return typeof error.errcode === 'number' ? error.errcode & 0xff : undefined
}

/** PRAGMA quick_check answered something other than ok. */
class FailedCheck extends Error {}

/**
 * Opens the store at `path`, brought up to the last version of `migrations`. A missing file is created. A store
 * SQLite calls corrupt or not a database, or whose quick_check is not ok, is renamed to
 * `<path>.corrupt-<time>` (its -wal and -shm with it) and a new one is created. `now` names the time.
 */
export function openStore(path: string, migrations: readonly Migration[], now: number): StoreOpening {
  if (!existsSync(path)) return openNew(path, migrations, undefined)
  try {
    const found = readVersion(path)
    if (found > migrations.length) return { kind: 'newer', found, latest: migrations.length }
    // SQLite opens a file it may not write read-only without a word, and the first write fails later; say so now.
    accessSync(path, constants.R_OK | constants.W_OK)
    return { kind: 'open', db: openCurrent(path, migrations), rebuilt: undefined }
  } catch (error) {
    if (!isCorrupt(error)) return { kind: 'unopenable', error }
    return rebuild(path, migrations, now, error)
  }
}

function rebuild(path: string, migrations: readonly Migration[], now: number, error: unknown): StoreOpening {
  try {
    const aside = setAside(path, now)
    return openNew(path, migrations, { path: aside, problem: messageOf(error) })
  } catch (renameError) {
    return { kind: 'unopenable', error: renameError }
  }
}

function openNew(path: string, migrations: readonly Migration[], rebuilt: SetAside | undefined): StoreOpening {
  try {
    return { kind: 'open', db: openCurrent(path, migrations), rebuilt }
  } catch (error) {
    return { kind: 'unopenable', error }
  }
}

/** The schema version, read through a read-only connection, so that the main file is not written. */
function readVersion(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return userVersion(db)
  } finally {
    db.close()
  }
}

/** Opens for writing, checks, makes writes durable and migrates; the connection is closed again if any of it throws. */
function openCurrent(path: string, migrations: readonly Migration[]): DatabaseSync {
  const db = new DatabaseSync(path)
  try {
    quickCheck(db)
    // WAL, every commit synced, and on macOS synced to the platter (F_FULLFSYNC): spec §4.2 "写入的持久性".
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON')
    migrate(db, migrations)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function quickCheck(db: DatabaseSync): void {
  const answer = db
    .prepare('PRAGMA quick_check')
    .all()
    .map((row) => String(row['quick_check']))
  if (answer.length !== 1 || answer[0] !== 'ok') throw new FailedCheck(`quick_check: ${answer.join('; ')}`)
}

/** Runs each migration the store lacks, in order, each in one transaction with its version bump. */
function migrate(db: DatabaseSync, migrations: readonly Migration[]): void {
  const from = userVersion(db)
  for (const [index, migration] of migrations.entries()) {
    if (index >= from) step(db, migration, index + 1)
  }
}

function step(db: DatabaseSync, migration: Migration, version: number): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    migration(db)
    db.exec(`PRAGMA user_version = ${String(version)}`)
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

/** PRAGMA user_version, checked to be a number. */
export function userVersion(db: DatabaseSync): number {
  const version = db.prepare('PRAGMA user_version').get()?.['user_version']
  if (typeof version !== 'number') throw new TypeError(`PRAGMA user_version gave ${String(version)}`)
  return version
}

function isCorrupt(error: unknown): boolean {
  if (error instanceof FailedCheck) return true
  const code = sqliteCode(error)
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB
}

/** The store's own file and the two SQLite keeps beside it in WAL mode, by their suffix. */
const SIDECARS: readonly string[] = ['', '-wal', '-shm']

/**
 * Renames the store and its -wal and -shm, where they exist, to `<path>.corrupt-<time>` and the same name with those
 * suffixes: a new store at `path` would otherwise delete the WAL that belongs to the old one. A name already taken
 * gets a number after the time. Returns where the store went.
 */
function setAside(path: string, now: number): string {
  const stamp = new Date(now).toISOString().replaceAll(':', '-')
  let target = `${path}.corrupt-${stamp}`
  for (let n = 2; SIDECARS.some((suffix) => existsSync(`${target}${suffix}`)); n++) {
    target = `${path}.corrupt-${stamp}-${String(n)}`
  }
  for (const suffix of SIDECARS) {
    if (existsSync(`${path}${suffix}`)) renameSync(`${path}${suffix}`, `${target}${suffix}`)
  }
  return target
}

/** An error's message, without its stack: what a sentence for the user quotes. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
