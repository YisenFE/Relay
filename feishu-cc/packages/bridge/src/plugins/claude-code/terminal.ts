// POST /terminal-command, `/feishu` typed in a terminal (protocol rules 13 and 14; spec §4.3 "票 38 的实现" "终端里的
// `/feishu`", §9.5, §7.2 "事务"): the moment the request arrives, `{ sessionId, args }` is handed to the core's
// `inbound.terminalCommand` as it came, whoever sent it, in no transaction, and the request is answered one line as
// soon as that settles: the handler's line when one handled it; otherwise the subcommands `command.terminal` has at the
// root now, or that there is none; or that it failed, its reason in the log (the core logged it). A handler that has not
// settled in STILL_WORKING_MS breaks rule 14's "everything else at once", so the request is answered that it is still
// working before the mod gives up, and the handler's line, once it comes, goes to the log alone. The wait holds up
// nothing: handing on is the handling, so a later request of the same instance is handled meanwhile as ever.

import { type TerminalCommandResponse, terminalCommandRequest } from '@feishu-cc/mod/protocol'
import { commandTerminal, type Dispatched, type EndpointRequest, inbound } from '../../host/contract.ts'
import type { Generation } from './generation.ts'

/**
 * How long a `/feishu` waits for its handler before it is answered that it is still working: CALL_TIMEOUT_MS less 2 s,
 * so that the answer reaches the mod before it gives up (spec §4.3 "终端里的 `/feishu`"). A backstop, not a limit.
 */
export const STILL_WORKING_MS = 8000

/** Handles a `/feishu`: its line, once its handler settled, or STILL_WORKING_MS after it arrived. */
export async function terminalCommand(
  generation: Generation,
  request: EndpointRequest,
): Promise<TerminalCommandResponse> {
  const { sessionId, args } = terminalCommandRequest(request.body, '')
  const { ctx, clock, log } = generation.parts
  const dispatched = ctx.use(inbound).terminalCommand({ sessionId, args })
  const subcommand = firstWord(args)
  let late = false
  const line = dispatched.then((outcome) => {
    const text = lineOf(outcome, subcommand, ctx.keys(commandTerminal))
    if (late) log.write('info', 'claude-code.terminal-command-late', { detail: { sessionId, subcommand, text } })
    return text
  })
  const stillWorking = new Promise<string>((resolve) => {
    const cancel = clock.setTimeout(() => {
      late = true
      resolve(`飞书：/feishu ${subcommand} 还在处理，结果会在飞书里显示`)
    }, STILL_WORKING_MS)
    void line.then(cancel, cancel)
  })
  return { text: await Promise.race([line, stillWorking]) }
}

/** The subcommand: the first word of what followed `/feishu`, as the core dispatches it. */
function firstWord(args: string): string {
  return args.trim().replace(/\s.*/su, '')
}

/** The line for what came of the `/feishu`; `subcommands`, the keys `command.terminal` has at the root now. */
function lineOf(outcome: Dispatched<string>, subcommand: string, subcommands: readonly string[]): string {
  switch (outcome.outcome) {
    case 'handled':
      return outcome.result
    case 'failed':
      return `飞书：/feishu ${subcommand} 出错了，原因记在桥接程序的日志里`
    case 'unhandled':
      return unhandledLine(subcommand, subcommands)
  }
}

/** The line for a `/feishu` no handler answered: what there is to type. */
function unhandledLine(subcommand: string, subcommands: readonly string[]): string {
  if (subcommands.length === 0) return '飞书：接管功能没有在运行，/feishu 现在用不了；运行 feishu-cc doctor 看原因'
  const listed = subcommands.join('|')
  if (subcommand === '') return `飞书：用法是 /feishu ${listed}`
  return `飞书：没有 /feishu ${subcommand}，用法是 /feishu ${listed}`
}
