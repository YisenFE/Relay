// Everything the gate steps do to the outside world, behind one interface: the steps take an Effects, the tests pass
// an in-memory one, and npm run check passes nodeEffects.

import { spawnSync } from 'node:child_process'
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface Captured {
  readonly status: number | null
  readonly stdout: string
}

export interface Effects {
  /** Runs a command with its output shown; its exit status, or null when a signal ended it. */
  run(command: string, args: readonly string[], cwd: string): number | null
  /** Runs a command with its standard error shown; its exit status and standard output. */
  capture(command: string, args: readonly string[], cwd: string): Captured
  /** The file's text, or undefined when there is no such file. */
  read(path: string): string | undefined
  /** Whether a file or directory is at `path`. */
  exists(path: string): boolean
  /** Writes the file, creating missing directories. */
  write(path: string, text: string): void
  /** Deletes a file or directory; one that is already gone is fine. */
  remove(path: string): void
  /** Leaves an empty directory at `path`. */
  emptyDir(path: string): void
  /** The files matching `pattern` under `cwd`, relative to it, sorted. */
  glob(pattern: string, cwd: string): string[]
  log(line: string): void
}

function run(command: string, args: readonly string[], cwd: string): number | null {
  return spawnSync(command, args, { cwd, stdio: 'inherit' }).status
}

function capture(command: string, args: readonly string[], cwd: string): Captured {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: Number.POSITIVE_INFINITY,
  })
  return { status: result.status, stdout: result.stdout }
}

function read(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}

function exists(path: string): boolean {
  return existsSync(path)
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function remove(path: string): void {
  rmSync(path, { recursive: true, force: true })
}

function emptyDir(path: string): void {
  remove(path)
  mkdirSync(path, { recursive: true })
}

function glob(pattern: string, cwd: string): string[] {
  return globSync(pattern, { cwd }).sort()
}

function log(line: string): void {
  console.log(line)
}

export const nodeEffects: Effects = { run, capture, read, exists, write, remove, emptyDir, glob, log }
