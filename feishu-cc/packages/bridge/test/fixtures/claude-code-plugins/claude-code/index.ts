// The `claude-code` plugin as the tests install it (brief seam 1; spec §7.2 "适配插件的结构和测试"): the plugin's own
// constructor (src/plugins/claude-code/plugin.ts) on the fake machine of test/fixtures/machine.ts and the fake
// transcripts of test/fixtures/transcript-files.ts, from a plugin root of its own. So the bridge starts it as it starts
// the real one, the configuration, the fault boundary, the clock, the store and the core all the bridge's, and nothing
// reads a real process, Claude Code's records or a transcript, or runs `claude`.

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { createClaudeCode } from '../../../../src/plugins/claude-code/plugin.ts'
import { FAKE_COMMAND, FAKE_HOME, machine } from '../../machine.ts'
import { transcripts } from '../../transcript-files.ts'

function createFixture(input: FactoryInput<'claude'>) {
  return createClaudeCode(input, {
    startOf: (pid) => machine.startOf(pid),
    records: machine.recordsPort(),
    follow: transcripts.port(),
    lastLines: (path) => transcripts.files.get(path) ?? [],
    runClaude: (run) => machine.runClaude(run),
    readJob: (configDir, jobId) => machine.readJob(configDir, jobId),
    home: FAKE_HOME,
    defaultCommand: FAKE_COMMAND,
  })
}

export const plugin: PluginModule<'claude'> = { sections: ['claude'], factory: createFixture }
