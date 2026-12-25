// Where the bridge keeps its files (spec §3.3). The command line derives the four directories from the home
// directory; the bridge itself takes them as arguments, so tests point it at a temporary directory.

import { join } from 'node:path'

/**
 * The directories the bridge is given: its state (the state store, run/), its configuration, its logs, and the cache
 * root, under which each plugin is given a directory of its own by name (spec §5.2 "工厂收到的东西", `cacheDir`). The
 * bridge makes the first three; the cache root and what is under it are made by the plugins that use them.
 */
export interface BridgeDirs {
  readonly state: string
  readonly config: string
  readonly logs: string
  readonly cache: string
}

/** The files of a running bridge, all in run/ under the state directory. */
export interface RunFiles {
  readonly dir: string
  /** The single-instance lock: a small SQLite database the running bridge holds an exclusive transaction on. */
  readonly lock: string
  /** The process ID of the bridge that holds the lock, for `feishu-cc status` to show; it decides nothing. */
  readonly pid: string
  readonly socket: string
  /** This run's admin token, which `feishu-cc` commands send to the admin endpoints. */
  readonly token: string
}

/** The directories of spec §3.3 under the home directory `home`. */
export function homeDirs(home: string): BridgeDirs {
  return {
    state: join(home, '.local', 'state', 'feishu-cc'),
    config: join(home, '.config', 'feishu-cc'),
    logs: join(home, 'Library', 'Logs', 'feishu-cc'),
    cache: join(home, 'Library', 'Caches', 'feishu-cc'),
  }
}

/** The configuration's file in the configuration directory (spec §3.3, §16.1): the one source of the configuration. */
export const CONFIG_FILE = 'config.yaml'

/** The state store in the state directory (spec §3.3); a corrupt one is set aside beside it. */
export function storeFile(stateDir: string): string {
  return join(stateDir, 'state.db')
}

export function runFiles(stateDir: string): RunFiles {
  const dir = join(stateDir, 'run')
  return {
    dir,
    lock: join(dir, 'lock.db'),
    pid: join(dir, 'bridge.pid'),
    socket: join(dir, 'bridge.sock'),
    token: join(dir, 'admin.token'),
  }
}
