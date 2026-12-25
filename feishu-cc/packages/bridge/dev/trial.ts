#!/usr/bin/env -S node --conditions=dreamux-source
// The trial of M7 (docs/plan.md M7 item 6, scenarios S1–S10): the bridge as `feishu-cc run` starts it, with its own
// plugins, on the real test app and the Claude Code of this machine, but with its directories (spec §3.3) under a home
// of the trial's own and the mod in one directory's project skills, so that nothing of the person's is installed or
// changed. Run by hand, from packages/bridge, outside the gate:
//
//   nice -n 15 dev/trial.ts <home> <App ID> <directory>
//
// <home>: a directory of at most 64 bytes; used again, it keeps its pairing, sessions and topics. <directory>: where to
// start `claude`, inside a directory the default instance of Claude Code trusts; the trial puts the mod in its
// .claude/skills/feishu-cc/, and writes its .claude/settings.json: "model": "haiku" and the permission hook. Both are
// left for the next run. The App Secret is read from the login keychain. It prints what to do and runs until Ctrl-C.

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { install } from '@feishu-cc/mod/e2e-launch'
import { newToken, startBridge } from '../src/host/bridge.ts'
import { systemClock } from '../src/host/clock.ts'
import { FROM_INSTALL, INSTALL_FILE } from '../src/host/install-file.ts'
import { CONFIG_FILE, homeDirs, runFiles } from '../src/host/paths.ts'
import { SRC_PLUGINS, unfitHome } from '../test/acceptance-run.ts'
import { ENTRY } from '../test/entry.ts'

const [home = '', appId = '', directory = ''] = process.argv.slice(2)
if (home === '' || appId === '' || directory === '') {
  console.log('用法：nice -n 15 dev/trial.ts <home> <App ID> <目录>')
  process.exit(2)
}
const unfit = unfitHome(resolve(home), homedir(), false)
if (unfit !== undefined) {
  console.log(unfit)
  process.exit(2)
}

const dirs = homeDirs(resolve(home))
const instance = join(homedir(), '.claude')
mkdirSync(dirs.config, { recursive: true, mode: 0o700 })
const configFile = join(dirs.config, CONFIG_FILE)
if (!existsSync(configFile)) {
  const text = `feishu:\n  app_id: ${appId}\nclaude:\n  config_dirs: [~/.claude]\nsecurity:\n  allowlist: []\n  dirs: [${JSON.stringify(resolve(directory))}]\n`
  writeFileSync(configFile, text, { mode: 0o600 })
}

/** The mod's token: the one install.json holds from the run before, or a new one. */
function modToken(): string {
  const file = join(dirs.config, INSTALL_FILE)
  if (existsSync(file)) return (JSON.parse(readFileSync(file, 'utf8')) as { token: string }).token
  const token = randomBytes(32).toString('hex')
  writeFileSync(file, JSON.stringify({ token, configDirs: [instance] }), { mode: 0o600 })
  return token
}

const { socket } = runFiles(dirs.state)
const settings = join(resolve(directory), '.claude')
install(join(settings, 'skills', 'feishu-cc'), { socketPath: socket, token: modToken(), configDir: instance })
// The permission hook as `install` puts it into the person's settings (spec §7.6), but finding the trial's bridge.
const hook = `HOME='${resolve(home)}' '${process.execPath}' --conditions=dreamux-source '${ENTRY}' hook permission-request`
const hooks = { PermissionRequest: [{ hooks: [{ type: 'command', command: hook, timeout: 86_400 }] }] }
writeFileSync(join(settings, 'settings.json'), `${JSON.stringify({ model: 'haiku', hooks }, undefined, 2)}\n`)

const bridge = await startBridge({
  dirs,
  pluginRoots: [SRC_PLUGINS],
  clock: systemClock,
  tokens: { mod: FROM_INSTALL, admin: newToken },
  events: process,
  exit: (code, line) => {
    if (line !== undefined) console.error(line)
    process.exit(code)
  },
})
if (bridge === 'already-running') {
  console.log(`已经有一个桥接程序在用 ${home} 下的目录：先停下它。`)
  process.exit(1)
}
const { plugins } = bridge.status()
for (const plugin of plugins)
  console.log(`${plugin.name}：${plugin.state}${plugin.reason === null ? '' : `（${plugin.reason}）`}`)
console.log(`配对：HOME=${home} ${ENTRY} pair；看日志：HOME=${home} ${ENTRY} logs`)
console.log(`开会话：cd ${directory} && env -u CLAUDE_CONFIG_DIR claude`)
