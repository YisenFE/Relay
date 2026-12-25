// The `settings` plugin as the loader finds it (spec §5.6, §15.2). It is given `security`, whose first open_id is the
// person of the main chat; what the settings are now it reads through the core's `config` service, so that a setting
// changed does not replace the plugin.

import type { PluginModule } from '../../host/contract.ts'
import { createSettings } from './plugin.ts'

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createSettings }
