// The `config` service (spec §4.3, §5.6, §16.1 "写回"): the configuration in effect, read only, and changes written
// back to config.yaml. The host gives the core the write-back (src/host/config-file.ts, ConfigFile.write), which takes
// the text it wrote in as the last read, and so queues one reload through the lifecycle queue, as a read the watch made
// would; a patch that changes no value writes nothing and queues none. `update` returns once the file is written,
// before the plugins get new objects, and what the reload did is told by `config.changed` or a host notice. The
// configuration in effect changes only once that reload has run.
//
// A write to a file cannot be rolled back, so `update` refuses inside a transaction rather than seem to join it.

import type { ConfigChange, WriteResult } from '../host/config-file.ts'
import type { Config } from '../host/config-schema.ts'
import type { Parts } from './parts.ts'
import type { Json } from './plugin-store.ts'

/** One change of `config.update`: the value at `path` (keys from the top), or the key removed when `value` is undefined. */
export interface ConfigPatchItem extends ConfigChange {
  readonly value: Json | undefined
}

/** Writes changes back to config.yaml; the host's ConfigFile.write. */
export type ConfigWriter = (changes: readonly ConfigChange[]) => WriteResult

/** Why `update` refuses inside a transaction. */
export const UPDATE_IN_TRANSACTION = 'config.update 写的是文件，回滚不了，不能放进 transaction(fn)'

/** Why `update` refuses when the host gave the core no write-back: in a core made without config.yaml (tests). */
export const NO_CONFIG_FILE = '没有配置文件可写'

/** The `config` service as plugins call it. */
export interface ConfigService {
  /** The configuration in effect: the latest a reload put into effect, not a file written and not yet reloaded. */
  get(): Config
  /**
   * Writes `patch` to config.yaml, keeping its comments and order, and queues a reload; returns before the reload runs.
   * A patch that leaves every value as it was writes nothing and queues no reload.
   * Refused, the file untouched: when the file does not validate now (the user may be halfway through editing it),
   * when the result would not validate or a change cannot be made, and inside a transaction.
   */
  update(patch: readonly ConfigPatchItem[]): WriteResult
}

/** What the service works with: the core's connection and configuration port, and the host's write-back. */
export interface ConfigParts extends Pick<Parts, 'db' | 'config'> {
  readonly write: ConfigWriter
}

export class ConfigActions implements ConfigService {
  private readonly parts: ConfigParts

  constructor(parts: ConfigParts) {
    this.parts = parts
  }

  get(): Config {
    return this.parts.config()
  }

  update(patch: readonly ConfigPatchItem[]): WriteResult {
    if (this.parts.db.isTransaction) return { ok: false, reason: UPDATE_IN_TRANSACTION }
    return this.parts.write(patch)
  }
}

/** The write-back of a core made without config.yaml: every update is refused. */
export function noConfigFile(): WriteResult {
  return { ok: false, reason: NO_CONFIG_FILE }
}
