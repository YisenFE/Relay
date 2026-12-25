// config.yaml as `feishu-cc install` finds or writes it, and what `install`, `doctor` and `uninstall` read from it and
// from install.json (spec §3.3, §16.2).

import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { type ConfigChange, editConfig, problemsOf } from '../host/config-file.ts'
import { type Config, parseConfig } from '../host/config-schema.ts'
import { expandHome } from '../host/dirs.ts'
import { INSTALL_FILE, installedDirs, readInstall } from '../host/install-file.ts'
import { type BridgeDirs, CONFIG_FILE } from '../host/paths.ts'
import { writeWhole } from '../host/whole-file.ts'
import { findConfigDirs, tildeOf } from './claude-dirs.ts'
import type { Machine } from './machine.ts'
import { SetupError } from './setup-error.ts'

export const APP_ID_WANTED =
  '运行 feishu-cc install --app-id <App ID>；App ID 在飞书开放平台这个应用的“凭证与基础信息”页，以 cli_ 开头。'

/** What `install`, `status` and `doctor` say while the configuration names no directory (`security.dirs`). */
export const NO_DIRS =
  '还没写哪些目录进飞书，飞书里什么都不会出现：写进 config.yaml 的 security.dirs，或运行 feishu-cc install --dir <目录>'

/** The configuration `install` goes on with, and what it did to the file. */
export interface Settled {
  readonly config: Config
  readonly did: string
}

/**
 * config.yaml for an install: written when there is none, else kept, and only the App ID given on the command line and
 * claude.config_dirs, when the file does not say, put into it. Nothing is written that does not validate.
 */
export function settleConfig(
  dirs: BridgeDirs,
  machine: Machine,
  { appId, dirs: given }: { readonly appId: string | undefined; readonly dirs: readonly string[] | undefined },
): Settled {
  const admitted = given?.map((dir) => givenDir(dir, machine.home))
  const file = join(dirs.config, CONFIG_FILE)
  const found = findConfigDirs(machine.home, machine.configDirEnv).map((dir) => tildeOf(dir, machine.home))
  if (!existsSync(file)) {
    if (appId === undefined) throw new SetupError('还没有配置文件，也没有给 App ID', APP_ID_WANTED)
    if (found.length === 0) throw noConfigDir()
    const text = renderConfig(appId, found, admitted)
    const parsed = parseConfig(text)
    if (!parsed.ok) throw new SetupError(problemsOf(parsed), APP_ID_WANTED)
    mkdirSync(dirs.config, { recursive: true })
    writeWhole(file, text, 0o600)
    return { config: parsed.config, did: '新写的' }
  }
  const current = readFileSync(file, 'utf8')
  const edited = editConfig(current, [...missing(current, appId, found), ...changedDirs(admitted)])
  if ('reason' in edited) throw new SetupError(`配置文件 ${file} 有错：${edited.reason}`, `改好它。${APP_ID_WANTED}`)
  if (edited.text !== current) writeWhole(file, edited.text, statSync(file).mode & 0o777)
  const did = edited.text === current ? '原来就有，没动' : '原来就有，按这次给的和缺的改了'
  return { config: edited.parsed.config, did }
}

/**
 * What an existing configuration is given: the App ID asked for, and the config directories when it names none. Another
 * App ID empties the allowlist with it: a person's open_id is another one to another app, so they have to pair again,
 * and the empty allowlist says so to every later run, should this one not get that far.
 */
function missing(current: string, appId: string | undefined, found: readonly string[]): ConfigChange[] {
  const changes: ConfigChange[] = []
  const document = parseDocument(current)
  if (appId !== undefined && document.getIn(['feishu', 'app_id']) !== appId) {
    changes.push({ path: ['feishu', 'app_id'], value: appId }, { path: ['security', 'allowlist'], value: [] })
  }
  const written = document.getIn(['claude', 'config_dirs'])
  if ((written === undefined || written === null) && found.length > 0)
    changes.push({ path: ['claude', 'config_dirs'], value: [...found] })
  return changes
}

function changedDirs(dirs: readonly string[] | undefined): ConfigChange[] {
  return dirs === undefined ? [] : [{ path: ['security', 'dirs'], value: [...dirs] }]
}

/** A directory of `--dir`, as the configuration has it; one that is not there would let nothing in, unsaid. */
function givenDir(dir: string, home: string): string {
  const path = expandHome(dir, home)
  if (dir !== '' && existsSync(path) && statSync(path).isDirectory()) return tildeOf(path, home)
  throw new SetupError(
    `--dir 给的目录不在：${dir === '' ? '（空的）' : dir}`,
    '写一个电脑上有的目录，再运行一次 feishu-cc install。',
  )
}

function noConfigDir(): SetupError {
  const fix = '先在终端里运行一次 claude、说一句话，再运行 feishu-cc install。'
  return new SetupError('没有找到 Claude Code 的配置目录（~/.claude 这样、里面有 projects 的目录）', fix)
}

/**
 * A new config.yaml. It writes only what has to be said; the rest is left to the defaults, shown as comments. The
 * allowlist's comment is on the line above it: pairing replaces the value, and a comment after it would go too.
 */
export function renderConfig(appId: string, configDirs: readonly string[], dirs: readonly string[] = []): string {
  return `# feishu-cc 的配置，存盘后几秒内生效。没写的都用默认值。
feishu:
  app_id: ${appId}
claude:
  # 装 mod 的 Claude Code 配置目录；从飞书新开会话用第一个。增减之后重新运行 feishu-cc install。
  config_dirs:
${configDirs.map((dir) => `    - ${JSON.stringify(dir)}`).join('\n')}
security:
  # 允许发指令的飞书账号（open_id），由 feishu-cc pair 填。
  allowlist: []
  # 哪些目录里打开的会话可以进飞书，连同子目录，如 [~/work]。别的目录里的会话不提醒、不列出、不能接管；没写就都不进。
  dirs: ${JSON.stringify(dirs)}
# 下面几项是默认值，要改就去掉行首的 #。
# takeover:
#   default_new: false      # 新会话一开始就接管
# display:
#   granularity: summary    # summary 显示过程 | text_only 只看回答 | verbose 过程更详细
# reminder:
#   reply_notice: true      # 出错停下或拒绝请求时另发一条短消息，手机会响
#   threshold: 30m          # Claude 等了你多久就在飞书提醒
#   repeat_every: 30m       # 没理会的话，隔多久再提醒
#   max_times: 3            # 同一次等待最多提醒几次
#   exclude_dirs: []        # 这些目录里的会话不提醒
# new_session:
#   dirs: []                # 从飞书新建会话时先列出的目录，如 [~/work/a]；最近用过的会自动列出
# power:
#   prevent_idle_sleep: true  # 有会话被接管时，电脑不会自己闲置睡眠
#   scope: ac_only          # ac_only（只在接着电源时）| always
`
}

/** The config directories of `config`, as absolute paths. */
export function configDirsOf(config: Config, home: string): string[] {
  return [...new Set(config.claude.config_dirs.map((dir) => expandHome(dir, home)))]
}

/** What `doctor` and `uninstall` read of config.yaml: the configuration, or why there is none. */
export function readSettings(dirs: BridgeDirs): { readonly config: Config } | { readonly problem: string } {
  const file = join(dirs.config, CONFIG_FILE)
  if (!existsSync(file)) return { problem: `没有配置文件 ${file}` }
  const parsed = parseConfig(readFileSync(file, 'utf8'))
  return parsed.ok ? { config: parsed.config } : { problem: `配置文件 ${file} 有错：${problemsOf(parsed)}` }
}

/** install.json (spec §3.3): the mod token of this installation, and the config directories the mod is in. */
export interface Installation {
  readonly token: string | undefined
  readonly configDirs: readonly string[]
}

export function readInstallation(dirs: BridgeDirs): Installation {
  const read = readInstall(join(dirs.config, INSTALL_FILE))
  return { token: 'token' in read ? read.token : undefined, configDirs: installedDirs(dirs.config) }
}

export function writeInstallation(dirs: BridgeDirs, token: string, configDirs: readonly string[]): void {
  writeWhole(join(dirs.config, INSTALL_FILE), `${JSON.stringify({ token, configDirs }, undefined, 2)}\n`, 0o600)
}
