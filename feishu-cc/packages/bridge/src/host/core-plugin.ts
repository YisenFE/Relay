// The capability plugin `core` (spec §5.6, kernel spec §3.8): the host creates it with the kernel and installs it before
// any other plugin (spec §3.4, start order step 4), binding the core's actions into kernel services that plugins list in
// `deps` and call through `ctx.use` (spec §4.1 item 6). It is not under the plugin root, so the loader never sees it;
// it is not rebuilt when the configuration changes (the core reads the configuration in effect when it needs it), and
// the fault boundary never disables it.

import { provide } from '@excitedjs/dreamux-kernel'
import manifest from '../../package.json' with { type: 'json' }
import type { Core } from '../core/core.ts'
import {
  bindings,
  cards,
  config,
  delivery,
  host,
  inbound,
  questions,
  sessions,
  spawn,
  sync,
  takeover,
  transaction,
} from './contract.ts'

/** The name of the host's capability plugin, which no plugin directory may take. */
export const CORE = 'core'

/**
 * The `core` plugin over `core`, versioned as the bridge is. The kernel calls each service method on the object bound
 * to its token: `core` itself for the transaction, one object of its own for each other service.
 */
export function corePlugin(core: Core) {
  return host.plugin({
    name: CORE,
    version: manifest.version,
    provides: [
      provide(transaction, core),
      provide(sessions, core.sessions),
      provide(bindings, core.bindings),
      provide(takeover, core.takeover),
      provide(inbound, core.inbound),
      provide(delivery, core.delivery),
      provide(spawn, core.spawn),
      provide(sync, core.sync),
      provide(questions, core.questions),
      provide(cards, core.cards),
      provide(config, core.config),
    ],
  })
}
