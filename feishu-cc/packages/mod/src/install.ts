// What `feishu-cc install` puts in `<config dir>/skills/feishu-cc/`: the mod's files, copied as they
// are, plus `hooks/install-config.ts`, generated per configuration directory and imported by the hooks module, so the
// mod finds its bridge without reading any file at run time. The repository's own copy of that file says "not
// installed"; installing overwrites it in the copy only.

/** Where the bridge listens, the token it accepts from mods of this installation, and the directory installed into. */
export interface InstallConfig {
  readonly socketPath: string
  readonly token: string
  readonly configDir: string
}

/** The generated module, relative to the mod's folder. */
export const INSTALL_CONFIG_FILE = 'hooks/install-config.ts'

/**
 * The files the mod runs from, the contract its manifest names (the values it keeps in `$.state`), and its README
 * (Claude Code's plugin checks want one in the folder), relative to its folder: everything an install copies besides
 * INSTALL_CONFIG_FILE.
 */
export const MOD_FILES: readonly string[] = [
  '.claude-plugin/plugin.json',
  'LICENSE',
  'README.md',
  'hooks/hooks.json',
  'hooks/register.ts',
  'src/backoff.ts',
  'src/boot.ts',
  'src/client.ts',
  'src/commands.ts',
  'src/environment.ts',
  'src/hooks.ts',
  'src/host.ts',
  'src/install.ts',
  'src/instance.ts',
  'src/ledger.ts',
  'src/link.ts',
  'src/message.ts',
  'src/outbox.ts',
  'src/protocol.ts',
  'src/questions.ts',
  'src/reader.ts',
  'src/rest.ts',
  'src/serial.ts',
  'src/session.ts',
  'src/status.ts',
  'src/uses.ts',
  'src/version.ts',
  'types/contract.d.ts',
]

/** The text of INSTALL_CONFIG_FILE for one configuration directory. */
export function renderInstallConfig(config: InstallConfig): string {
  return [
    '// Written by feishu-cc install for this configuration directory. Do not edit: install writes it again.',
    "import type { InstallConfig } from '../src/install.ts'",
    '',
    `export const installConfig: InstallConfig | undefined = ${JSON.stringify(config, undefined, 2)}`,
    '',
  ].join('\n')
}
