// The `new-session` plugin as the loader finds it (spec §5.6, §15.1): its constructor, opening Claude Code's sessions
// under the account's home directory. It reads `security`, whose first open_id is the person of the main chat, and
// `new_session`, the directories to offer.

import { homedir } from 'node:os'
import type { FactoryInput, PluginModule } from '../../host/contract.ts'
import { AGENT } from '../claude-code/generation.ts'
import { createNewSession } from './plugin.ts'

function newSessionPlugin(input: FactoryInput<'security' | 'new_session'>) {
  return createNewSession(input, { agent: AGENT, home: homedir() })
}

export const plugin: PluginModule<'security' | 'new_session'> = {
  sections: ['security', 'new_session'],
  factory: newSessionPlugin,
}
