// The `takeover` plugin (spec §9): by it a person takes over a terminal's session from Feishu. This file wires; the work
// is in topics.ts (the topic and its header card), switch.ts (on, off, status, new sessions), mark.ts (Feishu's 「标记」
// list), follow.ts (a terminal that went to another conversation) and forget.ts (sessions nobody uses).

import type { Fragment, PluginSetupCtx } from '@excitedjs/dreamux-kernel'
import manifest from '../../../package.json' with { type: 'json' }
import { type FactoryInput, host } from '../../host/contract.ts'
import { type ConnectionChange, feishuConnection } from '../feishu/contract.ts'
import { ACTIONS } from './cards.ts'
import { Follow } from './follow.ts'
import { Forgetting } from './forget.ts'
import { mark, type Marker } from './mark.ts'
import { background, DEPS, type Link, OPTIONAL, type Parts, type TakeoverCtx } from './parts.ts'
import { Switch } from './switch.ts'
import { Topics } from './topics.ts'

type TakeoverSetupCtx = PluginSetupCtx<readonly [], typeof DEPS, typeof OPTIONAL>
type TakeoverFragment = Fragment<typeof host.members, TakeoverCtx>

/** What one generation works with. */
interface Generation {
  readonly parts: Parts
  readonly topics: Topics
  readonly turned: Switch
  readonly follow: Follow
  readonly forgetting: Forgetting
}

/** The `takeover` plugin, marking topics with `marker`, versioned as the bridge is. */
export function createTakeover(input: FactoryInput<'security' | 'takeover'>, marker: Marker) {
  return host.plugin({
    name: 'takeover',
    version: manifest.version,
    deps: DEPS,
    optional: OPTIONAL,
    setup: (ctx) => start(input, marker, ctx),
  })
}

/** One generation's setup(): once it is the plugin's current one, it makes up for what the one before left undone. */
function start(input: FactoryInput<'security' | 'takeover'>, marker: Marker, ctx: TakeoverSetupCtx): TakeoverFragment {
  const { config, store, clock, log, current } = input
  const user = config.security.allowlist[0]
  let isFirst = false
  const link = ctx.resource<Link>('link', (previous) => {
    isFirst = previous === undefined
    return previous ?? { up: false }
  })
  const parts: Parts = { ctx, store, clock, log, user, link, defaultNew: config.takeover.default_new, marker }
  const topics = new Topics(parts)
  const turned = new Switch(topics)
  const follow = new Follow(parts, topics, turned)
  const forgetting = new Forgetting(topics)
  const generation: Generation = { parts, topics, turned, follow, forgetting }
  forgetting.start()
  void current.then(() => {
    makeUp(generation)
    // One a reload started runs before the new `security.dirs` count: `config.changed` has it tell.
    if (isFirst) topics.tellStopped()
  })
  return mount(generation)
}

function makeUp({ parts, topics, follow }: Generation): void {
  follow.makeUp()
  background(parts, 'takeover.make-up-failed', () => topics.makeUp())
}

function connection(generation: Generation, change: ConnectionChange): void {
  generation.parts.link.up = change.state === 'connected'
  if (!generation.parts.link.up) return
  makeUp(generation)
  generation.topics.tellStopped()
}

/** Every handler of the generation, at the root, and its dispose(). */
function mount(generation: Generation): TakeoverFragment {
  const { parts, topics, turned, follow, forgetting } = generation
  return {
    'topic.create': (sessionId) => topics.create(sessionId),
    'command.terminal': {
      on: (command) => turned.on(command),
      off: (command) => turned.off(command),
      status: (command) => turned.status(command),
      mark: (command) => mark(parts, command, true),
      unmark: (command) => mark(parts, command, false),
    },
    'card.action': {
      [ACTIONS.on]: (action) => turned.clickOn(action),
      [ACTIONS.off]: (action) => turned.clickOff(action),
      [ACTIONS.follow]: (action) => follow.follow(action),
      [ACTIONS.stay]: (action) => follow.stay(action),
    },
    'inbound.veto': (_draft, context) => follow.veto(context),
    'session.registered': async (session) => {
      topics.refresh(session.sessionId)
      await turned.registered(session)
    },
    'session.forgotten': (sessionId) => {
      topics.refresh(sessionId)
    },
    'session.renamed': (sessionId) => {
      topics.refresh(sessionId)
    },
    'session.liveness': async (sessionId, liveness) => {
      topics.refresh(sessionId)
      if (liveness === 'detached') await follow.detached(sessionId)
    },
    'session.state': async (sessionId, state) => {
      if (!follow.awaited(sessionId)) await turned.turn(sessionId, state)
    },
    'session.moved': (moved) => follow.moved(moved),
    'takeover.changed': (sessionId) => {
      topics.refresh(sessionId)
      topics.tellStopped()
    },
    'binding.changed': async (sessionId, binding) => {
      if (binding === null) return
      topics.refresh(sessionId)
      topics.tellStopped()
      await follow.bound(sessionId, binding.threadId)
    },
    // This generation may have started before `security.dirs` took effect (the driver's order).
    'config.changed': ({ security }) => {
      if (security === undefined) return
      makeUp(generation)
      topics.tellStopped()
    },
    taps: (tap) => [
      tap(feishuConnection, (change) => {
        connection(generation, change)
      }),
    ],
    dispose: () => {
      forgetting.stop()
      follow.stop()
    },
  }
}
