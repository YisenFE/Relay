// The `claude-code` agent adapter as the loader finds it (spec §5.6, §7.2): its factory makes the plugin with the
// constructor of plugin.ts and the real ports, the process's start read through sysctl or /proc (process-start.ts),
// Claude Code's records read from its config dirs (records.ts), `claude` run and a job's state.json read
// (claude-run.ts), for the account the bridge runs as, and a transcript followed on the factory's clock
// (transcript-file.ts). It reads the `claude` section (spec §16.2): its config dirs and the command `claude` runs
// with.

import { homedir } from 'node:os'
import type { FactoryInput, PluginModule } from '../../host/contract.ts'
import { defaultCommand, loginShell, readJob, runClaude } from './claude-run.ts'
import { createClaudeCode } from './plugin.ts'
import { processStart } from './process-start.ts'
import { recordedSession, recordedSessions } from './records.ts'
import { lastLines, transcriptFollower } from './transcript-file.ts'

/** The `claude-code` plugin on its real ports. */
function claudeCodePlugin(input: FactoryInput<'claude'>) {
  return createClaudeCode(input, {
    startOf: processStart,
    records: { sessionOf: recordedSession, shown: recordedSessions },
    follow: transcriptFollower(input.clock, input.log),
    lastLines,
    runClaude,
    readJob,
    home: homedir(),
    defaultCommand: defaultCommand(loginShell()),
  })
}

export const plugin: PluginModule<'claude'> = { sections: ['claude'], factory: claudeCodePlugin }
