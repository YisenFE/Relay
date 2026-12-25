// `feishu-cc uninstall` (spec §3.5): takes away what `install` put on the machine and what the bridge made since. The
// configuration, the App Secret in the keychain and the state store stay, so that installing again goes on from there;
// `--purge` takes them too. What there is to take away is read before anything is deleted, so that a settings file that
// cannot be read stops it with everything still there; and the bridge is stopped first: nothing is deleted under one
// that runs.

import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { INSTALL_FILE } from '../host/install-file.ts'
import { runFiles } from '../host/paths.ts'
import { SECURITY, SERVICE } from '../plugins/feishu/keychain.ts'
import { linkFile, unlinkCommand } from './command-link.ts'
import { type SetupPorts, stopBridge } from './install.ts'
import { LaunchAgent } from './launch-agent.ts'
import { runSystem, succeeded, whyFailed } from './machine.ts'
import { modFolder, removeMod } from './mod-files.ts'
import { backupDir, readClaudeSettings, removeHook, settingsFiles } from './permission-entry.ts'
import { configDirsOf, readInstallation, readSettings } from './settings.ts'
import { untilStopped } from './setup-error.ts'

export function uninstallCommand(ports: SetupPorts, purge = false): Promise<number> {
  return untilStopped(ports.print, 'uninstall', () => uninstall(ports, purge))
}

async function uninstall(ports: SetupPorts, purge: boolean): Promise<number> {
  const { dirs, machine, clock, print } = ports
  const settings = readSettings(dirs)
  const config = 'config' in settings ? settings.config : undefined
  const listed = config === undefined ? [] : configDirsOf(config, machine.home)
  const configDirs = [...new Set([...readInstallation(dirs).configDirs, ...listed])]
  for (const file of settingsFiles(configDirs)) readClaudeSettings(file)
  const agent = new LaunchAgent(machine, clock)
  const stopped = await stopBridge(agent, dirs, 'uninstall')
  agent.remove()
  print(`✓ LaunchAgent：${stopped ? '停掉并删了' : '没在运行，文件已删'}`)
  removeMods(ports, configDirs, purge)
  if (unlinkCommand(machine.home, machine.entry)) print(`✓ 命令：删了 ${linkFile(machine.home)}`)
  rmSync(join(dirs.config, INSTALL_FILE), { force: true })
  for (const dir of [runFiles(dirs.state).dir, dirs.logs, dirs.cache]) rmSync(dir, { recursive: true, force: true })
  print('✓ 日志、附件缓存、运行时文件：删了')
  if (purge) await purgeRest(ports, config?.feishu.app_id)
  else print(`配置（${dirs.config}）、状态库（${dirs.state}）和钥匙串里的 App Secret 留着；要一起删，加 --purge。`)
  print('已经开着的 Claude Code 会话里 mod 还在，重新打开会话就没了。')
  return 0
}

/** Takes the mod and its hook out of every directory. */
function removeMods({ dirs, clock, print }: SetupPorts, configDirs: readonly string[], purge: boolean): void {
  for (const configDir of configDirs) if (removeMod(configDir)) print(`✓ mod：删了 ${modFolder(configDir)}`)
  const backup = backupDir(dirs.config, clock.now())
  const kept = purge ? '' : `，原来的留在 ${backup}`
  for (const file of settingsFiles(configDirs))
    if (removeHook(file, backup)) print(`✓ 授权钩子：从 ${file} 删了${kept}`)
}

/** Deletes the configuration, the state store and the App Secret of `appId`, when the configuration told which. */
async function purgeRest({ dirs, machine, print }: SetupPorts, appId: string | undefined): Promise<void> {
  for (const dir of [dirs.config, dirs.state]) rmSync(dir, { recursive: true, force: true })
  print(`✓ 配置和状态库：删了 ${dirs.config}、${dirs.state}`)
  if (appId === undefined) {
    print(`- App Secret：读不出 App ID，没有删；要删，在“钥匙串访问”里找 ${SERVICE}`)
    return
  }
  const argv = [SECURITY, 'delete-generic-password', '-s', SERVICE, '-a', appId]
  const exit = await runSystem(machine, argv)
  print(
    succeeded(exit) ? `✓ App Secret：从钥匙串删了（${SERVICE} / ${appId}）` : `- App Secret 没有删：${whyFailed(exit)}`,
  )
}
