// A plugin that hears what the `feishu` plugin hands on (test/fixtures/feishu-receive.ts): it subscribes to
// feishu.inbound, listing the hook in optional, records each group message and answers as the test says; and it
// handles the main chat's text command `/hold`, held until the test lets it go, so that a message's claim waits for it.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { feishuInbound, type GroupMessage } from '../../../../src/plugins/feishu/contract.ts'
import { receiving } from '../../feishu-receive.ts'

function heard(message: GroupMessage, ctx: { readonly signal: AbortSignal }): Promise<void> {
  receiving.heard.push(message)
  if (receiving.answering === 'throw') return Promise.reject(new Error('the receiver broke'))
  if (receiving.answering === 'at-once') return Promise.resolve()
  return new Promise((resolve) => {
    ctx.signal.addEventListener('abort', () => {
      resolve()
    })
  })
}

async function held(): Promise<string> {
  await receiving.hold()
  return 'held'
}

function createReceiver() {
  return host.plugin({
    name: 'receiver',
    version: '1.0.0',
    optional: [feishuInbound],
    taps: (tap) => [tap(feishuInbound, heard)],
    'command.chat': { '/hold': held },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createReceiver }
