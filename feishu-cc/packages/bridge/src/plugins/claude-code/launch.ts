// Starting a session in the background with `claude --bg`, a new one (`spawn`, spec §7.8) or one resumed (spec §7.7;
// resume.ts): the command run as `claude.command` says, or through the login shell by default, with the arguments
// appended (spec §3.4); `CLAUDE_CONFIG_DIR` set for the instance, or removed for the default one; 45 s at most. Only
// stdout is read, line by line, for the short id of the job; stderr is logged whole and never parsed, but to tell a
// directory the instance does not trust. A start that fails says why in Chinese, for the person (spec §7.8 "失败的原因
// 文字"), and the run's own words go to the log (`claude-code.spawn-failed`).

import { join, resolve } from 'node:path'
import type { AdapterAnswer, LaunchRequest } from '../../host/contract.ts'
import { expandHome } from '../../host/dirs.ts'
import type { Generation } from './generation.ts'
import type { ClaudeExit } from './plugin.ts'

/**
 * How long a run of `claude` may take (spec §3.4). Usually it takes a second; but the login shell now and then rebuilds
 * its completion cache first (zsh's `compinit`: 6 to 8 s measured, 14 s and more on a busy machine), and a shell killed
 * at that never gets the cache written, so the next one starts over. A removal, a resume and its watch (`ResumeWatch`)
 * together stay within the core's 2 minutes for a resume.
 */
export const RUN_LIMIT_MS = 45_000

/** The line of stdout a backgrounded session is told by, its job's short id the first group (spec §7.7, §7.8). */
export const BACKGROUNDED = /^backgrounded · ([0-9a-f]{8})( · .*)? \(/

/** What a background start is for: its log says so. */
export type Purpose = 'spawn' | 'resume'

/** A job started in the background, by its short id; or why it was not, for the person. */
export type Started = { readonly jobId: string } | { readonly failed: string }

/** `CLAUDE_CONFIG_DIR` for the instance of `configDir`: removed (null) for the default one, `<home>/.claude` (§3.4). */
export function instanceEnv(configDir: string, home: string): string | null {
  return resolve(configDir) === join(resolve(home), '.claude') ? null : resolve(configDir)
}

/** Runs `claude <args>` as the generation's command, in `cwd`, as `env` says; its job, or why it did not start. */
export async function background(
  generation: Generation,
  args: readonly string[],
  cwd: string,
  env: string | null,
  purpose: Purpose,
): Promise<Started> {
  const exit = await runCommand(generation, args, cwd, env)
  const jobId = exit.outcome === 'exited' && exit.code === 0 ? shortIdOf(exit.stdout) : undefined
  if (jobId !== undefined) return { jobId }
  const failed = failure(exit, cwd)
  const detail = { purpose, cwd, failed, ...howItEnded(exit), stderr: exit.stderr }
  generation.parts.log.write('warn', 'claude-code.spawn-failed', { detail })
  return { failed }
}

/**
 * Runs `claude <args>` as the generation's command, `input` on its stdin when given, logging it with its stderr whole
 * (`claude-code.ran`), but not what it was given: that is what the person and the session said.
 */
export async function runCommand(
  generation: Generation,
  args: readonly string[],
  cwd: string,
  env: string | null,
  input?: string,
): Promise<ClaudeExit> {
  const { claude, ports, log } = generation.parts
  const argv = [...(claude.command ?? ports.defaultCommand), ...args]
  const asked = input === undefined ? {} : { input }
  const exit = await ports.runClaude({ argv, cwd, configDir: env, timeoutMs: RUN_LIMIT_MS, ...asked })
  // A session's name begins with what the person said, which the log does not hold (spec §17): only its code goes in.
  const said = argv.map((arg, i) => (argv[i - 1] === '--name' ? arg.slice(-8) : arg))
  log.write('info', 'claude-code.ran', {
    detail: { argv: said, cwd, configDir: env, ...howItEnded(exit), stderr: exit.stderr },
  })
  return exit
}

/** How a run of `claude` ended, for the log: its exit code, or that it timed out. */
function howItEnded(exit: ClaudeExit): { readonly code: number | null } | { readonly timedOut: true } {
  return exit.outcome === 'exited' ? { code: exit.code } : { timedOut: true }
}

/** The short id of the first line of `stdout` that tells a backgrounded session; undefined when none does. */
export function shortIdOf(stdout: string): string | undefined {
  for (const line of stdout.split('\n')) {
    const found = BACKGROUNDED.exec(line)
    if (found !== null) return found[1]
  }
  return undefined
}

/**
 * Why a start that gave no job failed, for the person (spec §7.8): the directory not trusted by the instance; no end
 * within 45 s; or else its exit status and the last line of its stderr. The last, not the first: through the default
 * interactive login shell zsh first complains of its line editor (`(eval):1: can't change option: zle`, spec §7.7).
 */
export function failure(exit: ClaudeExit, cwd: string): string {
  if (exit.outcome === 'timedOut') return `启动 Claude Code 超过 ${String(RUN_LIMIT_MS / 1000)} 秒没有结果`
  const lines = exit.stderr.split('\n').filter((line) => line.trim() !== '')
  if (exit.code === 1 && lines.some((line) => line.startsWith('Workspace not trusted')))
    return `这个目录还没被 Claude Code 信任：先在电脑终端里进入 ${cwd} 运行一次 claude、接受信任提示，再新开`
  const code = exit.code === null ? '没有退出码' : `退出码 ${String(exit.code)}`
  const said = lines.at(-1)?.trim()
  return said === undefined ? `启动 Claude Code 失败（${code}）` : `启动 Claude Code 失败（${code}）：${said}`
}

/**
 * The `spawn` op (spec §7.8): `claude --bg --name <name>` in the directory asked, in the instance of the first of
 * `claude.config_dirs`, with no message; the job's short id is the launch ticket.
 */
export async function spawnSession(generation: Generation, request: LaunchRequest): Promise<AdapterAnswer> {
  const { claude, ports } = generation.parts
  const first = claude.config_dirs[0] ?? '~/.claude'
  const env = instanceEnv(expandHome(first, ports.home), ports.home)
  const started = await background(generation, ['--bg', '--name', request.name], request.cwd, env, 'spawn')
  return 'failed' in started ? started : { ticket: started.jobId }
}
