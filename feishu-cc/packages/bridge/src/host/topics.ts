// The core's topic-making port joined to the host hook `topic.create` (spec §4.3 "M5 的改动", §5.4 "分派", §8.4 "谁来
// 建"): the port the bridge always gives the core, which `bindings.ensure` makes a topic through. It calls the hook on
// the root and waits for it, as the core calls `agent.adapter`. Which plugin answers, and what happens to a call while
// that plugin is turned off or upgraded, is the kernel's: a plugin that is not running taps nothing, so nobody answers.

import type { Thread } from '../core/model.ts'
import type { HookCaller, Threads } from '../core/parts.ts'
import { topicCreate } from './contract.ts'

/** Why no topic can be made: no plugin answers `topic.create` (none taps it, or the one that does returned nothing). */
export const NO_TOPIC_MAKER = '没有插件能建话题'

/** The port that makes each topic through `topic.create` on `root`, the kernel's root scope. */
export function topicPort(root: HookCaller): Threads {
  return { create: (sessionId) => topicOf(root, sessionId) }
}

/**
 * The topic of `sessionId`, as the plugin that answers `topic.create` made it. Rejects with NO_TOPIC_MAKER when no
 * plugin answers; with the kernel's error when the one that answers throws (HANDLER, what it threw as the cause) or its
 * call is aborted.
 */
async function topicOf(root: HookCaller, sessionId: string): Promise<Thread> {
  const thread = await root.call(topicCreate, sessionId)
  if (thread === undefined) throw new Error(NO_TOPIC_MAKER)
  return thread
}
