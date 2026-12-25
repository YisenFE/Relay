// The `catchup` plugin as the loader finds it (spec §5.6, §13.2): it takes in what the person sent while the computer was
// offline, and tells them that none of it ran. It reads `security`, whose first open_id is the person whose main chat it
// pulls and writes to.

import type { PluginModule } from '../../host/contract.ts'
import { createCatchup } from './plugin.ts'

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createCatchup }
