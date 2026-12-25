// The feishu-cc command's entry script run as a process of its own, as the end-to-end tests run it (feishu-cc.test.ts,
// feishu-cc-pair.test.ts): executed directly, so that its first line is what gives node the dreamux-source condition,
// with HOME pointed at a temporary directory, so that the paths of spec §3.3 all fall inside it.

import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { dirname } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { atEnd, type Hooks } from './helpers.ts'

export const ENTRY = fileURLToPath(new URL('../src/cli/feishu-cc.ts', import.meta.url))

export interface Child {
  readonly process: ChildProcess
  /** What it wrote so far, stdout and stderr together. */
  output(): string
  ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

/**
 * The environment of every child: HOME is the scratch directory, node is on PATH, and no NODE_OPTIONS leaks in; then
 * `more`.
 */
function environment(home: string, more: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { NODE_OPTIONS: _, ...rest } = process.env
  return { ...rest, HOME: home, PATH: `${dirname(process.execPath)}:${process.env['PATH'] ?? ''}`, ...more }
}

/**
 * Starts a child, with `more` in its environment, killed (and waited for) should the test end, passed or failed, with
 * it still running.
 */
export function start(
  t: Hooks,
  home: string,
  command: string,
  args: readonly string[],
  more: NodeJS.ProcessEnv = {},
): Child {
  const child = spawn(command, args, { env: environment(home, more), stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  const collect = (chunk: string): void => {
    output += chunk
  }
  child.stdout.setEncoding('utf8').on('data', collect)
  child.stderr.setEncoding('utf8').on('data', collect)
  const ended = once(child, 'exit').then(([code, signal]) => ({
    code: code as number | null,
    signal: signal as NodeJS.Signals | null,
  }))
  atEnd(t, async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGKILL')
    await ended
  })
  return { process: child, output: () => output, ended }
}

/** `feishu-cc <args>` to its end. */
export async function feishuCc(
  t: TestContext,
  home: string,
  ...args: string[]
): Promise<{ code: number | null; output: string }> {
  const child = start(t, home, ENTRY, args)
  const { code } = await child.ended
  return { code, output: child.output() }
}
