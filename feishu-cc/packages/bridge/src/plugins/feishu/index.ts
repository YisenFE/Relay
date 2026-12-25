// The `feishu` capability plugin as the loader finds it (spec §5.6, §8): its factory makes the plugin with the
// constructor of plugin.ts and the real ports, the keychain read through `security` (keychain.ts), the open API through
// fetch at Feishu's origin (open-api.ts), and the long connection through the SDK (long-connection.ts), which logs into
// the plugin's log through the adapter of sdk-log.ts. It reads the `feishu` section, whose App ID names the app; what
// else the host gives the factory, the cache directory among it, goes to the constructor as it came.

import type { FactoryInput, PluginModule } from '../../host/contract.ts'
import { readKeychain } from './keychain.ts'
import { sdkConnections } from './long-connection.ts'
import { downloadingApi, FEISHU_ORIGIN } from './open-api.ts'
import { createFeishu } from './plugin.ts'

/** The `feishu` plugin on its real ports. */
function feishuPlugin(input: FactoryInput<'feishu'>) {
  return createFeishu(input, {
    readSecret: readKeychain,
    openApi: downloadingApi(FEISHU_ORIGIN),
    openConnection: sdkConnections(FEISHU_ORIGIN, input.log),
  })
}

export const plugin: PluginModule<'feishu'> = { sections: ['feishu'], factory: feishuPlugin }
