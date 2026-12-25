// The `feishu` plugin on its real shells (brief seam 2; spec §8.9 "测试"): the constructor of src/plugins/feishu/plugin.ts
// with the long connection's real shell, logging through the plugin's SDK log adapter, and the open API's, both at the
// local fake Feishu the test started (test/fixtures/real-feishu.ts); the secret from the fake keychain. Its intake is
// the plugin's own, so what the fake pushes goes where Feishu's would.

import assert from 'node:assert/strict'
import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { sdkConnections } from '../../../../src/plugins/feishu/long-connection.ts'
import { fetchApi } from '../../../../src/plugins/feishu/open-api.ts'
import { createFeishu } from '../../../../src/plugins/feishu/plugin.ts'
import { keychain } from '../../keychain.ts'
import { realFeishu } from '../../real-feishu.ts'

function createReal(input: FactoryInput<'feishu'>) {
  const { domain } = realFeishu
  assert.ok(domain !== undefined, 'the test started the local fake Feishu first')
  return createFeishu(input, {
    readSecret: (appId) => keychain.read(appId),
    openApi: fetchApi(domain),
    openConnection: sdkConnections(domain, input.log),
  })
}

export const plugin: PluginModule<'feishu'> = { sections: ['feishu'], factory: createReal }
