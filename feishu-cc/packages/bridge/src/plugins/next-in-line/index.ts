// The `next-in-line` plugin as the loader finds it (spec §5.6, §12): made by plugin.ts on the real `ioreg`
// (presence.ts). It reads `security`, whose first open_id is the person of the main chat, and `reminder`.

import type { FactoryInput, PluginModule } from '../../host/contract.ts'
import { createNextInLine } from './plugin.ts'
import { presence } from './presence.ts'

function create(input: FactoryInput<'security' | 'reminder'>) {
  return createNextInLine(input, presence)
}

export const plugin: PluginModule<'security' | 'reminder'> = { sections: ['security', 'reminder'], factory: create }
