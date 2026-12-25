// What stands in for the power plugin where a test tells its events by hand (spec §19 "M5 的接缝"): a plugin named
// `power` that publishes power.event, the hook object of src/plugins/power/contract.ts, which the `feishu` plugin taps
// too, and hands the test a way to call it (test/fixtures/power.ts). In a plugin root of its own, so that the tests of
// the `feishu` plugin without it do not have it.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { powerEvent } from '../../../../src/plugins/power/contract.ts'
import { power } from '../../power.ts'

function createPower() {
  return host.plugin({
    name: 'power',
    version: '1.0.0',
    publishes: [powerEvent],
    setup(ctx) {
      power.call = (event) => ctx.call(powerEvent, event)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createPower }
