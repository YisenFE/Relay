// The `feishu` plugin as the tests install it (brief seam 1; spec §8.9 "测试"): the plugin's own constructor
// (src/plugins/feishu/plugin.ts) on fake ports, the keychain of test/fixtures/keychain.ts, the open API of
// test/fixtures/open-api.ts and the long connections of test/fixtures/connections.ts, with the intake of
// test/fixtures/intake.ts and one error code that refuses the credentials, from a plugin root of its own. So the bridge
// starts it as it starts the real one, the configuration, the fault boundary, the clock and the cache directory all the
// bridge's, and nothing reaches the keychain or Feishu. Each generation's setup() also hands the actions it bound to
// test/fixtures/feishu-user.ts (`bound`).

import assert from 'node:assert/strict'
import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { Actions } from '../../../../src/plugins/feishu/actions.ts'
import { createFeishu } from '../../../../src/plugins/feishu/plugin.ts'
import { connections, REFUSED_CODE } from '../../connections.ts'
import { bound } from '../../feishu-user.ts'
import { probe } from '../../intake.ts'
import { keychain } from '../../keychain.ts'
import { openApi } from '../../open-api.ts'

function createFixture(input: FactoryInput<'feishu'>) {
  const made = createFeishu(
    input,
    { readSecret: (appId) => keychain.read(appId), openApi: openApi.port, openConnection: connections.open },
    { intake: probe.intake(input.config.feishu.app_id), refusedCodes: new Set([REFUSED_CODE]) },
  )
  const { setup } = made
  assert.ok(setup, 'the plugin has a setup()')
  return {
    ...made,
    setup: async (ctx: Parameters<typeof setup>[0]) => {
      const fragment = await setup(ctx)
      const impl: unknown = fragment ? fragment.provides?.[0]?.impl : undefined
      bound.feishu = impl instanceof Actions ? impl : undefined
      return fragment
    },
  }
}

export const plugin: PluginModule<'feishu'> = { sections: ['feishu'], factory: createFixture }
