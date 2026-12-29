// The machine as `feishu-cc install`, `uninstall` and `doctor` reach it (src/cli/machine.ts), faked: a temporary home
// directory, and answers for launchctl, security, the login shell and `claude`. Loading the LaunchAgent starts the
// pairing tests' bridge in this process (pair-world.ts), as launchd would start `feishu-cc run`, and unloading it stops
// it. What `launchctl print` says is laid out as macOS 27 prints it, nested fields of the same names included. Nothing
// here starts a process or leaves the temporary directory.

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runCli } from '../src/cli/cli.ts'
import { LABEL, LAUNCHCTL } from '../src/cli/launch-agent.ts'
import type { Machine } from '../src/cli/machine.ts'
import { type Clock, systemClock } from '../src/host/clock.ts'
import { homeDirs } from '../src/host/paths.ts'
import type { ClaudeExit, ClaudeRun } from '../src/plugins/claude-code/plugin.ts'
import { SECURITY } from '../src/plugins/feishu/keychain.ts'
import { openLoads } from './fixtures/open-loads.ts'
import { APP_ID, FakeClock, fakeEvents, scratch, until } from './helpers.ts'
import { inbound, message, PAIR_ROOT, PAIR_START, pairBridge } from './pair-world.ts'

/** The plugin root whose `claude-code` reports the processes a test sets (fixtures/open-loads.ts). */
const LOADS_ROOT = fileURLToPath(new URL('fixtures/loads-plugins/', import.meta.url))

/** The system clock a hundred times as fast: the commands wait on it, and their waits are counted, not timed. */
const FAST: Clock = {
  now: () => systemClock.now(),
  setTimeout: (fn, ms) => systemClock.setTimeout(fn, ms / 100),
}

export class FakeMachine implements Machine {
  readonly home: string
  readonly user = 'someone'
  readonly uid = 501
  readonly shell = '/bin/zsh'
  nodeVersion = 'v26.13.0'
  readonly nodePath = '/opt/node/bin/node'
  readonly entry = fileURLToPath(new URL('../src/cli/feishu-cc.ts', import.meta.url))
  readonly modDir = fileURLToPath(new URL('../../mod/', import.meta.url))
  configDirEnv: string | undefined = undefined
  interactive = true

  /** The secrets in the keychain, by App ID. */
  readonly secrets = new Set<string>()
  /** The PATH the login shell prints; undefined when it prints none. */
  path: string | undefined
  /** The config directories `claude auth status` says are logged in, as CLAUDE_CONFIG_DIR (null for the default). */
  readonly loggedIn = new Set<string | null>([null])
  /** What a run of `claude` answers instead of what it would, when set. */
  claudeFails: ClaudeExit | undefined = undefined
  /** What launchctl answers instead of what it would, when set. */
  launchctlFails: ClaudeExit | undefined = undefined
  /** Whether launchd has the service, and whether it runs. */
  loaded = false
  /** Whether loading the service starts a bridge; when not, it exits with 78 at once. */
  starts = true
  /** The command lines run, but for the looks at the service, and the environments of the shell's. */
  readonly ran: string[] = []
  readonly shellEnvs: NodeJS.ProcessEnv[] = []
  /** Starts and stops the bridge. */
  readonly bridge: { start(): Promise<unknown>; stop(): Promise<void> }

  constructor(home: string, bridge: { start(): Promise<unknown>; stop(): Promise<void> }) {
    this.home = home
    this.bridge = bridge
    this.path = `${home}/.local/bin:${home}/.local/state/fnm_multishells/1_2/bin:/usr/bin:/bin:/usr/bin`
  }

  async run({ argv, configDir }: ClaudeRun, env: NodeJS.ProcessEnv): Promise<ClaudeExit> {
    const [command, ...args] = argv
    if (command === LAUNCHCTL) return this.launchctl(args)
    if (command === SECURITY) return this.security(args)
    this.shellEnvs.push(env)
    if (args.includes('--version')) return this.claudeFails ?? exited(0, 'hello from .zshrc\n2.1.353 (Claude Code)\n')
    if (args.includes('auth')) return exited(0, `{\n  "loggedIn": ${String(this.loggedIn.has(configDir))}\n}\n`)
    return exited(0, this.path === undefined ? '' : `hello from .zshrc\n<<PATH ${this.path} PATH>>\n`)
  }

  attended(argv: readonly string[]): Promise<number | null> {
    this.ran.push(argv.join(' '))
    assert.equal(argv.at(-1), '-w', 'security is left to ask for the secret')
    this.secrets.add(argv[argv.indexOf('-a') + 1] ?? '')
    return Promise.resolve(0)
  }

  private security(args: readonly string[]): ClaudeExit {
    const appId = args[args.indexOf('-a') + 1] ?? ''
    const had = this.secrets.has(appId)
    if (args[0] === 'delete-generic-password') this.secrets.delete(appId)
    return had ? exited(0, 'keychain: "login"\n') : exited(44, '', 'could not be found in the keychain.')
  }

  private async launchctl(args: readonly string[]): Promise<ClaudeExit> {
    if (this.launchctlFails !== undefined) return this.launchctlFails
    if (args[0] === 'print') return this.loaded ? exited(0, this.printed()) : exited(113, 'Bad request.\n')
    this.ran.push(args.join(' '))
    if (args[0] === 'bootstrap') {
      assert.match(readFileSync(args[2] ?? '', 'utf8'), new RegExp(`<string>${LABEL}</string>`))
      this.loaded = true
      if (this.starts) await this.bridge.start()
    }
    if (args[0] === 'bootout') {
      if (this.starts) await this.bridge.stop()
      this.loaded = false
    }
    return exited(0, '')
  }

  private printed(): string {
    const own = this.starts
      ? `\tstate = running\n\tpid = ${String(process.pid)}\n\tlast exit code = (never exited)\n`
      : '\tstate = not running\n\truns = 1\n\tlast exit code = 78: EX_CONFIG\n'
    return `gui/501/${LABEL} = {\n\tactive count = 1\n${own}\n\tendpoints = {\n\t\tstate = nested\n\t\tpid = 1\n\t}\n}\n`
  }
}

export function exited(code: number, stdout: string, stderr = ''): ClaudeExit {
  return { outcome: 'exited', code, stdout, stderr }
}

/** A home with one Claude Code config directory that was used, `~/.claude`, on a fake machine whose bridge is fake. */
export function setupWorld(t: TestContext) {
  const home = scratch(t)
  const dirs = homeDirs(home)
  makeUsed(join(home, '.claude'))
  mkdirSync(join(home, 'work'))
  const bridgeClock = new FakeClock(PAIR_START)
  const machine = new FakeMachine(home, pairBridge(t, dirs, bridgeClock, [PAIR_ROOT, LOADS_ROOT]))
  openLoads.now = []
  const events = fakeEvents()
  const printed: string[] = []
  const print = (line: string): void => {
    printed.push(line)
  }
  const refuse = (): never => {
    throw new Error('these commands neither end the process nor write to a descriptor')
  }
  const ports = { dirs, events, clock: FAST, machine, exit: refuse, writeSync: refuse, print }
  /** `feishu-cc <args>`: its exit status, and what it printed. */
  const cli = async (...args: string[]) => {
    printed.length = 0
    const code = await runCli(args, ports)
    return { code, lines: [...printed], text: printed.join('\n') }
  }
  return {
    home,
    dirs,
    machine,
    cli,
    configFile: join(dirs.config, 'config.yaml'),
    /** `feishu-cc <args>`, the code it prints sent to the bot by `sender`. */
    pairing: async (sender: string, ...args: string[]) => {
      const ended = cli(...args)
      let code: string | undefined
      await until(() => {
        code = printed.map((line) => /^配对码：([0-9]{6})$/.exec(line)?.[1]).find((found) => found !== undefined)
        return code !== undefined
      })
      await inbound().claim(message(bridgeClock, `om_${sender}`, sender, code ?? ''))
      return ended
    },
  }
}

/** Makes `dir` a config directory Claude Code has run in, with a global configuration of its own. */
export function makeUsed(dir: string): void {
  mkdirSync(join(dir, 'projects'), { recursive: true })
  writeFileSync(join(dir, '.claude.json'), '{}')
}

export const INSTALL = ['install', '--app-id', APP_ID, '--dir', '~/work']
