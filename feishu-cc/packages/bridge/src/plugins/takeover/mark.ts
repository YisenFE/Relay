// `/feishu mark` and `/feishu unmark` (spec §9.8): the topic of the terminal's session goes into the person's 「标记」 list
// in Feishu, or out of it. Feishu pins no topic; that list is where one can be kept at hand. No bot may change it, so it
// is done with `lark-cli`, as the person. Measured in the one-to-one chat on 2026-12-29: a topic the person has written
// in can be marked as a whole; one they have not is refused ("feed flag user no permission"), and its first message is
// marked instead. Marking what is marked, and unmarking what is not, succeed.

import { type Binding, bindings, type TerminalCommand } from '../../host/contract.ts'
import { inLoginShell } from '../claude-code/claude-run.ts'
import { RUN_LIMIT_MS } from '../claude-code/launch.ts'
import type { ClaudeExit, ClaudeRun } from '../claude-code/plugin.ts'
import type { Parts } from './parts.ts'

/** Marks the topic whose first message is `rootMessageId`, or unmarks it. Rejects when that was not done. */
export type Marker = (rootMessageId: string, marked: boolean) => Promise<void>

/**
 * When `/feishu` is answered that it is still under way: before the 8 s after which the terminal is told of Feishu
 * instead (claude-code/terminal.ts). It takes 1 to 5 s, but a login shell now and then much longer (RUN_LIMIT_MS), and
 * one killed at that would take as long the next time.
 */
export const ANSWER_MS = 6000

/** A topic of the one-to-one chat or of a group; one of a group that has nothing but topics is of the other type. */
const TOPIC = '--flag-type feed --item-type msg_thread'
const TOPIC_OF_TOPICS = '--flag-type feed --item-type thread'
const FIRST_MESSAGE = '--flag-type message'

/** The topic, or else its first message: one login shell for them, as starting one takes longer than a request. */
const MARK = `lark-cli "$@" ${TOPIC} || lark-cli "$@" ${TOPIC_OF_TOPICS} || lark-cli "$@" ${FIRST_MESSAGE}`
/** Both, whichever was marked. */
const UNMARK = `lark-cli "$@" ${FIRST_MESSAGE} && { lark-cli "$@" ${TOPIC} || lark-cli "$@" ${TOPIC_OF_TOPICS}; }`

/** How Feishu refuses a topic the person has not written in: it cannot be marked, so there is nothing to unmark. */
const NOT_THEIRS = 'feed flag user no permission'

/**
 * One at a time, in the order asked for, so that what was asked for last is what stays; `lark-cli` run by `run` through the login shell `shell`, in `home`.
 */
export function larkMarker(
  run: (run: ClaudeRun) => Promise<ClaudeExit>,
  { shell, home }: { readonly shell: string; readonly home: string },
): Marker {
  const set = async (rootMessageId: string, marked: boolean): Promise<void> => {
    const command = marked ? '+flag-create' : '+flag-cancel'
    const shelled = inLoginShell(shell, marked ? MARK : UNMARK, 'lark-cli')
    const argv = [...shelled, 'im', command, '--as', 'user', '--message-id', rootMessageId]
    const exit = await run({ argv, cwd: home, configDir: null, timeoutMs: RUN_LIMIT_MS })
    if (exit.outcome === 'timedOut') throw new Error('lark-cli took too long')
    // Why it failed is on stderr for the one command, on stdout for the other; startup files write to stderr too, before.
    const said = exit.stderr + exit.stdout
    if (exit.code === 0 || (!marked && said.includes(NOT_THEIRS))) return
    throw new Error(`lark-cli exited with ${String(exit.code)}: ${said.slice(-2000)}`)
  }
  let last: Promise<unknown> = Promise.resolve()
  return (rootMessageId, marked) => {
    const done = last.then(() => set(rootMessageId, marked))
    last = done.catch(() => undefined)
    return done
  }
}

const NO_TOPIC = '飞书：这个会话还没有话题，先用 /feishu on 接管'
const MARKED = '飞书：已标记，在飞书的“标记”里能找到这个话题'
const UNMARKED = '飞书：已取消标记'
const LATER = '飞书：还在做，过一会儿到飞书的“标记”里看一眼；没有变的话再试一次'
const FAILED = '飞书：没有成功。这一步要用电脑上已登录的 lark-cli，原因记在桥接程序的日志里'

/** The line `/feishu mark` answers, or `/feishu unmark` when not `marked`: what came of it, or after ANSWER_MS, LATER. */
export function mark(parts: Parts, { sessionId }: TerminalCommand, marked: boolean): Promise<string> {
  const topic = parts.ctx.use(bindings).get(sessionId)
  if (topic === undefined) return Promise.resolve(NO_TOPIC)
  return new Promise((resolve) => {
    const cancel = parts.clock.setTimeout(() => {
      resolve(LATER)
    }, ANSWER_MS)
    void outcome(parts, topic, marked).then((line) => {
      cancel()
      resolve(line)
    })
  })
}

async function outcome({ log, marker }: Parts, topic: Binding, marked: boolean): Promise<string> {
  try {
    await marker(topic.rootMessageId, marked)
    return marked ? MARKED : UNMARKED
  } catch (error) {
    log.write('warn', 'takeover.mark-failed', { error, detail: { sessionId: topic.sessionId, marked } })
    return FAILED
  }
}
