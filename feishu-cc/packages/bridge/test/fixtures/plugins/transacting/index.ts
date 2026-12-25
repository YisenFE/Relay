// A fixture that reaches the core's services through ctx.use and writes, to its own store, what each of three
// transactions did: one that returns, one whose function throws, one whose function returns a Promise. The first two
// also write a core table, through the takeover service, with their plugin store writes. Then it claims two main-chat
// messages, from `ou_fixture` and from `ou_stranger`, each created now over a long connection up for a minute (a live
// one, spec §4.4 step 3), and writes what each claim answered: the core checks them against the allowlist of the
// configuration in effect.

import {
  type FactoryInput,
  host,
  inbound,
  type Json,
  type PluginModule,
  takeover,
  transaction,
} from '../../../../src/host/contract.ts'

function createTransacting({ store, clock }: FactoryInput<never>) {
  return host.plugin({
    name: 'transacting',
    version: '1.0.0',
    deps: [transaction, takeover, inbound],
    async setup(ctx) {
      const core = ctx.use(transaction)
      const switches = ctx.use(takeover)
      const returned = core.transaction(() => {
        store.set('committed-a', 1)
        switches.set('committed-session', true, 'transacting')
        store.set('committed-b', 2)
        return 'returned at once'
      })
      store.set('returned', returned)
      try {
        core.transaction(() => {
          store.set('thrown-away', 1)
          switches.set('thrown-session', true, 'transacting')
          throw new Error('thrown on purpose')
        })
      } catch (error) {
        store.set('thrown', described(error))
      }
      try {
        void core.transaction(async () => {
          store.set('async-before-await', 1)
          await Promise.resolve()
        })
      } catch (error) {
        store.set('refused', described(error))
      }
      const entry = ctx.use(inbound)
      for (const sender of ['ou_fixture', 'ou_stranger']) {
        const message = { messageId: `om_${sender}`, sender, chatId: 'oc', threadId: null, text: 'hi', attachments: [] }
        const claimed = await entry.claim({ ...message, createTime: clock.now(), connectedAt: clock.now() - 60_000 })
        store.set(`claimed-${sender}`, claimed)
      }
    },
  })
}

/** What the test needs to see of an error: its kind, its kernel code, and the message of its cause. */
function described(error: unknown): Json {
  if (!(error instanceof Error)) return String(error)
  const code = 'code' in error ? String(error.code) : null
  const cause = error.cause instanceof Error ? error.cause.message : null
  return { name: error.name, code, cause }
}

export const plugin: PluginModule<never> = { sections: [], factory: createTransacting }
