// The real shells of the `claude-code` plugin's ports to Claude Code's command (spec §3.4, §7.7, §7.8): running
// `claude` in a child process, and reading a background job's `<configDir>/jobs/<jobId>/state.json`. And the default
// command, made from the account's login shell when `claude.command` is not written (spec §16.2). The tests run them
// on fake commands and directories of their own, never on Claude Code.

import { type ChildProcessByStdio, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { ClaudeExit, ClaudeRun } from './plugin.ts'

/** The login shell when the account names none, or cannot be read (spec §3.4). */
export const FALLBACK_SHELL = '/bin/zsh'

/**
 * The command `claude` runs with by default (spec §3.4): through the account's interactive login shell, so that a
 * function or alias the person gave `claude` there works as in their terminal, the arguments appended after it passed
 * on as they are, each whole.
 */
export function defaultCommand(shell: string): string[] {
  return inLoginShell(shell, 'claude "$@"', 'claude')
}

/** `script` run by the interactive login shell `shell`, as `name`; the arguments appended after it are its `$@`. */
export function inLoginShell(shell: string, script: string, name: string): string[] {
  return [shell, '-i', '-l', '-c', script, name]
}

/** The account's login shell, as its record has it, not $SHELL (empty under launchd); FALLBACK_SHELL without one. */
export function loginShell(account: () => { readonly shell: string | null } = userInfo): string {
  try {
    const { shell } = account()
    return shell === null || shell === '' ? FALLBACK_SHELL : shell
  } catch {
    return FALLBACK_SHELL
  }
}

/**
 * How long after the command exited its output is still read, when something it left running holds it open: what the
 * command itself wrote is in the pipe by then.
 */
export const DRAIN_MS = 500

/**
 * Runs `run.argv` in `run.cwd`, `run.input` on its stdin, or /dev/null without, CLAUDE_CONFIG_DIR set as
 * `run.configDir` says, in a process group of its own, the rest of its environment `env`, the bridge's own unless given. It ends with how the command exited and what it wrote; one that cannot be started exits with no status,
 * node's reason on its stderr. Past `run.timeoutMs` it is timed out at once, with what it wrote so far, and its whole
 * group is killed: a shell's `claude` may outlive the shell. Once the command exited it is no longer timed: it ends when
 * its output closes, or DRAIN_MS after, whatever still holds that open (a process the shell's startup files left in the
 * background, which is left running).
 */
export function runClaude(run: ClaudeRun, env: NodeJS.ProcessEnv = process.env): Promise<ClaudeExit> {
  const [command = '', ...args] = run.argv
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: run.cwd,
      env: environment(run.configDir, env),
      stdio: [run.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      detached: true,
    }) as ChildProcessByStdio<Writable | null, Readable, Readable>
    // One that ends without reading it all breaks the pipe: how it exited says what went wrong.
    child.stdin?.on('error', () => undefined).end(run.input)
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
    })
    const timer = setTimeout(() => {
      killGroup(child.pid)
      resolve({ outcome: 'timedOut', stdout, stderr })
    }, run.timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ outcome: 'exited', code: null, stdout, stderr: `${stderr}${error.message}` })
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      const ended = (): void => {
        clearTimeout(drain)
        child.stdout.destroy()
        child.stderr.destroy()
        resolve({ outcome: 'exited', code, stdout, stderr })
      }
      const drain = setTimeout(ended, DRAIN_MS)
      child.on('close', ended)
    })
  })
}

/** `base` with CLAUDE_CONFIG_DIR set to `configDir`, or removed when it is null (spec §3.4). */
function environment(configDir: string | null, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base }
  if (configDir === null) delete env['CLAUDE_CONFIG_DIR']
  else env['CLAUDE_CONFIG_DIR'] = configDir
  return env
}

/** Kills the process group `pid` leads; nothing when it is gone already. */
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // The group ended on its own.
  }
}

/** `<configDir>/jobs/<jobId>/state.json` as parsed; undefined when it cannot be read, is no JSON or not an object. */
export function readJob(configDir: string, jobId: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(configDir, 'jobs', jobId, 'state.json'), 'utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}
