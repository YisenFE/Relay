// A plugin that uses the `feishu` service (test/fixtures/feishu-user.ts): it lists the service in deps, so it starts once
// `feishu` provides it, and hands the test the facade it gets, so that the test calls the service's actions as any
// plugin would, through the kernel. In a plugin root of its own, so that the tests of the `feishu` plugin alone do not
// see it waiting for the service.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { feishu } from '../../../../src/plugins/feishu/contract.ts'
import { user } from '../../feishu-user.ts'

function createUser() {
  return host.plugin({
    name: 'user',
    version: '1.0.0',
    deps: [feishu],
    setup(ctx) {
      user.feishu = ctx.use(feishu)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createUser }
