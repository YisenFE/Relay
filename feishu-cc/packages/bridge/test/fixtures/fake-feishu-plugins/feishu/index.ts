// The fake `feishu` service's fixture (test/fake-feishu-service.ts, FAKE_FEISHU_ROOT): a plugin named `feishu`, versioned
// as the bridge, reading the `feishu` section, publishing its four hooks, listing the core's entry and delivery in
// deps and power.event in optional, and providing the `feishu` service, as the real plugin (src/plugins/feishu/
// index.ts) does; so that, in a test's plugin roots, it stands in for the real plugin and the plugins around it run
// unchanged. Each generation's setup() binds the fake to the generation, which the fake's simulations then go through.

import { provide } from '@excitedjs/dreamux-kernel'
import manifest from '../../../../package.json' with { type: 'json' }
import { delivery, type FactoryInput, host, inbound, type PluginModule } from '../../../../src/host/contract.ts'
import {
  feishu,
  feishuConnection,
  feishuInbound,
  feishuRecalled,
  feishuReplied,
} from '../../../../src/plugins/feishu/contract.ts'
import { powerEvent } from '../../../../src/plugins/power/contract.ts'
import { fakeService } from '../../../fake-feishu-service.ts'

function createFake(input: FactoryInput<'feishu'>) {
  return host.plugin({
    name: 'feishu',
    version: manifest.version,
    publishes: [feishuConnection, feishuInbound, feishuRecalled, feishuReplied],
    deps: [inbound, delivery],
    optional: [powerEvent],
    provides: [feishu],
    setup: (ctx) => ({ provides: [provide(feishu, fakeService.bind(ctx, input))] }),
  })
}

export const plugin: PluginModule<'feishu'> = { sections: ['feishu'], factory: createFake }
