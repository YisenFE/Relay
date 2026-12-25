// The plugin store (spec §4.1 item 2, §4.3 "插件存储", §5.2 "工厂收到的东西"): each plugin's own keys and JSON values in
// the state store's plugin_kv table, bound to the plugin's name by the host, so that one plugin cannot reach another's.
// It works on the core's connection, so its writes join the core's transaction (src/core/transaction.ts).
//
// Each object a factory builds gets a handle of its own, all on the same data. The host switches a handle off once a
// newer object of the plugin has replaced its object, or the plugin is disabled (spec §5.2 "工厂收到的东西"): what is
// left of that object (a timer, a listener) then fails loudly on its next read or write, as the kernel's STALE does
// for a callback that kept a disposed `ctx`.

import type { DatabaseSync } from 'node:sqlite'
import { KernelError } from '@excitedjs/dreamux-kernel'
import type { Clock } from '../host/clock.ts'

/** A value the store keeps: what JSON can write. */
export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

/** One key of the store, with its value. */
export interface Entry {
  readonly key: string
  /** As JSON.parse gives it back. The store holds what any version of the plugin wrote, so the plugin checks it. */
  readonly value: unknown
}

/** What a plugin's factory gets as `store`: synchronous, and only ever this plugin's keys. */
export interface Store {
  /** The value at `key`, as JSON.parse gives it back; undefined when there is none. */
  get(key: string): unknown
  /** Writes `value` at `key`, as JSON (so a non-finite number comes back as null). */
  set(key: string, value: Json): void
  /** Removes `key`; nothing happens when there is none. */
  delete(key: string): void
  /** Every key with its value, by key. */
  list(): readonly Entry[]
}

export class PluginStore implements Store {
  /**
   * Whether this handle may still read and write: the host turns it off when the object it was built for is replaced
   * or disabled. Off, every method throws a KernelError whose code is STALE, which the fault boundary does not count
   * against the plugin (spec §5.2 "故障边界").
   */
  usable: boolean
  private readonly db: DatabaseSync
  private readonly clock: Clock
  private readonly plugin: string

  constructor(db: DatabaseSync, clock: Clock, plugin: string) {
    this.usable = true
    this.db = db
    this.clock = clock
    this.plugin = plugin
  }

  get(key: string): unknown {
    this.check()
    const row = this.db.prepare('SELECT value FROM plugin_kv WHERE plugin = ? AND key = ?').get(this.plugin, key)
    return row === undefined ? undefined : parsed(row['value'])
  }

  set(key: string, value: Json): void {
    this.check()
    this.db
      .prepare(
        `INSERT INTO plugin_kv (plugin, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (plugin, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(this.plugin, key, JSON.stringify(value), this.clock.now())
  }

  delete(key: string): void {
    this.check()
    this.db.prepare('DELETE FROM plugin_kv WHERE plugin = ? AND key = ?').run(this.plugin, key)
  }

  list(): readonly Entry[] {
    this.check()
    const rows = this.db.prepare('SELECT key, value FROM plugin_kv WHERE plugin = ? ORDER BY key').all(this.plugin)
    return rows.map((row) => ({ key: String(row['key']), value: parsed(row['value']) }))
  }

  private check(): void {
    if (this.usable) return
    throw new KernelError('STALE', `${STALE_STORE}: ${this.plugin}`, { plugin: this.plugin, phase: 'service' })
  }
}

/** What a switched-off handle says, before the plugin's name. */
export const STALE_STORE =
  'this store handle belongs to an object of the plugin that was replaced or disabled; the current object has its own'

/** A value column read back. The table is STRICT, so it is always text, the JSON the store wrote. */
function parsed(text: unknown): unknown {
  if (typeof text !== 'string') throw new TypeError(`plugin_kv holds a value that is not text: ${String(text)}`)
  return JSON.parse(text)
}
