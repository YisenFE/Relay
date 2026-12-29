// The `takeover` plugin as the loader finds it (spec §9): its factory is plugin.ts's constructor. It reads `security`,
// whose allowlist's first open_id is the person of the main chat, and `takeover`, whether new sessions are taken over;
// it marks topics with the person's `lark-cli`.

import { homedir } from 'node:os'
import type { FactoryInput, PluginModule } from '../../host/contract.ts'
import { loginShell, runClaude } from '../claude-code/claude-run.ts'
import { larkMarker } from './mark.ts'
import { createTakeover } from './plugin.ts'

function takeoverPlugin(input: FactoryInput<'security' | 'takeover'>) {
  return createTakeover(input, larkMarker(runClaude, { shell: loginShell(), home: homedir() }))
}

export const plugin: PluginModule<'security' | 'takeover'> = {
  sections: ['security', 'takeover'],
  factory: takeoverPlugin,
}
