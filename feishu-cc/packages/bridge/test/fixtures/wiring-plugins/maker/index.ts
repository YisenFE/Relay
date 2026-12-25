// A topic maker (test/fixtures/wired.ts): it answers the host hook `topic.create`, as the plugin that owns how a topic's
// header looks does (spec §8.4), recording each session it is asked about in `wired.asked` and answering as
// `wired.making` says: a topic, nothing, an error thrown, or a promise the test settles when it likes.

import { host, type PluginModule, type Thread } from '../../../../src/host/contract.ts'
import { wired } from '../../wired.ts'

function make(sessionId: string): Thread | undefined | Promise<Thread | undefined> {
  wired.asked.push(sessionId)
  return wired.making(sessionId)
}

function createMaker() {
  return host.plugin({ name: 'maker', version: '1.0.0', 'topic.create': make })
}

export const plugin: PluginModule<never> = { sections: [], factory: createMaker }
