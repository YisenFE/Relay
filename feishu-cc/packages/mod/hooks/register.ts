// The hooks module Claude Code loads. Everything it does is src/hooks.ts, tested in Node with a stand-in for `$`; this
// file only fills in what exists once per load of the mod: its identity, and the install configuration that
// `feishu-cc install` writes beside it.

import type { Register } from 'claude-code'
import { wire } from '../src/hooks.ts'
import { installConfig } from './install-config.ts'

export const register: Register = (on) => {
  wire(on, installConfig, { instanceId: crypto.randomUUID(), loadedAt: Date.now() })
}
