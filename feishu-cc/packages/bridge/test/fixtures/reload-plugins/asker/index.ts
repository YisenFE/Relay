// A fixture that reads no section, so that no reload gives it a new object, and asks the core about the allowlist: in its
// setup, and then every ASK_MS on the clock the bridge was given, it claims a main-chat message from each of OLD and NEW
// (new message ids each round), each created then over a long connection up for a minute (a live one, spec §4.4 step
// 3), and writes what each claim answered to `round-<n>`. The core checks the senders against the allowlist of the
// configuration in effect.

import { type FactoryInput, host, inbound, type PluginModule } from '../../../../src/host/contract.ts'

/** How long after each round, the first in its setup, the next round of claims runs. */
export const ASK_MS = 86_400_000

/** The two senders it claims for, one per round each. */
export const OLD = 'ou_old'
export const NEW = 'ou_new'

function createAsker({ store, clock }: FactoryInput<never>) {
  return host.plugin({
    name: 'asker',
    version: '1.0.0',
    deps: [inbound],
    setup(ctx) {
      const entry = ctx.use(inbound)
      let round = 0
      const ask = async (): Promise<void> => {
        round += 1
        const answered: Record<string, string> = {}
        for (const sender of [OLD, NEW]) {
          const message = { messageId: `om_${sender}_${String(round)}`, sender, chatId: 'oc', threadId: null }
          const at = { createTime: clock.now(), connectedAt: clock.now() - 60_000 }
          const claimed = await entry.claim({ ...message, text: 'hi', attachments: [], ...at })
          answered[sender] = claimed.outcome
        }
        store.set(`round-${String(round)}`, answered)
      }
      const arm = (): void => {
        clock.setTimeout(() => {
          arm()
          void ask()
        }, ASK_MS)
      }
      arm()
      void ask()
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createAsker }
