// The `takeover` plugin as the loader finds it (spec §9): its factory is plugin.ts's constructor. It reads `security`,
// whose allowlist's first open_id is the person of the main chat, and `takeover`, whether new sessions are taken over.

import type { PluginModule } from '../../host/contract.ts'
import { createTakeover } from './plugin.ts'

export const plugin: PluginModule<'security' | 'takeover'> = {
  sections: ['security', 'takeover'],
  factory: createTakeover,
}
