// The `ask` op (spec §7.5, §12.5): something asked of Claude Code's smallest model beside a session, on the session's own
// account, by a `claude -p` of its own. Nothing of the session changes, and nothing is left behind: no tools, no
// plugins or hooks (`--safe-mode`, so that the mod does not register it as a session), no transcript. What is asked
// goes in on stdin, where neither the log nor the list of processes has it.

import { tmpdir } from 'node:os'
import { type AdapterAnswer, type AskRequest, sessions } from '../../host/contract.ts'
import type { Generation } from './generation.ts'
import { instanceEnv, runCommand } from './launch.ts'
import type { ClaudeExit } from './plugin.ts'

const ARGS = [
  '-p',
  '--safe-mode',
  '--no-session-persistence',
  '--tools',
  '',
  '--strict-mcp-config',
  '--output-format',
  'json',
  '--model',
  'haiku',
]

/** The `@` Claude Code reads as it is; it puts the file an `@/a/path` names into what the model reads. */
const [AT, FULL_WIDTH_AT] = ['@', '＠']

export async function askAside(
  generation: Generation,
  { sessionId, system, text }: AskRequest,
): Promise<AdapterAnswer> {
  const { ctx, ports } = generation.parts
  const session = ctx.use(sessions).get(sessionId)
  if (session === undefined) return { failed: '这个会话没有登记' }
  const env = instanceEnv(session.configDir, ports.home)
  const exit = await runCommand(generation, [...ARGS, '--system-prompt', system], tmpdir(), env, asText(text))
  const said = saidIn(exit)
  return said === undefined ? { failed: '模型没有回答' } : { said }
}

/** `text` as Claude Code takes it for words alone: beginning with `/` it would run as a command. */
function asText(text: string): string {
  return `内容：\n\n${text.replaceAll(AT, FULL_WIDTH_AT)}`
}

/**
 * What the model said; undefined when it said nothing or the run failed. The result is a line of JSON: the person's
 * shell may write lines of its own, before it or after, and marks for its terminal on the same one.
 */
function saidIn({ outcome, stdout }: ClaudeExit): string | undefined {
  if (outcome !== 'exited') return undefined
  const said = stdout.split('\n').flatMap(resultIn).at(-1)?.trim()
  return said === '' ? undefined : said?.replaceAll(FULL_WIDTH_AT, AT)
}

function resultIn(line: string): string[] {
  try {
    const { result, is_error: isError } = JSON.parse(line.slice(Math.max(0, line.indexOf('{"')))) as {
      readonly result?: unknown
      readonly is_error?: unknown
    }
    return typeof result === 'string' && isError === false ? [result] : []
  } catch {
    return []
  }
}
