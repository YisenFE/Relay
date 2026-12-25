// Writing a file so that whoever reads it sees the old one or the new one, whole: config.yaml (spec §16.1 "写回"),
// install.json, which the bridge reads at every request (spec §3.3), the LaunchAgent and the installed mod's files.

import { existsSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/**
 * Writes `text` to a temporary file beside `path`, with `mode`, and renames it over `path`. One name per process is
 * enough: it runs synchronously, and leaves no temporary file behind, renamed or removed. A write the directory refuses
 * throws its own error, not one of the removal of a file it never made. A `path` that is a link stays one, and the file
 * it leads to is written: people keep config.yaml in a repository of their own.
 */
export function writeWhole(path: string, text: string, mode: number): void {
  const file = existsSync(path) ? realpathSync(path) : path
  const temp = join(dirname(file), `.${basename(file)}.tmp-${String(process.pid)}`)
  try {
    writeFileSync(temp, text, { mode, flag: 'wx' })
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}
