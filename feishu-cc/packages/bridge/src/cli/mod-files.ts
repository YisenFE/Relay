// The mod's copy in each config directory (spec §3.3 "mod 安装位置", §7.1), as `feishu-cc install` writes it, `doctor`
// compares it and `uninstall` deletes it: the files of MOD_FILES, and the generated INSTALL_CONFIG_FILE.

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { INSTALL_CONFIG_FILE, type InstallConfig, MOD_FILES, renderInstallConfig } from '@feishu-cc/mod/install'
import { writeWhole } from '../host/whole-file.ts'
import { SetupError } from './setup-error.ts'

/** The file by which Claude Code takes the folder for a plugin: written last, so that it never loads half a mod. */
const MANIFEST = '.claude-plugin/plugin.json'

/** The folders in which a file that is not ours is one an earlier version had. */
const OURS = ['src', 'hooks']

/** Where the mod is in the config directory `configDir`. */
export function modFolder(configDir: string): string {
  return join(configDir, 'skills', 'feishu-cc')
}

/** What the mod's folder holds for `config`, by path, in the order it is written; the mod's own files from `modDir`. */
export function modFiles(modDir: string, config: InstallConfig): ReadonlyMap<string, string> {
  const files = new Map([[INSTALL_CONFIG_FILE, renderInstallConfig(config)]])
  const copied = MOD_FILES.filter((file) => file !== MANIFEST)
  for (const file of [...copied, MANIFEST]) files.set(file, readFileSync(join(modDir, file), 'utf8'))
  return files
}

/**
 * Makes the mod's folder in `configDir` hold `files`; how many files it wrote or deleted. A file already right is left
 * alone, so that installing again over the same version changes nothing under running sessions. Each is written whole
 * beside its place and nothing is staged in skills/, where Claude Code would take it for another plugin.
 */
export function installMod(configDir: string, files: ReadonlyMap<string, string>): number {
  const folder = modFolder(configDir)
  let changed = 0
  for (const [file, text] of files) {
    const path = join(folder, file)
    if (textOf(path) === text) continue
    mkdirSync(dirname(path), { recursive: true })
    writeWhole(path, text, file === INSTALL_CONFIG_FILE ? 0o600 : 0o644)
    changed += 1
  }
  const old = leftovers(folder, files)
  for (const file of old) rmSync(join(folder, file), { recursive: true })
  return changed + old.length
}

/**
 * Refuses a mod folder that is a link, as a developer's to a checkout is: installing would write into what it leads to;
 * and one that holds something else, a skill of the person's own of the same name.
 */
export function refuseTaken(configDir: string): void {
  const folder = modFolder(configDir)
  const found = lstatSync(folder, { throwIfNoEntry: false })
  if (found?.isSymbolicLink() === true)
    throw new SetupError(`${folder} 是一个链接，不往它指的地方写`, '删掉这个链接，再运行一次 feishu-cc install。')
  if (found !== undefined && !isOurs(folder))
    throw new SetupError(`${folder} 里是别的东西，不覆盖`, '把它改名或挪走，再运行一次 feishu-cc install。')
}

/** Whether `folder` is the mod: whole, damaged, or as an install cut short leaves it, with nothing written yet. */
function isOurs(folder: string): boolean {
  if (existsSync(join(folder, INSTALL_CONFIG_FILE)) || textOf(join(folder, MANIFEST))?.includes('"name": "feishu-cc"'))
    return true
  if (!lstatSync(folder).isDirectory()) return false
  const holds = readdirSync(folder, { recursive: true })
  return holds.length === 0 || (holds.length === 1 && holds[0] === dirname(INSTALL_CONFIG_FILE))
}

/** Where `path` leads through every link on its way, there yet or not: two directories with one real path are one. */
export function realOf(path: string): string {
  if (existsSync(path)) return realpathSync(path)
  const parent = dirname(path)
  if (parent === path) return path
  const link = lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true
  return link ? realOf(resolve(parent, readlinkSync(path))) : join(realOf(parent), basename(path))
}

/** Whether the mod in `configDir` is `files`: not there, other than they are, or the same. */
export function modState(configDir: string, files: ReadonlyMap<string, string>): 'missing' | 'different' | 'same' {
  const folder = modFolder(configDir)
  if (!existsSync(join(folder, MANIFEST))) return 'missing'
  const same = [...files].every(([file, text]) => textOf(join(folder, file)) === text)
  return same && leftovers(folder, files).length === 0 ? 'same' : 'different'
}

/** Deletes the mod's folder in `configDir`; whether there was one. What is there and not the mod, or a link, stays. */
export function removeMod(configDir: string): boolean {
  const folder = modFolder(configDir)
  const found = lstatSync(folder, { throwIfNoEntry: false })
  if (found === undefined || found.isSymbolicLink() || !isOurs(folder)) return false
  rmSync(folder, { recursive: true })
  return true
}

/** The files under src/ and hooks/ in `folder` that `files` does not name. */
function leftovers(folder: string, files: ReadonlyMap<string, string>): string[] {
  return OURS.filter((dir) => existsSync(join(folder, dir)))
    .flatMap((dir) => readdirSync(join(folder, dir)).map((name) => `${dir}/${name}`))
    .filter((file) => !files.has(file))
}

function textOf(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}
