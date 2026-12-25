// The feishu-cc command on the person's PATH: a link in ~/.local/bin to this checkout's entry script, so that what every
// message tells them to run, `feishu-cc pair` and the rest, runs from any directory. Only where the login shell has
// ~/.local/bin on its PATH already; install changes no shell file.

import { lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export function linkFile(home: string): string {
  return join(home, '.local', 'bin', 'feishu-cc')
}

/** Links the command to `entry`; false, and nothing done, when ~/.local/bin is not on `path` or the name is taken. */
export function linkCommand(home: string, path: string, entry: string): boolean {
  const link = linkFile(home)
  if (!path.split(':').includes(join(home, '.local', 'bin'))) return false
  if (lstatSync(link, { throwIfNoEntry: false }) !== undefined && !unlinkCommand(home, entry)) return false
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(entry, link)
  return true
}

/** Deletes the link when it is one to a feishu-cc entry script, this checkout's or another's; whether it did. */
export function unlinkCommand(home: string, entry: string): boolean {
  const link = linkFile(home)
  if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() !== true) return false
  if (basename(readlinkSync(link)) !== basename(entry)) return false
  rmSync(link)
  return true
}
