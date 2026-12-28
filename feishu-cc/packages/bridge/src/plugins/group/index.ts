// The `group` plugin as the loader finds it (spec §5.6, §15.4): its constructor, opening Claude Code's sessions under the
// account's home directory, and reading groups with the person's `lark-cli`. It reads `security`, whose people it hears,
// and `new_session`, the directories to offer.

import { homedir } from 'node:os'
import type { FactoryInput, PluginModule } from '../../host/contract.ts'
import { loginShell, runClaude } from '../claude-code/claude-run.ts'
import { AGENT } from '../claude-code/generation.ts'
import { larkReader } from './lark.ts'
import { createGroup } from './plugin.ts'

function groupPlugin(input: FactoryInput<'security' | 'new_session'>) {
  const home = homedir()
  return createGroup(input, { agent: AGENT, home, readChat: larkReader(runClaude, { shell: loginShell(), home }) })
}

export const plugin: PluginModule<'security' | 'new_session'> = {
  sections: ['security', 'new_session'],
  factory: groupPlugin,
}
