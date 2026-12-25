// What a run against a real Claude Code needs, shared by the mod's end-to-end run (e2e/run.ts) and the bridge's
// acceptance runner (packages/bridge/dev/acceptance.ts, by the export ./e2e-launch; spec §19 "M6 的验收运行器"):
// install the mod the way feishu-cc install will, install the fixture plugins beside it, call `claude`, and run a slash
// command as a person typing it would. Importing it runs nothing.

import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { INSTALL_CONFIG_FILE, type InstallConfig, MOD_FILES, renderInstallConfig } from '../src/install.ts'

const MOD = join(import.meta.dirname, '..')

/**
 * The file in the exchange folder that makes the catcher plugin (e2e/catcher) answer every slash command with the name
 * Claude Code resolved it to, without running it; with no such file it lets every command run.
 */
export const CATCH_MARKER = 'catch'

/** What the catcher answers for a command it caught: this, then the name Claude Code resolved. */
export const RESOLVED_PREFIX = 'resolved:'

/** Runs `claude` with these arguments in `cwd`, and gives what it printed. */
export function claude(cwd: string, args: readonly string[]): string {
  return execFileSync('claude', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** Installs the mod into `target` the way feishu-cc install will: the files of MOD_FILES and its configuration. */
export function install(target: string, config: InstallConfig): void {
  for (const file of MOD_FILES) {
    mkdirSync(dirname(join(target, file)), { recursive: true })
    copyFileSync(join(MOD, file), join(target, file))
  }
  writeFileSync(join(target, INSTALL_CONFIG_FILE), renderInstallConfig(config), { mode: 0o600 })
}

/** The driver plugin (e2e/driver) runs slash commands the way a person typing them would. */
export function installDriver(target: string, exchange: string): void {
  installFixture('driver', target, exchange)
}

/** The catcher plugin (e2e/catcher) answers slash commands without running them while CATCH_MARKER is there. */
export function installCatcher(target: string, exchange: string): void {
  installFixture('catcher', target, exchange)
}

function installFixture(name: string, target: string, exchange: string): void {
  cpSync(join(MOD, 'e2e', name), target, { recursive: true })
  writeFileSync(
    join(target, 'hooks', 'exchange.ts'),
    `export const exchangeDir: string | undefined = ${JSON.stringify(exchange)}\n`,
  )
}

/** Runs `/command args` through the driver plugin; gives `{ text }` of what it printed, or `{ error }`. */
export async function typed(exchange: string, command: string, args: string): Promise<unknown> {
  writeFileSync(join(exchange, 'request.json'), JSON.stringify({ command, args }))
  const response = join(exchange, 'response.json')
  await until('the driver', () => (existsSync(response) ? true : undefined))
  const text: unknown = JSON.parse(readFileSync(response, 'utf8'))
  rmSync(response)
  return text
}

/** What `find` gives once it gives something, looked for every 100 ms for up to `ms`. */
export async function until<T>(what: string, find: () => T | undefined, ms = 60_000): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const found = find()
    if (found !== undefined) return found
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${what}`)
}
