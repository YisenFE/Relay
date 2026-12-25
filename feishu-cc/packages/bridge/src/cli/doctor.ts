// `feishu-cc doctor` (spec §3.5): what of the installation is right and what is wrong, a line each, and under what is
// wrong the way to put it right. It changes nothing. A line that cannot be told, because it hangs on another that is
// wrong, says so and counts as neither. It ends with 0 when nothing is wrong, with 1 when something is.
//
// What launchd's environment changes is looked at as the bridge there has it: the App Secret by whether the bridge
// launchd started could read it, and `claude` run the way the bridge runs it, with the environment its LaunchAgent
// gives and none of the terminal's (spec §3.4 "launchd 环境").

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../host/config-schema.ts'
import { expandHome } from '../host/dirs.ts'
import { type BridgeDirs, CONFIG_FILE, runFiles } from '../host/paths.ts'
import { meetsNodeRequirement } from '../index.ts'
import { defaultCommand } from '../plugins/claude-code/claude-run.ts'
import { instanceEnv, RUN_LIMIT_MS } from '../plugins/claude-code/launch.ts'
import type { ClaudeExit } from '../plugins/claude-code/plugin.ts'
import { NOT_FOUND, SECURITY, SERVICE } from '../plugins/feishu/keychain.ts'
import { type BridgeView, type FeishuView, viewBridge } from './bridge-view.ts'
import { DOWN_FIX, REFUSED_FIX, type SetupPorts } from './install.ts'
import { type JobState, LaunchAgent, LAUNCHD_LOG, pathIn, renderPlist } from './launch-agent.ts'
import { launchdEnv, type Machine, runSystem, SYSTEM_PATH, succeeded, whyFailed } from './machine.ts'
import { modFiles, modState } from './mod-files.ts'
import { hookState, settingsFiles } from './permission-entry.ts'
import { configDirsOf, NO_DIRS, type Installation, readInstallation, readSettings } from './settings.ts'
import { messageOf, SetupError, untilStopped } from './setup-error.ts'

/** A line of the report: right, wrong with what to do about it, or not to be told now. */
type Line =
  | { readonly kind: 'right' | 'unknown'; readonly text: string }
  | { readonly kind: 'wrong'; readonly text: string; readonly fix: string }

const INSTALL = '运行 feishu-cc install。'

/** How many of the last lines of launchd.log go with a bridge that does not answer. */
const LOG_TAIL = 5

export function doctorCommand(ports: SetupPorts): Promise<number> {
  return untilStopped(ports.print, 'doctor', () => doctor(ports))
}

async function doctor(ports: SetupPorts): Promise<number> {
  const facts = await gather(ports)
  const lines = [...(await bridgeLines(facts)), ...(await claudeLines(facts))]
  for (const line of lines) for (const printed of printedLines(line)) ports.print(printed)
  const wrong = lines.filter((line) => line.kind === 'wrong').length
  ports.print(wrong === 0 ? '没有发现问题。' : `${String(wrong)} 处有问题，照 → 后面的做。`)
  return wrong === 0 ? 0 : 1
}

/** What the lines are told from: the files install wrote, what launchd says, and what the running bridge answers. */
interface Facts {
  readonly dirs: BridgeDirs
  readonly machine: Machine
  readonly settings: ReturnType<typeof readSettings>
  readonly config: Config | undefined
  readonly plist: string | undefined
  readonly job: JobState | undefined
  readonly view: BridgeView | undefined
  /** What went wrong asking launchd, and asking the bridge: a line in place of each one's own. */
  readonly jobTrouble: Line | undefined
  readonly viewTrouble: Line | undefined
}

async function gather({ dirs, machine, clock }: SetupPorts): Promise<Facts> {
  const settings = readSettings(dirs)
  const agent = new LaunchAgent(machine, clock)
  const job = await asked(agent.state())
  const view = await asked(viewBridge(runFiles(dirs.state)))
  const config = 'config' in settings ? settings.config : undefined
  const told = { job: job.got, view: view.got, jobTrouble: job.trouble, viewTrouble: view.trouble }
  return { dirs, machine, settings, config, plist: agent.written(), ...told }
}

/** What `asking` gives; or the line of why it failed, so that the rest of the report is still made. */
async function asked<T>(asking: Promise<T>): Promise<{ readonly got?: T; readonly trouble?: Line }> {
  try {
    return { got: await asking }
  } catch (error) {
    return { trouble: bad(messageOf(error), error instanceof SetupError ? error.fix : INSTALL) }
  }
}

/** The lines from Node to pairing. */
async function bridgeLines(facts: Facts): Promise<Line[]> {
  const { dirs, machine, settings, config, view, jobTrouble, viewTrouble } = facts
  return [
    nodeLine(machine),
    'problem' in settings ? bad(settings.problem, `改好它，或者${INSTALL}`) : good(configText(dirs)),
    ...(config === undefined ? [] : [await secretLine(facts, config.feishu.app_id)]),
    jobTrouble ?? agentLine(facts),
    viewTrouble ?? bridgeLine(facts),
    ...troubleLines(view),
    view === undefined || view.stalled !== null ? unknown('飞书连接：要等桥接程序正常运行') : feishuLine(view.feishu),
    ...(config === undefined ? [] : [pairedLine(config), scopeLine(config, facts.machine)]),
  ]
}

/** What a running bridge does not do that it should: a configuration it did not take, plugins that do not run. */
function troubleLines(view: BridgeView | undefined): Line[] {
  if (view === undefined) return []
  const rejected = view.rejected === null ? [] : [bad(view.rejected, '改好配置；改对了会自己生效。')]
  return [...rejected, ...view.idle.map((line) => bad(line, '用 feishu-cc logs 看它的错误；改好后重新运行 install。'))]
}

/** The `claude` command, then each config directory: its mod, and its login once the command runs. */
async function claudeLines({ dirs, machine, config, plist }: Facts): Promise<Line[]> {
  const env = launchdEnv(machine, pathIn(plist ?? '') ?? SYSTEM_PATH)
  const command = config?.claude.command ?? defaultCommand(machine.shell)
  const claude = claudeLine(command, await runAsBridge(machine, [...command, '--version'], null, env))
  const lines = [claude]
  const installation = readInstallation(dirs)
  const listed = config === undefined ? [] : configDirsOf(config, machine.home)
  for (const configDir of new Set([...listed, ...installation.configDirs])) {
    // Nothing is run for a directory that is not there: `claude` would make it, and a new instance with it.
    if (!existsSync(configDir)) {
      lines.push(bad(`配置目录：${configDir} 不在`, `改好配置里的 claude.config_dirs，再${INSTALL}`))
      continue
    }
    lines.push(modLine(machine, dirs, installation, configDir, listed))
    lines.push(...settingsFiles([configDir]).map((file) => hookLine(file, machine)))
    if (claude.kind !== 'right') lines.push(unknown(`登录：${configDir} 要等 claude 命令能跑`))
    else {
      const argv = [...command, 'auth', 'status']
      const exit = await runAsBridge(machine, argv, instanceEnv(configDir, machine.home), env)
      lines.push(loginLine(configDir, exit, machine))
    }
  }
  return lines
}

function good(text: string): Line {
  return { kind: 'right', text }
}

function unknown(text: string): Line {
  return { kind: 'unknown', text }
}

function bad(text: string, fix: string): Line {
  return { kind: 'wrong', text, fix }
}

function printedLines(line: Line): string[] {
  if (line.kind === 'wrong') return [`✗ ${line.text}`, `  → ${line.fix}`]
  return [`${line.kind === 'right' ? '✓' : '-'} ${line.text}`]
}

function nodeLine({ nodeVersion, nodePath }: Machine): Line {
  if (meetsNodeRequirement(nodeVersion)) return good(`Node：${nodeVersion}，${nodePath}`)
  return bad(`Node：${nodeVersion} 太旧，要 26 或更新的`, `装好新的 Node，再${INSTALL}`)
}

function configText(dirs: BridgeDirs): string {
  return `配置：${join(dirs.config, CONFIG_FILE)}`
}

/**
 * The App Secret as launchd's bridge reads it: a `feishu` plugin that runs has read it, and one that does not says so
 * when the keychain is why. Without that bridge, only whether the keychain has it, asked from here.
 */
async function secretLine(facts: Facts, appId: string): Promise<Line> {
  const feishu = feishuOfLaunchd(facts)
  if (feishu !== undefined && feishu.kind !== 'down') return good('App Secret：launchd 启动的桥接程序从钥匙串读到了')
  if (feishu?.line.includes('钥匙串') === true) return bad(`App Secret：${feishu.line}`, DOWN_FIX)
  return keptLine(facts.machine, appId)
}

/**
 * How `feishu` stands in the bridge launchd started; undefined without that bridge, and for one that did not take the
 * configuration on disk: it may run on another App ID's secret.
 */
function feishuOfLaunchd({ job, view }: Facts): FeishuView | undefined {
  if (view === undefined || view.pid !== job?.pid || view.rejected !== null) return undefined
  return view.feishu
}

/** Whether the keychain has the App Secret, asked from here; it is not read, so nothing asks to allow it. */
async function keptLine(machine: Machine, appId: string): Promise<Line> {
  const exit = await runSystem(machine, [SECURITY, 'find-generic-password', '-s', SERVICE, '-a', appId])
  if (succeeded(exit))
    return unknown('App Secret：钥匙串里有；launchd 下读不读得到，要等它启动的桥接程序和飞书插件起来')
  if (exit.outcome === 'exited' && exit.code === NOT_FOUND)
    return bad(`App Secret：钥匙串里没有 ${SERVICE} / ${appId}`, `${INSTALL}它会请你输入。`)
  return bad(`App Secret：看不了钥匙串：${whyFailed(exit)}`, '解锁钥匙串（登录电脑）再试。')
}

/** The LaunchAgent: written as this checkout would write it, but for PATH, which was the shell's then; and loaded. */
function agentLine({ machine, dirs, plist, job }: Facts): Line {
  if (plist === undefined) return bad('LaunchAgent：没有装', INSTALL)
  const { nodePath: node, entry, home } = machine
  const expected = renderPlist({ node, entry, home, path: pathIn(plist) ?? '', logs: dirs.logs })
  if (plist !== expected) return bad('LaunchAgent：和这份代码、这个 Node 要写的不一样', INSTALL)
  if (job === undefined) return bad('LaunchAgent：文件在，但 launchd 没有加载它', INSTALL)
  if (job.running) return good(`LaunchAgent：在运行，进程号 ${String(job.pid)}`)
  return bad(`LaunchAgent：没在运行，上次${job.lastExit ?? '还没启动过'}`, INSTALL)
}

function bridgeLine({ dirs, job, view }: Facts): Line {
  if (view === undefined) {
    const tail = logTail(join(dirs.logs, LAUNCHD_LOG)).map((line) => `\n    ${line}`)
    const said = tail.length === 0 ? '' : `。它最后的输出：${tail.join('')}`
    return bad(`桥接程序：没有回答${said}`, `${INSTALL}还不行就用 feishu-cc logs 看日志。`)
  }
  if (view.stalled !== null) return bad(`桥接程序：停工了：${view.stalled}`, '处理好这个原因；改的是配置就不用重启。')
  if (view.pid === job?.pid) return good(`桥接程序：在回答，进程号 ${String(view.pid)}`)
  const fix = `在运行它的终端里按 Ctrl-C 停掉，再${INSTALL}`
  return bad(`桥接程序：在回答的是手动启动的那个，进程号 ${String(view.pid)}`, fix)
}

function logTail(file: string): string[] {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-LOG_TAIL)
}

function feishuLine({ kind, line }: FeishuView): Line {
  switch (kind) {
    case 'connected':
      return good(line)
    case 'connecting':
      return unknown(`${line}；过一会儿再运行一次 feishu-cc doctor`)
    case 'offline':
      return bad(line, '检查这台电脑的网络；连上后会自己恢复。')
    case 'refused':
      return bad(line, REFUSED_FIX)
    case 'down':
      return bad(line, DOWN_FIX)
  }
}

function pairedLine(config: Config): Line {
  const { allowlist } = config.security
  if (allowlist.length > 0) return good(`配对：${allowlist.join('、')}`)
  return bad('配对：还没有配对，飞书里发的话没人收', '运行 feishu-cc pair。')
}

/** The directories whose sessions may go to Feishu: some, and each there. */
function scopeLine(config: Config, { home }: Machine): Line {
  const { dirs } = config.security
  if (dirs.length === 0) return bad(NO_DIRS, '写好存盘，几秒内生效。')
  const absent = dirs.filter((dir) => !existsSync(expandHome(dir, home)))
  if (absent.length === 0) return good(`进飞书的目录：${dirs.join('、')}`)
  return bad(`进飞书的目录：${absent.join('、')} 不在`, '改好配置里的 security.dirs。')
}

/** Runs `argv` as the bridge under launchd runs `claude`, its environment and its time limit (spec §3.4). */
function runAsBridge(
  machine: Machine,
  argv: readonly string[],
  configDir: string | null,
  env: NodeJS.ProcessEnv,
): Promise<ClaudeExit> {
  return machine.run({ argv, cwd: machine.home, configDir, timeoutMs: RUN_LIMIT_MS }, env)
}

function claudeLine(command: readonly string[], exit: ClaudeExit): Line {
  const shown = command.map((part) => (/^[\w./-]+$/.test(part) ? part : `'${part}'`)).join(' ')
  if (succeeded(exit)) return good(`claude 命令：${exit.stdout.trim().split('\n').at(-1) ?? ''}，用 ${shown}`)
  const fix = '在新开的终端里试 claude --version；要换一条命令，写进配置的 claude.command。'
  return bad(`claude 命令：launchd 的环境里跑不起来：${whyFailed(exit)}；用的是 ${shown}`, fix)
}

/** The mod in `configDir`: there, this checkout's, and in the directories the configuration lists. */
function modLine(
  machine: Machine,
  dirs: BridgeDirs,
  { token = '', configDirs }: Installation,
  configDir: string,
  listed: readonly string[],
): Line {
  if (!listed.includes(configDir))
    return bad(
      `mod：${configDir} 装过，但配置的 claude.config_dirs 里没有它`,
      `把它加进配置，或者${INSTALL}会从那里删掉。`,
    )
  const files = modFiles(machine.modDir, { socketPath: runFiles(dirs.state).socket, token, configDir })
  const state = modState(configDir, files)
  if (state === 'missing' || !configDirs.includes(configDir)) return bad(`mod：${configDir} 没有装`, INSTALL)
  if (state === 'different') return bad(`mod：${configDir} 装的和这份代码不一样`, INSTALL)
  return good(`mod：${configDir} 装好了，和这份代码一致`)
}

/** The permission hook in a settings file: there, and this checkout's. */
function hookLine(file: string, machine: Machine): Line {
  const what = `授权钩子：${file}`
  try {
    const state = hookState(file, machine)
    if (state === 'same') return good(`${what} 里有`)
    return bad(state === 'missing' ? `${what} 里没有，授权提示不会发到飞书` : `${what} 里的和这份代码不一样`, INSTALL)
  } catch (error) {
    return bad(messageOf(error), `改好它，再${INSTALL}`)
  }
}

/** Whether the instance of `configDir` is logged in, from `claude auth status`, which answers JSON. */
function loginLine(configDir: string, exit: ClaudeExit, machine: Machine): Line {
  const said = /"loggedIn"\s*:\s*(true|false)/.exec(exit.stdout)?.[1]
  if (said === 'true') return good(`登录：${configDir} 已登录`)
  if (said === undefined) return unknown(`登录：${configDir} 查不出来：${whyFailed(exit)}`)
  const env = instanceEnv(configDir, machine.home)
  const command = env === null ? 'claude' : `CLAUDE_CONFIG_DIR=${env} claude`
  return bad(`登录：${configDir} 没有登录`, `在终端里运行 ${command}，输入 /login 登录。`)
}
