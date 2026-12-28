// The `inbound` plugin's constructor (spec §11): the Feishu side of what a person sends into a session. On the way in it
// downloads what a message carries and refuses what no session can be given (rewrite.ts, contract.ts); after that it
// follows each message by the core's `inbound.state` and shows what the person needs to know of it (notices.ts), with
// the buttons that act on it (buttons.ts). Where a message goes, and whether it waits, is the core's (spec §4.4).

import {
  bindings,
  type CardAction,
  delivery,
  type FactoryInput,
  host,
  inbound,
  sessions,
  sync,
  takeover,
} from '../../host/contract.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { feishu, feishuConnection, feishuRecalled } from '../feishu/contract.ts'
import { answered } from './answer.ts'
import { press, pressNow } from './buttons.ts'
import { ACTIONS, CHOOSE } from './cards.ts'
import { choose } from './choose.ts'
import { unsupported } from './contract.ts'
import { Notices } from './notices.ts'
import { rewritten } from './rewrite.ts'
import { ShownCards } from './shown.ts'

/** The `inbound` plugin, versioned as the bridge is. */
export function createInbound({ config, clock, current, log, store }: FactoryInput<'security'>) {
  return host.plugin({
    name: 'inbound',
    version: manifest.version,
    deps: [feishu, sessions, bindings, takeover, inbound, delivery, sync],
    optional: [feishuConnection, feishuRecalled],
    setup(ctx) {
      const core = { inbound: ctx.use(inbound), delivery: ctx.use(delivery), sessions: ctx.use(sessions) }
      const service = ctx.use(feishu)
      const notices = new Notices({
        clock,
        log,
        shown: new ShownCards(store),
        user: config.security.allowlist[0],
        feishu: service,
        bindings: ctx.use(bindings),
        ...core,
      })
      const more = { sync: ctx.use(sync), takeover: ctx.use(takeover), bindings: ctx.use(bindings) }
      const parts = { log, ...more, ...core }
      void current.then(() => {
        notices.askAll()
      })
      return {
        'inbound.rewrite': (draft, context) => rewritten(draft, context, core.inbound.get(context.key), service),
        'inbound.veto': async (draft, context) => {
          const row = core.inbound.get(context.key)
          const why = row === undefined ? undefined : unsupported(row)
          return why ?? answered(draft, context, core)
        },
        'inbound.state': ({ key, sessionId }) => {
          notices.ask(key)
          if (sessionId !== null) notices.askWaiting(sessionId)
        },
        'binding.changed': (_sessionId, binding) => {
          if (binding !== null) notices.askOn(binding.rootMessageId)
        },
        'session.state': (sessionId) => {
          notices.askWaiting(sessionId)
        },
        'inbound.stuck': (_sessionId, stuck) => {
          void notices.stuck(stuck)
        },
        'card.action': {
          [ACTIONS.resend]: (action: CardAction) => press(parts, 'resend', action),
          [ACTIONS.discard]: (action: CardAction) => press(parts, 'discard', action),
          [ACTIONS.now]: (action: CardAction) => pressNow(parts, action),
          [CHOOSE]: (action: CardAction) => choose({ log, clock, ...more, ...core }, action),
          [ACTIONS.takeover]: (action: CardAction) => press(parts, 'takeover', action),
        },
        taps: (tap) => [
          tap(feishuConnection, ({ state }) => {
            if (state === 'connected') notices.askAll()
          }),
          tap(feishuRecalled, ({ messageId, outcome }) => {
            if (outcome === 'already-sent') void notices.alreadySent(messageId)
          }),
        ],
        dispose: () => {
          notices.stop()
        },
      }
    },
  })
}
