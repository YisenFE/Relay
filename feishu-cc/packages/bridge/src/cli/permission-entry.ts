// The permission hook's entry in Claude Code's own settings.json (spec §7.6): a command hook on PermissionRequest that
// runs `feishu-cc hook permission-request` from this checkout. `install` puts it in, `doctor` looks at it, `uninstall`
// takes it out. The rest of the file is the person's: it is parsed and written back with its keys in their order and its
// indentation, through a link to where that leads, whole (whole-file.ts), after a copy of it was kept.

import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeWhole } from '../host/whole-file.ts'
import type { Machine } from './machine.ts'
import { realOf } from './mod-files.ts'
import { SetupError } from './setup-error.ts'

/** How long Claude Code lets the hook wait for the person, in seconds: a day (spec §7.6). */
const TIMEOUT_S = 86_400

/** A command line `install` wrote, from this checkout or another. */
const OURS = /feishu-cc\.ts'? hook permission-request$/

type Fields = Readonly<Record<string, unknown>>

/** The hook as this checkout, run by this Node, has it: both by their whole paths, since a hook's PATH is the session's. */
function entryOf({ nodePath, entry }: Machine): Fields {
  const command = `${quoted(nodePath)} --conditions=dreamux-source ${quoted(entry)} hook permission-request`
  return { type: 'command', command, timeout: TIMEOUT_S }
}

function quoted(path: string): string {
  return `'${path.replaceAll("'", `'\\''`)}'`
}

/** The settings files of `configDirs`, each once: two directories may share one by a link. */
export function settingsFiles(configDirs: readonly string[]): string[] {
  const files = configDirs.filter((dir) => existsSync(dir)).map((dir) => join(realpathSync(dir), 'settings.json'))
  return [...new Set(files.map(realOf))]
}

/** What the settings file holds; `install` reads it before it changes anything, since a broken one is the person's. */
export function readClaudeSettings(file: string): Fields {
  if (!existsSync(file)) return {}
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return { ...value }
  } catch {
    // Said below, as for a value of another kind.
  }
  throw new SetupError(`Claude Code 的设置文件 ${file} 不是有效的 JSON`, '改好它，再运行一次。')
}

/** Whether the file has the hook: not at all, another than this checkout's, or this one, once. */
export function hookState(file: string, machine: Machine): 'missing' | 'different' | 'same' {
  const found = groupsOf(readClaudeSettings(file)).flatMap(hooksIn).filter(isOurs)
  if (found.length === 0) return 'missing'
  return JSON.stringify(found) === JSON.stringify([entryOf(machine)]) ? 'same' : 'different'
}

/** Puts the hook into the file, in place of any earlier one of ours; whether it had to, the file then copied to `backup`. */
export function addHook(file: string, machine: Machine, backup: string): boolean {
  if (hookState(file, machine) === 'same') return false
  const settings = readClaudeSettings(file)
  write(file, withGroups(settings, [...othersIn(settings), { hooks: [entryOf(machine)] }]), backup)
  return true
}

/** Takes the hook out of the file, and what held nothing else; whether there was one. */
export function removeHook(file: string, backup: string): boolean {
  const settings = readClaudeSettings(file)
  if (!groupsOf(settings).flatMap(hooksIn).some(isOurs)) return false
  write(file, withGroups(settings, othersIn(settings)), backup)
  return true
}

/** The groups of PermissionRequest without ours; one that held nothing else goes with it. */
function othersIn(settings: Fields): unknown[] {
  return groupsOf(settings).flatMap((group) => {
    const hooks = hooksIn(group)
    const others = hooks.filter((hook) => !isOurs(hook))
    if (others.length === hooks.length) return [group]
    return others.length === 0 ? [] : [{ ...fieldsOf(group), hooks: others }]
  })
}

function withGroups(settings: Fields, groups: readonly unknown[]): Fields {
  const { PermissionRequest: _, ...events } = fieldsOf(settings['hooks'])
  if (groups.length > 0) return { ...settings, hooks: { ...fieldsOf(settings['hooks']), PermissionRequest: groups } }
  if (Object.keys(events).length > 0) return { ...settings, hooks: events }
  const { hooks: __, ...rest } = settings
  return rest
}

function groupsOf(settings: Fields): readonly unknown[] {
  return listOf(fieldsOf(settings['hooks'])['PermissionRequest'])
}

function hooksIn(group: unknown): readonly unknown[] {
  return listOf(fieldsOf(group)['hooks'])
}

function isOurs(hook: unknown): boolean {
  const { command } = fieldsOf(hook)
  return typeof command === 'string' && OURS.test(command)
}

/** Where a run of a command keeps the settings files it changes: a directory of its own beside config.yaml. */
export function backupDir(configDir: string, now: number): string {
  return join(configDir, 'backup', new Date(now).toISOString().replace(/[-:]|\.\d+/g, ''))
}

function write(file: string, settings: Fields, backup: string): void {
  const before = existsSync(file) ? readFileSync(file, 'utf8') : undefined
  if (before !== undefined) {
    mkdirSync(backup, { recursive: true, mode: 0o700 })
    writeWhole(join(backup, file.slice(1).replaceAll('/', '-')), before, 0o600)
  }
  const indent = /^\{\r?\n([ \t]+)"/.exec(before ?? '')?.[1] ?? '  '
  const end = before === undefined || before.endsWith('\n') ? '\n' : ''
  const mode = before === undefined ? 0o600 : statSync(file).mode & 0o777
  writeWhole(file, `${JSON.stringify(settings, undefined, indent)}${end}`, mode)
}

function fieldsOf(value: unknown): Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : {}
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}
