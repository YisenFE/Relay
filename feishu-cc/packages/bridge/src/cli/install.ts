// `feishu-cc install` (spec §3.5): puts the bridge and the mod on this machine and pairs the person's Feishu account.
// Each step says what it did in a line; the first that fails stops the command with what to do. Every step may be
// done again, so running it once more is how one repairs an installation, and how one upgrades it after `git pull`:
// the files are brought to this checkout's, and the bridge is started again.
//
// The App Secret is typed to macOS's `security` itself, which asks on the terminal without echo: this process never
// has it, and no command line holds it. What `security` puts in the keychain it may read without asking (its help says
// so), and it is `security` that the bridge reads it with.

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Clock } from '../host/clock.ts'
import { type BridgeDirs, CONFIG_FILE, runFiles } from '../host/paths.ts'
import { meetsNodeRequirement } from '../index.ts'
import { NOT_FOUND, SECURITY, SERVICE } from '../plugins/feishu/keychain.ts'
import { type BridgeView, type FeishuView, viewBridge } from './bridge-view.ts'
import { linkCommand, linkFile } from './command-link.ts'
import { LaunchAgent, LAUNCHD_LOG, pause, renderPlist } from './launch-agent.ts'
import { agentPath, type Machine, runSystem, succeeded, whyFailed } from './machine.ts'
import { installMod, modFiles, modFolder, realOf, refuseTaken, removeMod } from './mod-files.ts'
import { type PairPorts, pairCommand } from './pair.ts'
import { addHook, backupDir, readClaudeSettings, removeHook, settingsFiles } from './permission-entry.ts'
import { sayReloads, type Written } from './reloads.ts'
import { configDirsOf, NO_DIRS, readInstallation, settleConfig, type Settled, writeInstallation } from './settings.ts'
import { SetupError, untilStopped } from './setup-error.ts'

export interface InstallOptions {
  readonly appId: string | undefined
  /** The directories whose sessions may go to Feishu; undefined to leave what the configuration says. */
  readonly dirs: readonly string[] | undefined
  /** Asks for the App Secret even though the keychain has one: Feishu refused it, or it was reset. */
  readonly newSecret: boolean
}

/** What the commands that set the bridge up work with: the part of the command line's ports they use. */
export interface SetupPorts extends PairPorts {
  readonly machine: Machine
}

/** How often, and how many times, the bridge is asked while it starts, 30 s, and while it connects to Feishu, 20 s. */
const ASK_MS = 500
const START_ASKS = 60
const CONNECT_ASKS = 40

export function installCommand(ports: SetupPorts, options: InstallOptions): Promise<number> {
  return untilStopped(ports.print, 'install', () => install(ports, options))
}

async function install(ports: SetupPorts, options: InstallOptions): Promise<number> {
  const { dirs, machine, clock, print } = ports
  checkNode(machine)
  print(`✓ Node ${machine.nodeVersion}`)
  const settled = settleConfig(dirs, machine, options)
  print(`✓ 配置文件：${join(dirs.config, CONFIG_FILE)}（${settled.did}）`)
  const admitted = settled.config.security.dirs
  print(admitted.length === 0 ? `- ${NO_DIRS}` : `✓ 进飞书的目录：${admitted.join('、')}（别处的会话不进飞书）`)
  const configDirs = checkedDirs(settled, machine)
  print(`✓ Claude Code 配置目录：${configDirs.join('、')}（从飞书新开会话用第一个）`)
  print(await settleSecret(ports, settled.config.feishu.app_id, options.newSecret))
  // What can still fail or take long comes before the running bridge is stopped.
  const { path, told } = await agentPath(machine, dirname(machine.nodePath))
  if (!told) print(`- 从 ${machine.shell} 问不出 PATH，桥接程序用系统默认的：${path}`)
  const agent = new LaunchAgent(machine, clock)
  await stopBridge(agent, dirs, 'install')
  const written = installMods(ports, configDirs)
  if (linkCommand(machine.home, path, machine.entry)) print(`✓ 命令 feishu-cc：${linkFile(machine.home)}`)
  else print(`- 没有放 feishu-cc 命令（~/.local/bin 不在 PATH 里，或那里有别的 feishu-cc）；用 ${machine.entry} 代替`)
  mkdirSync(dirs.logs, { recursive: true, mode: 0o700 })
  const { nodePath: node, entry, home } = machine
  await agent.start(renderPlist({ node, entry, home, path, logs: dirs.logs }))
  print(`✓ LaunchAgent：${agent.file}（登录时自动启动；从 ${entry} 运行，这份代码不要移走）`)
  const pid = await started(agent, dirs, clock)
  print(`✓ 桥接程序在运行，进程号 ${String(pid)}`)
  print(await connected(dirs, clock))
  await sayReloads({ files: runFiles(dirs.state), clock, print }, written)
  return pair(ports, settled)
}

function checkNode(machine: Machine): void {
  if (meetsNodeRequirement(machine.nodeVersion)) return
  throw new SetupError(
    `Node ${machine.nodeVersion} 太旧，要 26 或更新的`,
    '装好新的 Node，再运行一次 feishu-cc install。',
  )
}

/**
 * The config directories to install into, each of which must be there: making one would make a new instance. What would
 * stop the install at one of them later is found now.
 */
function checkedDirs(settled: Settled, machine: Machine): string[] {
  const configDirs = configDirsOf(settled.config, machine.home)
  const absent = configDirs.filter((dir) => !existsSync(dir))
  if (absent.length > 0) {
    const fix = '改好配置里的 claude.config_dirs，再运行一次 feishu-cc install。'
    throw new SetupError(`配置里的 Claude Code 配置目录不在：${absent.join('、')}`, fix)
  }
  for (const configDir of configDirs) refuseTaken(configDir)
  refuseShared(configDirs)
  for (const file of settingsFiles(configDirs)) readClaudeSettings(file)
  return configDirs
}

/** Refuses two config directories with one skills folder between them: the mod in it can name only one of the two. */
function refuseShared(configDirs: readonly string[]): void {
  const owners = new Map<string, string>()
  for (const configDir of configDirs) {
    const real = realOf(join(configDir, 'skills'))
    const other = owners.get(real)
    if (other !== undefined) {
      const fix = '在配置的 claude.config_dirs 里只留其中一个，再运行一次 feishu-cc install。'
      throw new SetupError(`${other} 和 ${configDir} 共用一个 skills 目录，mod 只能归一个`, fix)
    }
    owners.set(real, configDir)
  }
}

/** Sees that the keychain has the App Secret of `appId`, asked of the person when it has none or `anew`; the line. */
async function settleSecret({ machine, print }: SetupPorts, appId: string, anew: boolean): Promise<string> {
  const item = ['-s', SERVICE, '-a', appId]
  const found = await runSystem(machine, [SECURITY, 'find-generic-password', ...item])
  const has = succeeded(found)
  if (has && !anew) return `✓ App Secret：钥匙串里有（${SERVICE} / ${appId}）`
  if (!has && !(found.outcome === 'exited' && found.code === NOT_FOUND))
    throw new SetupError(`看不了钥匙串：${whyFailed(found)}`, '解锁钥匙串（登录电脑），再运行一次 feishu-cc install。')
  if (!machine.interactive)
    throw new SetupError('要输入 App Secret，但这里不是终端', '打开一个终端，在那里运行 feishu-cc install。')
  print(`请输入 ${appId} 的 App Secret（开放平台“凭证与基础信息”页）。输入时不显示，要输两遍，直接存进钥匙串：`)
  // -w last and without a value has `security` ask for it.
  const code = await machine.attended([SECURITY, 'add-generic-password', '-U', ...item, '-w'])
  if (code !== 0) throw new SetupError('App Secret 没有存进钥匙串', '再运行一次 feishu-cc install，两遍要输得一样。')
  return `✓ App Secret：存进了钥匙串（${SERVICE} / ${appId}）`
}

/** Stops the bridge launchd runs. One that still answers was started by hand, and is the person's to stop. */
export async function stopBridge(agent: LaunchAgent, dirs: BridgeDirs, command: string): Promise<boolean> {
  const stopped = await agent.stop()
  const other = await viewBridge(runFiles(dirs.state))
  if (other === undefined) return stopped
  const what = `有一个手动启动的桥接程序在运行，进程号 ${String(other.pid)}`
  throw new SetupError(what, `在运行它的终端里按 Ctrl-C 停掉，再运行一次 feishu-cc ${command}。`)
}

/**
 * Installs the mod into `configDirs`, and out of the directories an earlier install had it in that are not among them.
 * The token of an installation stays the same: a running session keeps the one its mod was loaded with, and a new one
 * would have the bridge refuse every session open now.
 */
function installMods(ports: SetupPorts, configDirs: readonly string[]): Written {
  const { dirs, machine, clock, print } = ports
  const before = readInstallation(dirs)
  const token = before.token ?? randomBytes(32).toString('hex')
  // Both the old directories and the new until it is done, so that a run cut short leaves none unknown to uninstall.
  writeInstallation(dirs, token, [...new Set([...configDirs, ...before.configDirs])])
  const isNew = configDirs.some((dir) => !existsSync(modFolder(dir)))
  const at = new Map<string, number>()
  for (const configDir of configDirs) {
    const files = modFiles(machine.modDir, { socketPath: runFiles(dirs.state).socket, token, configDir })
    const changed = installMod(configDir, files)
    if (changed > 0) at.set(configDir, clock.now())
    print(`✓ mod：${modFolder(configDir)}（${changed === 0 ? '已是最新' : `更新了 ${String(changed)} 个文件`}）`)
  }
  const kept = configDirs.map((dir) => realOf(modFolder(dir)))
  for (const configDir of before.configDirs.filter((dir) => !kept.includes(realOf(modFolder(dir)))))
    if (removeMod(configDir)) print(`✓ mod：从 ${configDir} 删掉了，配置里已经没有它`)
  installHook(ports, configDirs, before.configDirs)
  writeInstallation(dirs, token, configDirs)
  return { isNew, at }
}

/** Puts the permission hook into the settings of `configDirs`, and out of those of the directories dropped since. */
function installHook(
  { dirs, machine, clock, print }: SetupPorts,
  configDirs: readonly string[],
  before: readonly string[],
) {
  const backup = backupDir(dirs.config, clock.now())
  const files = settingsFiles(configDirs)
  const kept = `原来的留在 ${backup}`
  for (const file of files)
    print(`✓ 授权钩子：${file}（${addHook(file, machine, backup) ? `加上了，${kept}` : '已是最新'}）`)
  for (const file of settingsFiles(before).filter((old) => !files.includes(old)))
    if (removeHook(file, backup)) print(`✓ 授权钩子：从 ${file} 删掉了，${kept}`)
}

/** Waits until the bridge launchd started answers, not stalled; its process ID. */
async function started(agent: LaunchAgent, dirs: BridgeDirs, clock: Clock): Promise<number> {
  for (let asks = 0; asks < START_ASKS; asks++) {
    const view = await viewBridge(runFiles(dirs.state))
    if (view !== undefined && view.pid === (await agent.state())?.pid) return running(view)
    await pause(clock, ASK_MS)
  }
  const log = join(dirs.logs, LAUNCHD_LOG)
  throw new SetupError('桥接程序 30 秒里没有起来', `运行 feishu-cc doctor 看原因；它的输出在 ${log}。`)
}

function running(view: BridgeView): number {
  if (view.stalled === null) return view.pid
  throw new SetupError(`桥接程序停工了：${view.stalled}`, '处理好上面的问题，再运行一次 feishu-cc install。')
}

/** Waits until Feishu is connected, and says so; goes on without, but not when the plugin or its secret is at fault. */
async function connected(dirs: BridgeDirs, clock: Clock): Promise<string> {
  let feishu: FeishuView = { kind: 'connecting', line: '飞书连接：问不到' }
  for (let asks = 0; asks < CONNECT_ASKS; asks++) {
    feishu = (await viewBridge(runFiles(dirs.state)))?.feishu ?? feishu
    if (feishu.kind === 'connected') return `✓ ${feishu.line}`
    if (feishu.kind === 'refused') throw new SetupError(feishu.line, REFUSED_FIX)
    if (feishu.kind === 'down') throw new SetupError(feishu.line, DOWN_FIX)
    await pause(clock, ASK_MS)
  }
  return `- 还没连上飞书：${feishu.line}。先往下配对，连上后配对码才收得到`
}

/** What to do when Feishu refuses the App Secret, and when the `feishu` plugin does not run. */
export const REFUSED_FIX = '飞书不认这个 App Secret：运行 feishu-cc install --new-secret 重新输入。'
export const DOWN_FIX =
  '说的是钥匙串的话：弹出授权框时点“始终允许”，再运行一次 feishu-cc install。别的原因用 feishu-cc status 看。'

/** Pairs, unless somebody is paired already; ends as `pair` ends. */
async function pair(ports: SetupPorts, { config }: Settled): Promise<number> {
  const { print } = ports
  const done = '装好了。有问题先运行 feishu-cc doctor。'
  if (config.security.allowlist.length > 0) {
    print(`✓ 已经配对过：${config.security.allowlist.join('、')}（要换人，运行 feishu-cc pair）`)
    print(done)
    return 0
  }
  print('最后一步，配对你的飞书账号：')
  const status = await pairCommand(ports)
  print(status === 0 ? done : '其余都装好了，只差配对。')
  return status
}
