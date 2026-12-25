// The `idle-reminder` plugin as the loader finds it (spec §12). It reads `security`, whose first open_id is the person
// of the main chat, and `reminder`.

import { homedir } from 'node:os'
import type { FactoryInput, PluginModule } from '../../host/contract.ts'
import { createIdleReminder } from './plugin.ts'

function create(input: FactoryInput<'security' | 'reminder'>) {
  return createIdleReminder(input, homedir())
}

export const plugin: PluginModule<'security' | 'reminder'> = { sections: ['security', 'reminder'], factory: create }
