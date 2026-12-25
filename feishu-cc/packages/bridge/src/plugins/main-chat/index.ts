// The `main-chat` plugin as the loader finds it (spec §5.6, §15.3): the one-to-one chat with the bot. It reads
// `security`, whose first open_id is the person whose chat it is.

import type { PluginModule } from '../../host/contract.ts'
import { createMainChat } from './plugin.ts'

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createMainChat }
