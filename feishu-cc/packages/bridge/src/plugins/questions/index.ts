// The `questions` plugin as the loader finds it (spec §5.6, §7.6): what a session puts to the person, a choice, a plan or
// a permission, on a card in its topic, answered there or in the terminal, whichever comes first.

import type { PluginModule } from '../../host/contract.ts'
import { createQuestions } from './plugin.ts'

export const plugin: PluginModule<never> = { sections: [], factory: createQuestions }
