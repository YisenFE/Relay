// A plugin that reads the `feishu` section too, so that a new App ID upgrades it in the same batch as `feishu`, built
// after it (test/fixtures/feishu-watch.ts): its setup() fails for FAILING_APP, and the whole batch rolls back then,
// the generation of `feishu` already built included. While the test says so, its setup() in an upgrade first has the
// connection that staged generation opened come up, and writes down what the watcher heard by then.

import { type Clock, type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { connections } from '../../connections.ts'
import { FAILING_APP, watch } from '../../feishu-watch.ts'

/** Lets what the fakes set going run: the calls of feishu.connection and what they settle. */
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
}

async function follow(appId: string, clock: Clock): Promise<void> {
  if (watch.upWhileStaged && connections.opened.length > 1) {
    watch.upAt = clock.now()
    connections.last().ready()
    await settle()
    await settle()
    watch.whileStaged = [...watch.heard]
  }
  if (appId === FAILING_APP) throw new Error(`sidecar cannot follow ${appId}`)
}

function createSidecar({ config, clock }: FactoryInput<'feishu'>) {
  const appId = config.feishu.app_id
  return host.plugin({
    name: 'sidecar',
    version: '1.0.0',
    after: ['feishu'],
    setup: () => follow(appId, clock),
  })
}

export const plugin: PluginModule<'feishu'> = { sections: ['feishu'], factory: createSidecar }
