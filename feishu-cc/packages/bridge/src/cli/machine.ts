// What `feishu-cc install`, `uninstall` and `doctor` reach the machine through (spec §3.5): the home directory they
// write under, and the two ways they run a command, `launchctl`, `security`, the login shell and `claude` among them.
// The tests give a temporary home and a fake that answers for those commands, so that nothing they do reaches the
// person's launchd, keychain or Claude Code.

import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { fileURLToPath } from 'node:url'
import { loginShell, runClaude } from '../plugins/claude-code/claude-run.ts'
import type { ClaudeExit, ClaudeRun } from '../plugins/claude-code/plugin.ts'

/** The PATH launchd gives when none is set, and what a PATH that could not be read falls back to. */
export const SYSTEM_PATH = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'

export interface Machine {
  readonly home: string
  readonly user: string
  readonly uid: number
  /** The account's login shell. */
  readonly shell: string
  /** This process's Node: its version, as process.version, and a path it stays at when Homebrew upgrades it. */
  readonly nodeVersion: string
  readonly nodePath: string
  /** The entry script of the feishu-cc command, and the folder of the mod, both of this checkout. */
  readonly entry: string
  readonly modDir: string
  /** CLAUDE_CONFIG_DIR as the command was started with. */
  readonly configDirEnv: string | undefined
  /** Whether a person is at the terminal, to type the App Secret. */
  readonly interactive: boolean
  /** Runs a command with stdin closed, its environment `env`; never rejects for what it did. */
  run(run: ClaudeRun, env: NodeJS.ProcessEnv): Promise<ClaudeExit>
  /** Runs a command on this terminal, so that it asks the person itself; its exit status, null without one. */
  attended(argv: readonly string[]): Promise<number | null>
}

/** This machine, for the account that runs the command. */
export function realMachine(): Machine {
  const { username, uid } = userInfo()
  return {
    home: homedir(),
    user: username,
    uid,
    shell: loginShell(),
    nodeVersion: process.version,
    nodePath: stableNode(process.execPath, nodeLinks(process.execPath)),
    entry: fileURLToPath(new URL('feishu-cc.ts', import.meta.url)),
    modDir: fileURLToPath(new URL('../../../mod/', import.meta.url)),
    configDirEnv: process.env['CLAUDE_CONFIG_DIR'],
    interactive: process.stdin.isTTY,
    run: runClaude,
    attended: runAttended,
  }
}

/** Where a link to the Node at `path` may be that an upgrade leaves: Homebrew's, and that of fnm's default version. */
export function nodeLinks(path: string): string[] {
  const fnm = /^(.*)\/node-versions\/[^/]+\/installation\/bin\/node$/.exec(realpathSync(path))
  const links = ['/opt/homebrew/bin/node', '/usr/local/bin/node']
  return fnm === null ? links : [...links, `${String(fnm[1])}/aliases/default/bin/node`]
}

/**
 * The first of `links` that leads to the Node at `path`, or `path`: Homebrew's Node and fnm's run from a directory
 * named by the version, which an upgrade may delete, while the link stays.
 */
export function stableNode(path: string, links: readonly string[]): string {
  const real = realpathSync(path)
  return links.find((link) => existsSync(link) && realpathSync(link) === real) ?? path
}

/** Runs `argv` with this process's terminal as its own; its exit status, null when it did not start or was ended. */
export function runAttended(argv: readonly string[]): Promise<number | null> {
  const [command = '', ...args] = argv
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit' })
    child.on('error', () => {
      resolve(null)
    })
    child.on('exit', resolve)
  })
}

/** Runs a system command to its end, within 30 s: `launchctl` or `security`. */
export function runSystem(machine: Machine, argv: readonly string[]): Promise<ClaudeExit> {
  return machine.run({ argv, cwd: machine.home, configDir: null, timeoutMs: 30_000 }, process.env)
}

/**
 * The environment a LaunchAgent of ours runs in: HOME and PATH as its plist sets them, and what launchd gives every
 * process of the account. What a terminal exported is not in it.
 */
export function launchdEnv(machine: Machine, path: string): NodeJS.ProcessEnv {
  const { home, user, shell } = machine
  return { HOME: home, PATH: path, USER: user, LOGNAME: user, SHELL: shell }
}

/** Prints PATH between marks, since what the person's shell prints as it starts comes before it. */
const PRINT_PATH = 'printf "\\n<<PATH %s PATH>>\\n" "$PATH"'

/**
 * The PATH of the LaunchAgent (spec §3.4 "launchd 环境"): this Node's directory, then the PATH of the person's login
 * shell started from nothing, so that what the terminal of this run added is not in it. The directories fnm makes for
 * one shell alone are left out: they are gone later. SYSTEM_PATH stands in for a shell that does not say, `told` false.
 */
export async function agentPath(
  machine: Machine,
  nodeDir: string,
): Promise<{ readonly path: string; readonly told: boolean }> {
  const argv = [machine.shell, '-i', '-l', '-c', PRINT_PATH]
  const run = { argv, cwd: machine.home, configDir: null, timeoutMs: 30_000 }
  const { stdout } = await machine.run(run, launchdEnv(machine, SYSTEM_PATH))
  const said = /<<PATH (.*) PATH>>/.exec(stdout)?.[1]
  const dirs = (said ?? SYSTEM_PATH).split(':').filter((dir) => dir !== '' && !dir.includes('/fnm_multishells/'))
  return { path: [...new Set([nodeDir, ...dirs])].join(':'), told: said !== undefined }
}

/** What a command wrote, for a line about its failure: its stderr, or how it ended. */
export function whyFailed(exit: ClaudeExit): string {
  if (exit.outcome === 'timedOut') return '超时没有结果'
  const said = exit.stderr.trim()
  return said === '' ? `退出码 ${String(exit.code)}` : said
}

/** Whether a command ran to its end and exited 0. */
export function succeeded(exit: ClaudeExit): boolean {
  return exit.outcome === 'exited' && exit.code === 0
}
