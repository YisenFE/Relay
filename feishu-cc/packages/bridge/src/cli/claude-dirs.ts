// Which Claude Code config directories a person has (spec §3.3 "Claude 配置目录"): `feishu-cc install` writes them as
// claude.config_dirs when the configuration does not say.

import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * The config directories found: the one CLAUDE_CONFIG_DIR names, then `~/.claude`, then every `~/.claude-…` and the
 * like. A directory counts once Claude Code has run there: it holds `projects/`, where the transcripts are, and, but for
 * the default one, whose global configuration is `~/.claude.json`, a `.claude.json` of its own. Other tools keep
 * directories of such names, and they hold neither. The first is the one new sessions from Feishu open in.
 */
export function findConfigDirs(home: string, named: string | undefined): string[] {
  const others = readdirSync(home)
    .filter((name) => /^\.claude[-_.]/.test(name))
    .toSorted()
  const found = ['.claude', ...others].map((name) => join(home, name))
  const all = named === undefined || named === '' ? found : [resolve(named), ...found]
  return [...new Set(all)].filter((dir) => isConfigDir(dir, home))
}

function isConfigDir(dir: string, home: string): boolean {
  if (!existsSync(join(dir, 'projects'))) return false
  return dir === join(home, '.claude') || existsSync(join(dir, '.claude.json'))
}

/** `dir` as the configuration writes it: under the home directory from `~`. */
export function tildeOf(dir: string, home: string): string {
  return dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : dir
}
