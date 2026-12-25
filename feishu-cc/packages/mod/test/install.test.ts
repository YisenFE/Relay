import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { INSTALL_CONFIG_FILE, type InstallConfig, MOD_FILES, renderInstallConfig } from '../src/install.ts'
import { MOD_VERSION } from '../src/version.ts'

const MOD = join(import.meta.dirname, '..')

function filesUnder(dir: string): string[] {
  return readdirSync(join(MOD, dir), { recursive: true, encoding: 'utf8' }).map((file) => join(dir, file))
}

test('the install copies every file the mod runs from, its contract, README and license, and nothing else', () => {
  const runtime = [...filesUnder('hooks'), ...filesUnder('src')].filter((file) => file !== INSTALL_CONFIG_FILE)
  const documents = ['.claude-plugin/plugin.json', 'types/contract.d.ts', 'LICENSE', 'README.md']
  assert.deepEqual([...MOD_FILES].sort(), [...documents, ...runtime].sort())
})

test('the generated install configuration is a module the mod imports as is', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-cc-install-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const config: InstallConfig = { socketPath: '/u/run/bridge.sock', token: 't\'o"k\n', configDir: '/u/.claude' }
  const file = join(dir, 'install-config.ts')
  writeFileSync(file, renderInstallConfig(config))
  const loaded = (await import(pathToFileURL(file).href)) as { installConfig: unknown }
  assert.deepEqual(loaded.installConfig, config)
})

test('the repository copy of the install configuration says the mod is not installed', async () => {
  const loaded = (await import(pathToFileURL(join(MOD, INSTALL_CONFIG_FILE)).href)) as { installConfig: unknown }
  assert.equal(loaded.installConfig, undefined)
})

test('the manifest, the package and the code carry one version', () => {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(MOD, file), 'utf8'))
  assert.equal((read('.claude-plugin/plugin.json') as { version: string }).version, MOD_VERSION)
  assert.equal((read('package.json') as { version: string }).version, MOD_VERSION)
})
