// The bridge: the long-running program between Feishu and the Claude Code sessions on this machine.

import manifest from '../package.json' with { type: 'json' }

/**
 * Whether `version`, written the way `process.version` is (`v26.13.0`), satisfies `required`: by default the engines
 * field of the bridge's package.json, the one place the Node requirement is written (Node runs the .ts files directly
 * and the bridge uses node:sqlite, spec §3.2).
 */
export function meetsNodeRequirement(version: string, required: string = manifest.engines.node): boolean {
  const minimum = /^>=(\d+)$/.exec(required)?.[1]
  if (minimum === undefined) throw new Error(`engines.node must be written >=N, not ${required}`)
  const major = /^v(\d+)\.\d+\.\d+$/.exec(version)?.[1]
  return major !== undefined && Number(major) >= Number(minimum)
}
