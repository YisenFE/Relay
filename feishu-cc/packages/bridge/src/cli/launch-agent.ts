// The bridge's LaunchAgent (spec §3.3, §3.4): its plist, and starting, stopping and looking at it through `launchctl`.
//
// launchd starts it at login and whenever it exits other than 0. The bridge exits 0 when it was told to stop or when
// another bridge holds the lock, and starting it again then would be wrong; its faults exit other than 0. launchd kills
// a job 5 s after SIGTERM by default (measured on macOS 27), and the bridge gives itself 10 s to stop, so the plist
// asks for 15. What the bridge writes to stdout and stderr goes to launchd.log beside bridge.log: a line at each start,
// and why it ended when it could not say so in its own log. `feishu-cc doctor` shows its end when no bridge answers.

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Clock } from '../host/clock.ts'
import { writeWhole } from '../host/whole-file.ts'
import { type Machine, runSystem, succeeded, whyFailed } from './machine.ts'
import { SetupError } from './setup-error.ts'

export const LABEL = 'dev.feishu-cc.bridge'
export const LAUNCHCTL = '/bin/launchctl'
/** What launchd sends the bridge's stdout and stderr to, in the log directory. */
export const LAUNCHD_LOG = 'launchd.log'

/** What `launchctl print` exits with for a service it does not have. */
const NOT_LOADED = 113

/** How often, and how many times, the service is looked at while it stops: 20 s, over its ExitTimeOut. */
const LOOK_MS = 200
const LOOKS = 100

/** What the plist says that depends on the machine. */
export interface AgentSpec {
  readonly node: string
  readonly entry: string
  readonly home: string
  readonly path: string
  readonly logs: string
}

/** A service launchd has: whether it runs, its process, and how it last exited (null while it never did). */
export interface JobState {
  readonly running: boolean
  readonly pid: number | null
  readonly lastExit: string | null
}

export function plistFile(home: string): string {
  return join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`)
}

export function renderPlist({ node, entry, home, path, logs }: AgentSpec): string {
  const log = string(join(logs, LAUNCHD_LOG))
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by feishu-cc install. Do not edit: install writes it again. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  ${string(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${string(node)}
    ${string('--conditions=dreamux-source')}
    ${string(entry)}
    ${string('run')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    ${string(home)}
    <key>PATH</key>
    ${string(path)}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ExitTimeOut</key>
  <integer>15</integer>
  <key>StandardOutPath</key>
  ${log}
  <key>StandardErrorPath</key>
  ${log}
</dict>
</plist>
`
}

function string(value: string): string {
  return `<string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`
}

/** The PATH a plist of ours holds; undefined when it is not one of ours. */
export function pathIn(plist: string): string | undefined {
  const path = /<key>PATH<\/key>\s*<string>(.*)<\/string>/.exec(plist)?.[1]
  return path?.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
}

/** Reads what `launchctl print` says of a service: its own lines are those with one tab, the rest is nested. */
export function parsePrint(printed: string): JobState {
  const pid = field(printed, 'pid')
  const code = field(printed, 'last exit code')
  const exit = code === undefined || code === '(never exited)' ? undefined : `退出码 ${code}`
  const signal = field(printed, 'last terminating signal')
  return {
    running: field(printed, 'state') === 'running',
    pid: pid === undefined ? null : Number(pid),
    lastExit: exit ?? (signal === undefined ? null : `被信号结束（${signal}）`),
  }
}

function field(printed: string, name: string): string | undefined {
  return new RegExp(`^\\t${name} = (.*)$`, 'm').exec(printed)?.[1]
}

/** Resolves after `ms` on `clock`. */
export function pause(clock: Clock, ms: number): Promise<void> {
  return new Promise((resolve) => {
    clock.setTimeout(resolve, ms)
  })
}

export class LaunchAgent {
  readonly file: string
  private readonly machine: Machine
  private readonly clock: Clock
  private readonly domain: string

  constructor(machine: Machine, clock: Clock) {
    this.file = plistFile(machine.home)
    this.machine = machine
    this.clock = clock
    this.domain = `gui/${String(machine.uid)}`
  }

  /** The plist as it is on disk; undefined when there is none. */
  written(): string | undefined {
    return existsSync(this.file) ? readFileSync(this.file, 'utf8') : undefined
  }

  /** What launchd says of the service; undefined when it does not have it. */
  async state(): Promise<JobState | undefined> {
    const exit = await runSystem(this.machine, [LAUNCHCTL, 'print', `${this.domain}/${LABEL}`])
    if (exit.outcome === 'exited' && exit.code === NOT_LOADED) return undefined
    if (succeeded(exit)) return parsePrint(exit.stdout)
    throw new SetupError(`问不到 launchd：${whyFailed(exit)}`, '在这台电脑自己的终端里（不是远程登录）再运行一次。')
  }

  /** Has launchd stop the service and forget it, and waits until it has; false when it did not have it. */
  async stop(): Promise<boolean> {
    if ((await this.state()) === undefined) return false
    const exit = await runSystem(this.machine, [LAUNCHCTL, 'bootout', `${this.domain}/${LABEL}`])
    for (let looks = 0; looks < LOOKS; looks++) {
      if ((await this.state()) === undefined) return true
      await pause(this.clock, LOOK_MS)
    }
    throw new SetupError(`停不下来原来的桥接程序：${whyFailed(exit)}`, '过一会儿再运行一次；还不行就重启电脑。')
  }

  /** Writes the plist and has launchd start the service, which it must not have. */
  async start(plist: string): Promise<void> {
    mkdirSync(dirname(this.file), { recursive: true })
    writeWhole(this.file, plist, 0o644)
    // A service turned off by hand with `launchctl disable` stays off until enabled, and bootstrap then fails.
    await this.must(['enable', `${this.domain}/${LABEL}`])
    await this.must(['bootstrap', this.domain, this.file])
  }

  /** Deletes the plist. */
  remove(): void {
    rmSync(this.file, { force: true })
  }

  private async must(args: readonly string[]): Promise<void> {
    const exit = await runSystem(this.machine, [LAUNCHCTL, ...args])
    if (succeeded(exit)) return
    const what = `launchctl ${args.join(' ')} 失败：${whyFailed(exit)}`
    throw new SetupError(what, '在这台电脑自己的终端里（不是远程登录）再运行一次 feishu-cc install。')
  }
}
