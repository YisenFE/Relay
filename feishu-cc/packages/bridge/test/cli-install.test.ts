// `feishu-cc install`, `doctor` and `uninstall` in-process (spec §3.5), from the command line's entry, on a temporary
// home and a fake machine (fake-machine.ts): launchctl, security, the login shell and `claude` are answered for, and
// the LaunchAgent, once loaded, is a real bridge in this process, with a stand-in for the `feishu` plugin. Never run
// these commands through the entry script in a test, HOME moved or not: launchd and the keychain are the account's.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseView, viewBridge } from '../src/cli/bridge-view.ts'
import { USAGE } from '../src/cli/cli.ts'
import { parsePrint, plistFile, renderPlist } from '../src/cli/launch-agent.ts'
import { agentPath, realMachine, nodeLinks, runAttended, stableNode } from '../src/cli/machine.ts'
import { renderConfig } from '../src/cli/settings.ts'
import { editConfig } from '../src/host/config-file.ts'
import { defaults, parseConfig } from '../src/host/config-schema.ts'
import { runFiles } from '../src/host/paths.ts'
import { writeWhole } from '../src/host/whole-file.ts'
import { INSTALL_CONFIG_FILE, MOD_FILES } from '@feishu-cc/mod/install'
import { exited, FakeMachine, INSTALL, makeUsed, setupWorld } from './fake-machine.ts'
import { openLoads } from './fixtures/open-loads.ts'
import { CONNECTED, pairFeishu } from './fixtures/pair-feishu.ts'
import { APP_ID, atEnd, FakeClock, scratch } from './helpers.ts'
import { NEW, pairBridge } from './pair-world.ts'

function installJson(config: string): { token: string; configDirs: string[] } {
  return JSON.parse(readFileSync(join(config, 'install.json'), 'utf8')) as { token: string; configDirs: string[] }
}

test('install on a machine with nothing: the configuration, the secret, the mod in each config directory, the LaunchAgent, then pairing; doctor then finds nothing wrong', async (t) => {
  const w = setupWorld(t)
  const second = join(w.home, '.claude-work')
  makeUsed(second)
  w.machine.loggedIn.add(second)
  // Another tool's directory, and one of Claude Code's files, are not config directories.
  mkdirSync(join(w.home, '.claude-tool', 'projects'), { recursive: true })
  writeFileSync(join(w.home, '.claude.json'), '{}')

  const { code, text } = await w.pairing(NEW, ...INSTALL)
  assert.equal(code, 0, text)
  assert.match(text, /请输入 cli_0{16} 的 App Secret/)
  assert.match(text, /已经开着的 Claude Code 会话：在里面敲一次 \/reload-plugins/)
  assert.ok(w.machine.secrets.has(APP_ID))

  const parsed = parseConfig(readFileSync(w.configFile, 'utf8'))
  assert.ok(parsed.ok)
  assert.deepEqual(parsed.config.claude.config_dirs, ['~/.claude', '~/.claude-work'])
  assert.deepEqual(parsed.config.security.allowlist, [NEW], 'paired')

  const { token, configDirs } = installJson(w.dirs.config)
  assert.deepEqual(configDirs, [join(w.home, '.claude'), second])
  assert.equal(statSync(join(w.dirs.config, 'install.json')).mode & 0o777, 0o600)
  for (const dir of configDirs) {
    const folder = join(dir, 'skills', 'feishu-cc')
    for (const file of MOD_FILES)
      assert.equal(readFileSync(join(folder, file), 'utf8'), readFileSync(join(w.machine.modDir, file), 'utf8'), file)
    const generated = readFileSync(join(folder, INSTALL_CONFIG_FILE), 'utf8')
    for (const value of [token, dir, join(w.dirs.state, 'run', 'bridge.sock')])
      assert.ok(generated.includes(JSON.stringify(value)), value)
    assert.equal(statSync(join(folder, INSTALL_CONFIG_FILE)).mode & 0o777, 0o600)
  }
  assert.equal(readlinkSync(join(w.home, '.local/bin/feishu-cc')), w.machine.entry)
  assert.equal(existsSync(w.dirs.logs), true, 'launchd makes no directory for its log')

  const doctor = await w.cli('doctor')
  assert.equal(doctor.code, 0, doctor.text)
  assert.deepEqual(doctor.lines, [
    '✓ Node：v26.13.0，/opt/node/bin/node',
    `✓ 配置：${w.configFile}`,
    '✓ App Secret：launchd 启动的桥接程序从钥匙串读到了',
    `✓ LaunchAgent：在运行，进程号 ${String(process.pid)}`,
    `✓ 桥接程序：在回答，进程号 ${String(process.pid)}`,
    '✓ 飞书连接：连着，09:00:00 连上',
    `✓ 配对：${NEW}`,
    '✓ 进飞书的目录：~/work',
    `✓ claude 命令：2.1.353 (Claude Code)，用 /bin/zsh -i -l -c 'claude "$@"' claude`,
    ...configDirs.flatMap((dir) => [
      `✓ mod：${dir} 装好了，和这份代码一致`,
      `✓ 授权钩子：${join(realpathSync(dir), 'settings.json')} 里有`,
      `✓ 登录：${dir} 已登录`,
    ]),
    '没有发现问题。',
  ])
  const env = w.machine.shellEnvs.at(-1)
  assert.deepEqual(Object.keys(env ?? {}).toSorted(), ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'USER'], 'as launchd has it')
})

test('install again repairs: the token, the pairing and the person’s configuration stay, damaged and dropped mods are put right, the bridge is started anew', async (t) => {
  const w = setupWorld(t)
  const second = join(w.home, '.claude-work')
  makeUsed(second)
  await w.pairing(NEW, ...INSTALL)
  const { token } = installJson(w.dirs.config)
  const folder = join(w.home, '.claude/skills/feishu-cc')
  writeFileSync(join(folder, 'src/link.ts'), 'damaged')
  writeFileSync(join(folder, 'src/gone-since.ts'), 'of an earlier version')
  const config = readFileSync(w.configFile, 'utf8').replace(/\n *- "?~\/\.claude-work"?/, '')
  writeFileSync(w.configFile, `${config}# mine\n`)

  const damaged = await w.cli('doctor')
  assert.equal(damaged.code, 1)
  assert.match(damaged.text, /✗ mod：\S+\/\.claude 装的和这份代码不一样\n {2}→ 运行 feishu-cc install。/)
  assert.match(damaged.text, /✗ mod：\S+\/\.claude-work 装过，但配置的 claude.config_dirs 里没有它/)

  w.machine.ran.length = 0
  const again = await w.cli('install')
  assert.equal(again.code, 0, again.text)
  assert.match(again.text, /更新了 2 个文件/)
  assert.doesNotMatch(again.text, /reload-plugins|重新打开/, 'no session is open, and the mod was there')
  assert.match(again.text, /已经配对过：ou_new/)
  assert.equal(existsSync(join(second, 'skills/feishu-cc')), false)
  assert.equal(readFileSync(w.configFile, 'utf8'), `${config}# mine\n`)
  assert.deepEqual(installJson(w.dirs.config), { token, configDirs: [join(w.home, '.claude')] })
  assert.deepEqual(w.machine.ran, [
    'bootout gui/501/dev.feishu-cc.bridge',
    'enable gui/501/dev.feishu-cc.bridge',
    `bootstrap gui/501 ${plistFile(w.home)}`,
  ])
  assert.match((await w.cli('install')).text, /已是最新/)
})

test('install says which open sessions do not run the mod it wrote: those of a directory whose mod it changed, no other', async (t) => {
  const w = setupWorld(t)
  const [first, second] = [join(w.home, '.claude'), join(w.home, '.claude-work')]
  makeUsed(second)
  await w.pairing(NEW, ...INSTALL)
  openLoads.now = [
    { session: 'current', configDir: first, loadedAt: 1 },
    { session: 'behind', configDir: second, loadedAt: 1 },
    { session: 'took it', configDir: second, loadedAt: Number.MAX_SAFE_INTEGER },
  ]
  assert.doesNotMatch((await w.cli('install')).text, /新的 mod|reload-plugins/, 'nothing was written')
  writeFileSync(join(second, 'skills/feishu-cc/src/link.ts'), 'damaged')
  const { code, text } = await w.cli('install')
  assert.equal(code, 0, text)
  assert.match(text, /✓ 开着的 Claude Code：1 个换上了新的 mod\n- 还没换上的：behind。.*\/reload-plugins/)
})

test('the permission hook goes into Claude Code’s settings once, through a link two directories share, and out again: the rest of the file stays', async (t) => {
  const w = setupWorld(t)
  const [first, second] = [join(w.home, '.claude'), join(w.home, '.claude-work')]
  makeUsed(second)
  const shared = join(w.home, 'dotfiles.json')
  const theirs = { type: 'command', command: 'their-hook' }
  const before = `${JSON.stringify({ model: 'opus', hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [theirs] }] } }, undefined, 4)}\n`
  writeFileSync(shared, before, { mode: 0o644 })
  for (const dir of [first, second]) symlinkSync(shared, join(dir, 'settings.json'))
  const { code, text } = await w.pairing(NEW, ...INSTALL)
  assert.equal(code, 0, text)
  const command = `'/opt/node/bin/node' --conditions=dreamux-source '${w.machine.entry}' hook permission-request`
  const ours = { hooks: [{ type: 'command', command, timeout: 86_400 }] }
  const installed = readFileSync(shared, 'utf8')
  assert.deepEqual(JSON.parse(installed), {
    model: 'opus',
    hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [theirs] }, ours] },
  })
  assert.ok(lstatSync(join(first, 'settings.json')).isSymbolicLink())
  assert.equal(statSync(shared).mode & 0o777, 0o644)
  const backups = join(w.dirs.config, 'backup')
  const [kept = ''] = readdirSync(backups)
  const [copy = ''] = readdirSync(join(backups, kept))
  assert.equal(readFileSync(join(backups, kept, copy), 'utf8'), before)

  assert.match((await w.cli('install')).text, /授权钩子：\S+（已是最新）/)
  assert.equal(readFileSync(shared, 'utf8'), installed)
  writeFileSync(shared, installed.replace('/opt/node/bin/node', '/old/node'))
  assert.match((await w.cli('doctor')).text, /✗ 授权钩子：\S+ 里的和这份代码不一样/)
  await w.cli('install')
  assert.equal(readFileSync(shared, 'utf8'), installed)

  assert.equal((await w.cli('uninstall')).code, 0)
  assert.equal(readFileSync(shared, 'utf8'), before)
  assert.match((await w.cli('doctor')).text, /✗ 授权钩子：\S+ 里没有/)
})

test('a settings file that is not JSON stops the install before anything runs; one with nothing but the hook is left empty of hooks', async (t) => {
  const w = setupWorld(t)
  const settings = join(w.home, '.claude', 'settings.json')
  writeFileSync(settings, '{ "model": ')
  const { code, text } = await w.cli(...INSTALL)
  assert.equal(code, 1)
  assert.match(text, /settings.json 不是有效的 JSON/)
  assert.equal(readFileSync(settings, 'utf8'), '{ "model": ')
  assert.match((await w.cli('doctor')).text, /✗ Claude Code 的设置文件 \S+ 不是有效的 JSON/)
  rmSync(settings)
  await w.pairing(NEW, ...INSTALL)
  writeFileSync(settings, readFileSync(settings, 'utf8').replace('"hooks": {', '"hooks": {\n    "Stop": [],'))
  await w.cli('uninstall')
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { hooks: { Stop: [] } })
})

test('a settings file that is not JSON stops uninstall, --purge too, with everything still there; mended, all of it goes', async (t) => {
  const w = setupWorld(t)
  makeUsed(join(w.home, '.claude-work'))
  await w.pairing(NEW, ...INSTALL)
  const [first, second] = ['.claude', '.claude-work'].map((dir) => join(w.home, dir, 'settings.json'))
  assert.ok(first !== undefined && second !== undefined)
  const good = readFileSync(first, 'utf8')
  writeFileSync(first, '{')
  const { code, text } = await w.cli('uninstall', '--purge')
  assert.equal(code, 1)
  assert.match(text, /^✗ Claude Code 的设置文件 \S+ 不是有效的 JSON\n {2}→ 改好它，再运行一次。$/)
  assert.match(readFileSync(second, 'utf8'), /permission-request/)
  writeFileSync(first, good)
  assert.equal((await w.cli('uninstall', '--purge')).code, 0)
  for (const file of [first, second]) assert.doesNotMatch(readFileSync(file, 'utf8'), /permission-request/)
})

test('uninstall takes everything away but the configuration, the secret and the state store; --purge takes those too', async (t) => {
  const w = setupWorld(t)
  await w.pairing(NEW, ...INSTALL)
  const theirs = join(w.home, '.claude/skills/other/SKILL.md')
  mkdirSync(join(theirs, '..'))
  writeFileSync(theirs, 'theirs')

  const { code, text } = await w.cli('uninstall')
  assert.equal(code, 0, text)
  const gone = [plistFile(w.home), join(w.home, '.claude/skills/feishu-cc'), join(w.home, '.local/bin/feishu-cc')]
  for (const path of [...gone, join(w.dirs.config, 'install.json'), join(w.dirs.state, 'run'), w.dirs.logs])
    assert.equal(existsSync(path), false, path)
  assert.equal(w.machine.loaded, false)
  for (const path of [theirs, w.configFile, join(w.dirs.state, 'state.db')]) assert.equal(existsSync(path), true, path)
  assert.ok(w.machine.secrets.has(APP_ID))

  assert.equal((await w.cli('uninstall', '--purge')).code, 0)
  for (const path of [w.dirs.config, w.dirs.state]) assert.equal(existsSync(path), false, path)
  assert.equal(w.machine.secrets.size, 0)
  assert.match((await w.cli('uninstall', '--purge')).text, /读不出 App ID，没有删/)
})

test('install stops with what to do before it changes anything it cannot finish', async (t) => {
  const w = setupWorld(t)
  const stops = async (args: string[], why: RegExp): Promise<void> => {
    const { code, text } = await w.cli(...args)
    assert.equal(code, 1, text)
    assert.match(text, why)
    assert.match(text, /\n {2}→ /)
    assert.equal(existsSync(plistFile(w.home)), false)
  }
  await stops(['install'], /还没有配置文件，也没有给 App ID/)
  await stops(['install', '--app-id', 'cli_1'], /应是 cli_ 加 16 位十六进制/)
  w.machine.nodeVersion = 'v24.1.0'
  await stops(INSTALL, /v24\.1\.0 太旧/)
  w.machine.nodeVersion = 'v26.13.0'
  rmSync(join(w.home, '.claude'), { recursive: true })
  await stops(INSTALL, /没有找到 Claude Code 的配置目录/)
  makeUsed(join(w.home, '.claude'))
  w.machine.interactive = false
  await stops(INSTALL, /这里不是终端/)
  w.machine.interactive = true
  mkdirSync(join(w.home, '.claude/skills'))
  symlinkSync(w.machine.modDir, join(w.home, '.claude/skills/feishu-cc'))
  await stops(INSTALL, /是一个链接/)
  rmSync(join(w.home, '.claude/skills/feishu-cc'))
  mkdirSync(join(w.home, '.claude/skills/feishu-cc'))
  const theirs = join(w.home, '.claude/skills/feishu-cc/SKILL.md')
  writeFileSync(theirs, 'theirs')
  await stops(INSTALL, /里是别的东西，不覆盖/)
  assert.equal((await w.cli('uninstall')).code, 0)
  assert.equal(readFileSync(theirs, 'utf8'), 'theirs')
  rmSync(join(w.home, '.claude/skills/feishu-cc'), { recursive: true })
  makeUsed(join(w.home, '.claude-work'))
  symlinkSync(join(w.home, '.claude/skills'), join(w.home, '.claude-work/skills'))
  writeFileSync(w.configFile, renderConfig(APP_ID, ['~/.claude', '~/.claude-work']))
  await stops(['install'], /共用一个 skills 目录/)
  writeFileSync(w.configFile, 'feishu: [\n')
  await stops(['install'], /配置文件 .* 有错：第 \d+ 行：YAML 写法有误/)
  writeFileSync(w.configFile, renderConfig(APP_ID, ['~/.claude', '~/elsewhere']))
  await stops(['install'], /配置目录不在：\S+\/elsewhere/)
})

test('a bridge started by hand is the person’s to stop: install and uninstall say so, and delete nothing', async (t) => {
  const w = setupWorld(t)
  mkdirSync(w.dirs.config, { recursive: true })
  writeFileSync(w.configFile, renderConfig(APP_ID, ['~/.claude']))
  w.machine.secrets.add(APP_ID)
  await w.machine.bridge.start()
  for (const command of ['install', 'uninstall'])
    assert.match((await w.cli(command)).text, /手动启动的桥接程序在运行，进程号 \d+\n {2}→ 在运行它的终端里按 Ctrl-C/)
  assert.match((await w.cli('doctor')).text, /✗ 桥接程序：在回答的是手动启动的那个/)
  assert.equal(existsSync(w.dirs.logs), true)
})

test('a bridge that does not come up: install says where to look, and doctor shows how it ended and what it wrote', async (t) => {
  const w = setupWorld(t)
  w.machine.starts = false
  const { code, text } = await w.cli(...INSTALL)
  assert.equal(code, 1)
  assert.match(text, /桥接程序 30 秒里没有起来\n {2}→ 运行 feishu-cc doctor/)
  writeFileSync(join(w.dirs.logs, 'launchd.log'), 'Error: it broke\n')
  w.machine.claudeFails = { outcome: 'timedOut', stdout: '', stderr: '' }
  const doctor = await w.cli('doctor')
  assert.match(doctor.text, /✗ LaunchAgent：没在运行，上次退出码 78: EX_CONFIG/)
  assert.match(doctor.text, /✗ 桥接程序：没有回答。它最后的输出：\n {4}Error: it broke/)
  assert.match(doctor.text, /- App Secret：钥匙串里有；launchd 下/)
  assert.match(doctor.text, /✗ claude 命令：launchd 的环境里跑不起来：超时没有结果/)
  assert.match(doctor.text, /- 登录：\S+ 要等 claude 命令能跑/)
})

test('the feishu plugin not reading the secret, or Feishu refusing it: install stops before pairing and doctor says the same; a new secret is asked for with --new-secret', async (t) => {
  const w = setupWorld(t)
  pairFeishu.fails = '读钥匙串里的 feishu-cc / x 超过 5 秒没有结果，已结束 security'
  assert.match((await w.cli(...INSTALL)).text, /✗ 插件 feishu 没在运行[^\n]*超过 5 秒[^\n]*\n {2}→ .*始终允许/)
  assert.match((await w.cli('doctor')).text, /✗ App Secret：插件 feishu 没在运行[^\n]*超过 5 秒/)

  pairFeishu.fails = undefined
  pairFeishu.report = { message: '飞书连接：凭据被拒（错误码 1）', state: 'disconnected', reason: 'credentials' }
  const refused = /✗ 飞书连接：凭据被拒（错误码 1）\n {2}→ .*install --new-secret/
  assert.match((await w.cli('install')).text, refused)
  assert.match((await w.cli('doctor')).text, refused)

  pairFeishu.report = { message: '飞书连接：断开', state: 'disconnected', reason: 'network' }
  w.machine.ran.length = 0
  const { code, text } = await w.pairing(NEW, 'install', '--new-secret')
  assert.equal(code, 0, text)
  assert.match(text, /- 还没连上飞书：飞书连接：断开/)
  assert.equal(w.machine.ran[0], `/usr/bin/security add-generic-password -U -s feishu-cc -a ${APP_ID} -w`)
  assert.match((await w.cli('doctor')).text, /✗ 飞书连接：断开\n {2}→ 检查这台电脑的网络/)
})

test('doctor on a machine with nothing says what is missing and how to install', async (t) => {
  const w = setupWorld(t)
  const { code, text } = await w.cli('doctor')
  assert.equal(code, 1)
  for (const wrong of [/✗ 没有配置文件/, /✗ LaunchAgent：没有装/, /✗ 桥接程序：没有回答/]) assert.match(text, wrong)
  mkdirSync(w.dirs.config, { recursive: true })
  writeFileSync(w.configFile, renderConfig(APP_ID, ['~/.claude']))
  w.machine.loggedIn.clear()
  const configured = await w.cli('doctor')
  assert.match(configured.text, /✗ App Secret：钥匙串里没有 feishu-cc/)
  assert.match(configured.text, /✗ 配对：还没有配对/)
  assert.match(configured.text, /✗ mod：\S+ 没有装/)
  assert.match(configured.text, /✗ 登录：\S+ 没有登录\n {2}→ 在终端里运行 claude，输入 \/login 登录。/)
})

test('a configuration broken after the install: the bridge stalls at its next start, and doctor says why once for the file and once for the bridge', async (t) => {
  const w = setupWorld(t)
  await w.pairing(NEW, ...INSTALL)
  await w.machine.bridge.stop()
  writeFileSync(w.configFile, 'feishu: {}\n')
  await w.machine.bridge.start()
  const { code, text } = await w.cli('doctor')
  assert.equal(code, 1)
  assert.match(text, /✗ 配置文件 \S+ 有错：feishu\.app_id/)
  assert.match(text, /✗ 桥接程序：停工了：配置文件无效/)
  assert.match(text, /- 飞书连接：要等桥接程序正常运行/)
})

test('another App ID pairs again; a configuration without config directories is given those found, the one CLAUDE_CONFIG_DIR names first', async (t) => {
  const w = setupWorld(t)
  const named = join(w.home, '.claude-work')
  makeUsed(named)
  w.machine.configDirEnv = named
  mkdirSync(w.dirs.config, { recursive: true })
  writeFileSync(w.configFile, `security:\n  allowlist: [ou_old]\nfeishu:\n  app_id: cli_1111111111111111 # mine\n`)
  const { code, text } = await w.pairing(NEW, ...INSTALL)
  assert.equal(code, 0, text)
  const parsed = parseConfig(readFileSync(w.configFile, 'utf8'))
  assert.ok(parsed.ok)
  assert.equal(parsed.config.feishu.app_id, APP_ID)
  assert.deepEqual(parsed.config.claude.config_dirs, ['~/.claude-work', '~/.claude'])
  assert.deepEqual(parsed.config.security.allowlist, [NEW])
  assert.match(readFileSync(w.configFile, 'utf8'), /# mine/)
})

test('another App ID whose secret Feishu refuses: the install that follows still pairs, since the allowlist was emptied with the change', async (t) => {
  const w = setupWorld(t)
  mkdirSync(w.dirs.config, { recursive: true })
  writeFileSync(w.configFile, `security:\n  allowlist: [ou_old]\nfeishu:\n  app_id: cli_1111111111111111\n`)
  pairFeishu.report = { message: '飞书连接：凭据被拒（错误码 1）', state: 'disconnected', reason: 'credentials' }
  assert.equal((await w.cli(...INSTALL)).code, 1)
  assert.match((await w.cli('doctor')).text, /✗ 配对：还没有配对/)
  pairFeishu.report = CONNECTED
  const { code, text } = await w.pairing(NEW, 'install')
  assert.equal(code, 0, text)
  assert.match(text, /白名单现在只有 ou_new/)
})

test('doctor runs no claude for a config directory that is not there, which would make it', async (t) => {
  const w = setupWorld(t)
  mkdirSync(w.dirs.config, { recursive: true })
  writeFileSync(w.configFile, renderConfig(APP_ID, ['~/elsewhere']))
  assert.match((await w.cli('doctor')).text, /✗ 配置目录：\S+\/elsewhere 不在/)
  assert.equal(w.machine.shellEnvs.length, 1, 'claude --version alone')
})

test('doctor makes the rest of its report when launchd or the bridge does not answer', async (t) => {
  const w = setupWorld(t)
  w.machine.launchctlFails = exited(125, '', 'Domain does not support specified action')
  mkdirSync(runFiles(w.dirs.state).dir, { recursive: true })
  writeFileSync(runFiles(w.dirs.state).token, 'x')
  const stuck = createServer((request, response) => {
    // The first ask is cut; the next gets something that is no status.
    if (asked++ === 0) request.socket.destroy()
    else response.writeHead(500).end('broken')
  })
  let asked = 0
  atEnd(t, () => new Promise((resolve) => stuck.close(resolve)))
  await new Promise<void>((resolve) => stuck.listen(runFiles(w.dirs.state).socket, resolve))
  const cut = await w.cli('doctor')
  assert.match(cut.text, /✗ 问不到 launchd：Domain does not support specified action\n {2}→ 在这台电脑自己的终端里/)
  assert.match(cut.text, /✗ 桥接程序在，但问到一半断了/)
  assert.match(cut.text, /✓ claude 命令/)
  assert.match((await w.cli('doctor')).text, /✗ 桥接程序回答了 500：broken/)
})

test('a bridge that takes the request and never answers is given up on', async (t) => {
  const files = runFiles(join(scratch(t, '/s/run/bridge.sock'), 's'))
  mkdirSync(files.dir, { recursive: true })
  writeFileSync(files.token, 'x')
  const silent = createServer(() => undefined)
  atEnd(t, () => {
    silent.closeAllConnections()
    silent.close()
  })
  await new Promise<void>((resolve) => silent.listen(files.socket, resolve))
  await assert.rejects(viewBridge(files, 50), /桥接程序在，但0.05 秒没有回答/)
})

test('doctor names what a running bridge does not do: a configuration it did not take, whose App Secret is then looked for in the keychain, and plugins that do not run', async (t) => {
  const w = setupWorld(t)
  await w.pairing(NEW, ...INSTALL)
  const status = {
    bridge: { pid: process.pid, stalled: null },
    config: { rejected: { message: '配置没有生效：x' } },
    plugins: [
      { name: 'feishu', state: 'active', reason: null, held: null, report: CONNECTED },
      { name: 'claude-code', state: 'failed', reason: 'it broke', held: null, report: null },
    ],
  }
  await w.machine.bridge.stop()
  const { dir, token, socket } = runFiles(w.dirs.state)
  mkdirSync(dir, { recursive: true })
  writeFileSync(token, 'x')
  const other = createServer((_request, response) => response.end(JSON.stringify(status)))
  atEnd(t, () => new Promise((resolve) => other.close(resolve)))
  await new Promise<void>((resolve) => other.listen(socket, resolve))
  const { code, text } = await w.cli('doctor')
  assert.equal(code, 1)
  assert.match(text, /✗ 配置没有生效：x/)
  assert.match(text, /✗ 插件 claude-code 没在运行，此刻是 failed：it broke/)
  assert.match(text, /- App Secret：钥匙串里有/)
})

test('options install, uninstall and doctor do not have print the usage', async (t) => {
  const w = setupWorld(t)
  for (const args of [
    ['install', '--app'],
    ['install', 'now'],
    ['uninstall', '--all'],
    ['doctor', '-v'],
  ]) {
    const { code, text } = await w.cli(...args)
    assert.equal(code, 2, args.join(' '))
    assert.equal(text, USAGE)
  }
})

test('the configuration install writes has no key the bridge does not know, says nothing but the defaults, and keeps the allowlist’s comment when pairing writes it', () => {
  const text = renderConfig(APP_ID, ['~/.claude'])
  const parsed = parseConfig(text)
  assert.ok(parsed.ok)
  assert.deepEqual(parsed.unknown, [])
  assert.deepEqual(parsed.config, { ...defaults(), feishu: { app_id: APP_ID } })
  const shown = parseConfig(text.replaceAll(/^# (?=\S+:| {2})/gm, ''))
  assert.ok(shown.ok)
  assert.deepEqual([shown.unknown, shown.config], [[], parsed.config], 'the lines shown as comments are the defaults')
  const paired = editConfig(text, [{ path: ['security', 'allowlist'], value: [NEW] }])
  assert.ok('text' in paired)
  assert.match(paired.text, /# 允许发指令的飞书账号（open_id），由 feishu-cc pair 填。\n {2}allowlist:\n {4}- ou_new\n/)
})

test('the plist is one macOS reads, whatever is in its paths', (t) => {
  const file = join(scratch(t), 'a.plist')
  const spec = { node: '/n/node', entry: '/a & b/<c>/feishu-cc.ts', home: '/h', path: '/n:/bin', logs: '/h/logs' }
  writeFileSync(file, renderPlist(spec))
  execFileSync('/usr/bin/plutil', ['-lint', file])
  assert.deepEqual(
    JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })),
    {
      Label: 'dev.feishu-cc.bridge',
      ProgramArguments: ['/n/node', '--conditions=dreamux-source', '/a & b/<c>/feishu-cc.ts', 'run'],
      EnvironmentVariables: { HOME: '/h', PATH: '/n:/bin' },
      RunAtLoad: true,
      KeepAlive: { SuccessfulExit: false },
      ExitTimeOut: 15,
      StandardOutPath: '/h/logs/launchd.log',
      StandardErrorPath: '/h/logs/launchd.log',
    },
  )
})

test('the feishu plugin as the status tells it: kept off by the host, not there, or running and silent so far', () => {
  const view = (plugins: unknown[]) =>
    parseView(JSON.stringify({ bridge: { pid: 7, stalled: null }, config: { rejected: null }, plugins })).feishu
  const held = { kind: 'stopped', message: '一小时里失败了 5 次' }
  const off = view([{ name: 'feishu', state: 'disabled', reason: null, held, report: null }])
  assert.deepEqual(off, { kind: 'down', line: '插件 feishu 没在运行，此刻是 disabled：一小时里失败了 5 次' })
  const again = view([{ name: 'feishu', state: 'disabled', reason: null, held: null, report: null }])
  assert.equal(again.line, '插件 feishu 没在运行，此刻是 disabled：没有说原因')
  assert.equal(view([]).kind, 'down')
  assert.equal(view([{ name: 'feishu', state: 'active', reason: null, held: null, report: null }]).kind, 'connecting')
})

test('launchctl print: a service ended by a signal says which', () => {
  assert.deepEqual(parsePrint('x = {\n\tstate = not running\n\tlast terminating signal = Killed: 9\n}\n'), {
    running: false,
    pid: null,
    lastExit: '被信号结束（Killed: 9）',
  })
})

test('the LaunchAgent’s PATH is this Node’s directory and the login shell’s, without what fnm makes for one shell; the system’s when the shell does not say', async (t) => {
  const home = scratch(t)
  const machine = new FakeMachine(home, pairBridge(t, setupWorld(t).dirs, new FakeClock()))
  assert.deepEqual(await agentPath(machine, '/opt/node/bin'), {
    path: `/opt/node/bin:${home}/.local/bin:/usr/bin:/bin`,
    told: true,
  })
  machine.path = undefined
  assert.deepEqual(await agentPath(machine, '/n'), {
    path: '/n:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    told: false,
  })
})

test('the real machine: this account and this checkout; a Node behind a link that stays is named by the link; a command run on the terminal gives its exit status', async (t) => {
  const machine = realMachine()
  assert.equal(machine.nodeVersion, process.version)
  assert.ok(existsSync(machine.entry))
  assert.ok(existsSync(join(machine.modDir, 'hooks/register.ts')))
  const link = join(scratch(t), 'node')
  assert.equal(stableNode(process.execPath, [link]), process.execPath)
  symlinkSync(process.execPath, link)
  assert.equal(stableNode(process.execPath, [link]), link)
  assert.equal(await runAttended(['/bin/sh', '-c', 'exit 3']), 3)
  assert.equal(await runAttended(['/nowhere/at/all']), null)
})

test('a Node of fnm is known by the link of its default version, which an upgrade leaves; another version by its path', (t) => {
  const fnm = join(realpathSync(scratch(t)), 'fnm')
  const [used, other] = ['v26.13.0', 'v22.16.0'].map((version) => {
    const bin = join(fnm, 'node-versions', version, 'installation/bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'node'), '')
    return join(bin, 'node')
  }) as [string, string]
  mkdirSync(join(fnm, 'aliases'))
  symlinkSync(join(fnm, 'node-versions/v26.13.0/installation'), join(fnm, 'aliases/default'))
  assert.equal(stableNode(used, nodeLinks(used)), join(fnm, 'aliases/default/bin/node'))
  assert.equal(stableNode(other, nodeLinks(other)), other)
})

test('a file that is a link is written where it leads, and stays a link', (t) => {
  const dir = scratch(t)
  writeFileSync(join(dir, 'real.yaml'), 'old')
  symlinkSync(join(dir, 'real.yaml'), join(dir, 'config.yaml'))
  writeWhole(join(dir, 'config.yaml'), 'new', 0o600)
  assert.equal(readFileSync(join(dir, 'real.yaml'), 'utf8'), 'new')
  assert.equal(realpathSync(join(dir, 'config.yaml')), realpathSync(join(dir, 'real.yaml')))
})
test('two config directories that shared one skills folder: the one kept keeps its mod, and a damaged mod is mended', async (t) => {
  const w = setupWorld(t)
  await w.pairing(NEW, ...INSTALL)
  makeUsed(join(w.home, '.claude-work'))
  symlinkSync(join(w.home, '.claude/skills'), join(w.home, '.claude-work/skills'))
  const file = join(w.dirs.config, 'install.json')
  const before = JSON.parse(readFileSync(file, 'utf8')) as { configDirs: string[] }
  writeFileSync(file, JSON.stringify({ ...before, configDirs: [...before.configDirs, join(w.home, '.claude-work')] }))
  assert.equal((await w.cli('install')).code, 0)
  const written = join(w.home, '.claude/skills/feishu-cc', INSTALL_CONFIG_FILE)
  assert.equal(existsSync(written), true)
  rmSync(written)
  assert.equal((await w.cli('install')).code, 0)
  assert.equal(existsSync(written), true)
})

test('install --dir writes which directories go to Feishu, says it, and refuses one that is not there; with none, install and doctor say that nothing will show', async (t) => {
  const w = setupWorld(t)
  mkdirSync(join(w.home, 'more'))
  const dirs = () => {
    const parsed = parseConfig(readFileSync(w.configFile, 'utf8'))
    assert.ok(parsed.ok)
    return parsed.config.security.dirs
  }
  const bare = await w.pairing(NEW, 'install', '--app-id', APP_ID)
  assert.equal(bare.code, 0, bare.text)
  assert.match(bare.text, /- 还没写哪些目录进飞书，飞书里什么都不会出现/)
  assert.deepEqual(dirs(), [])
  assert.match((await w.cli('doctor')).text, /✗ 还没写哪些目录进飞书/)
  const given = await w.cli('install', '--dir', join(w.home, 'work'), '--dir', '~/more')
  assert.match(given.text, /✓ 进飞书的目录：~\/work、~\/more（别处的会话不进飞书）/)
  assert.deepEqual(dirs(), ['~/work', '~/more'])
  await w.cli('install')
  assert.deepEqual(dirs(), ['~/work', '~/more'], 'kept when none is given')
  assert.match((await w.cli('install', '--dir', '')).text, /--dir 给的目录不在：（空的）/)
  const { code, text } = await w.cli('install', '--dir', '~/gone')
  assert.equal(code, 1)
  assert.match(text, /--dir 给的目录不在：~\/gone/)
  assert.deepEqual(dirs(), ['~/work', '~/more'])
  rmSync(join(w.home, 'more'), { recursive: true })
  assert.match((await w.cli('doctor')).text, /✗ 进飞书的目录：~\/more 不在/)
})
