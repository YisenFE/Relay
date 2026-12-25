// A plugin that subscribes to feishu.connection (test/fixtures/feishu-watch.ts): it lists the hook in optional and taps
// it, and records each change it hears; while the test says so, it holds each call until the call is aborted.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { type ConnectionChange, feishuConnection } from '../../../../src/plugins/feishu/contract.ts'
import { watch } from '../../feishu-watch.ts'

function heard(change: ConnectionChange, ctx: { readonly signal: AbortSignal }): Promise<void> {
  watch.heard.push(change)
  if (!watch.hang) return Promise.resolve()
  return new Promise((resolve) => {
    ctx.signal.addEventListener('abort', () => {
      resolve()
    })
  })
}

function createWatcher() {
  return host.plugin({
    name: 'watcher',
    version: '1.0.0',
    optional: [feishuConnection],
    taps: (tap) => [tap(feishuConnection, heard)],
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createWatcher }
