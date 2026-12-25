// End-to-end fixture, loaded beside the mod and the driver. While the file `catch` (CATCH_MARKER of e2e/launch.ts) is
// in the exchange folder, it answers every slash command with `resolved:` and the name its `command.run` hook sees,
// which Claude Code has resolved aliases to before any hook runs, and does not call `next`: the command does not run.
// So e2e/run.ts checks the names of the protocol's lists through Claude Code's own resolution (spec §7.5), and a name
// such as `fork`, which would start a session, starts nothing. With no marker it lets every command through.
// It is a plugin of its own because a plugin's `$.command.run` does not reach its own `command.run` hook, and the
// driver runs the names.

import type { CommandRunInput, CommandRunResult, EngineInterface, Register } from 'claude-code'
import { exchangeDir } from './exchange.ts'

export const register: Register = (on) => {
  on('command.run', async ($, e, next) => (await caught($, e)) ?? next(e))
}

/** The catcher's answer while the marker is there, which runs no command; nothing when the command is to run. */
async function caught($: EngineInterface, e: CommandRunInput): Promise<CommandRunResult | undefined> {
  if (exchangeDir === undefined || !(await $.fs.exists(`${exchangeDir}/catch`))) return undefined
  return { text: `resolved:${e.command}` }
}
