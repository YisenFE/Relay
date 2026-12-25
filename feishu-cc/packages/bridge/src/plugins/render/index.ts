// The `render` plugin as the loader finds it (spec §5.6, §10): what a session taken over does, shown in its topic.

import type { PluginModule } from '../../host/contract.ts'
import { createRender } from './plugin.ts'

export const plugin: PluginModule<'display' | 'reminder'> = { sections: ['display', 'reminder'], factory: createRender }
