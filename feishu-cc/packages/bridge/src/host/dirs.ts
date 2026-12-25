// Directories as the configuration names them (spec §16.2, §17): `~` for the home directory, and whether one is in another.

import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** `dir` of the configuration as a path: `~` the account's home. */
export function expandHome(dir: string, home: string): string {
  if (dir === '~') return resolve(home)
  return resolve(dir.startsWith('~/') ? join(home, dir.slice(2)) : dir)
}

/** Whether the directory `cwd` is `dir`, as the configuration names it, or in it, wherever links on either side lead. */
export function isWithin(cwd: string, dir: string, home: string): boolean {
  const way = relative(realDir(expandHome(dir, home)), realDir(resolve(cwd)))
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way)
}

/** `path` with its links followed; of one that is not there, those of the part that is. */
function realDir(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    const above = dirname(path)
    return above === path ? path : join(realDir(above), basename(path))
  }
}
