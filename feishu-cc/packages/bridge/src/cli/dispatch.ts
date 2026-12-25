// Which part of the feishu-cc command runs: Claude Code waits for `hook` to start at each of its permission prompts, so
// that loads the hook alone; every other command loads the command line whole (cli.ts).

import type { CliPorts } from './cli.ts'
import type { HookPorts } from './hook.ts'

/** Runs `args` (process.argv without node and the script); resolves to the exit status. */
export async function dispatch(args: readonly string[], ports: Omit<CliPorts, 'machine'> & HookPorts): Promise<number> {
  const [command, ...rest] = args
  if (command === 'hook') {
    const { hookCommand } = await import('./hook.ts')
    return hookCommand(rest, ports)
  }
  const { runCli } = await import('./cli.ts')
  const { realMachine } = await import('./machine.ts')
  return runCli(args, { ...ports, machine: realMachine() })
}
