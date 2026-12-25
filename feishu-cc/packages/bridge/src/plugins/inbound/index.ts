// The `inbound` plugin as the loader finds it (spec §5.6, §11): what the person sees in Feishu of the messages they send
// into a session. It reads `security`, whose first open_id is the person whose main chat takes the notices of a message
// that has no topic.

import type { PluginModule } from '../../host/contract.ts'
import { createInbound } from './plugin.ts'

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createInbound }
