// The `ask` op (spec §7.5): something asked of Claude Code's smallest model beside a session, on the session's own
// account, by a `claude -p` of its own. Nothing of the session changes, and nothing is left behind: no tools, no
// plugins or hooks (`--safe-mode`, so that the mod does not register it as a session), no transcript. What is asked
// goes in on stdin, where neither the log nor the list of processes has it.

import { tmpdir } from 'node:os'
import { type AdapterAnswer, type AskRequest, sessions } from '../../host/contract.ts'
import type { Generation } from './generation.ts'
import { instanceEnv, runCommand } from './launch.ts'

const ARGS = ['-p', '--safe-mode', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--model', 'haiku']

export async function askAside(
  generation: Generation,
  { sessionId, system, text }: AskRequest,
): Promise<AdapterAnswer> {
  const { ctx, ports } = generation.parts
  const session = ctx.use(sessions).get(sessionId)
  if (session === undefined) return { failed: '这个会话没有登记' }
  const env = instanceEnv(session.configDir, ports.home)
  const exit = await runCommand(generation, [...ARGS, '--system-prompt', system], tmpdir(), env, text)
  const said = exit.stdout.trim()
  return exit.outcome === 'exited' && exit.code === 0 && said !== '' ? { said } : { failed: '模型没有回答' }
}
