// An in-memory Effects for testing the gate steps: files live in a map, and each command is answered by a handler
// that may write files the way the real tool would.
import { join, matchesGlob, relative } from 'node:path'
import type { Captured, Effects } from '../src/effects.ts'

export interface Call {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
}

/** The exit status, or what a captured command prints along with it. */
export type Handler = (call: Call, files: Map<string, string>) => number | null | Captured

export class FakeEffects implements Effects {
  readonly files = new Map<string, string>()
  readonly calls: Call[] = []
  readonly lines: string[] = []
  readonly emptied: string[] = []
  private readonly handler: Handler

  constructor(handler: Handler = () => 0) {
    this.handler = handler
  }

  run(command: string, args: readonly string[], cwd: string): number | null {
    return this.capture(command, args, cwd).status
  }

  capture(command: string, args: readonly string[], cwd: string): Captured {
    const call = { command, args, cwd }
    this.calls.push(call)
    const answer = this.handler(call, this.files)
    return typeof answer === 'object' && answer !== null ? answer : { status: answer, stdout: '' }
  }

  read(path: string): string | undefined {
    return this.files.get(path)
  }

  exists(path: string): boolean {
    return [...this.files.keys()].some((key) => key === path || key.startsWith(`${path}/`))
  }

  write(path: string, text: string): void {
    this.files.set(path, text)
  }

  remove(path: string): void {
    for (const key of this.files.keys()) if (key === path || key.startsWith(`${path}/`)) this.files.delete(key)
  }

  emptyDir(path: string): void {
    this.emptied.push(path)
    this.remove(path)
  }

  glob(pattern: string, cwd: string): string[] {
    const inside = [...this.files.keys()].filter((key) => key.startsWith(`${cwd}/`)).map((key) => relative(cwd, key))
    return inside.filter((path) => matchesGlob(path, pattern)).sort()
  }

  log(line: string): void {
    this.lines.push(line)
  }

  /** Every logged line joined, for matching a message anywhere in the output. */
  get output(): string {
    return this.lines.join('\n')
  }

  put(root: string, path: string, text: string): void {
    this.files.set(join(root, path), text)
  }
}
