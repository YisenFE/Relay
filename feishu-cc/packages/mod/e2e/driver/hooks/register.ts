// End-to-end fixture, loaded beside the mod. A plugin's own `$.command.run` does not reach its own `command.run`
// hook, so /feishu is run from this second plugin, as a person typing it would. It reads `request.json` from the
// exchange folder every half second, runs the command, and writes `response.json`.
//
// It also registers /e2e-slow <file> <seconds>, a slash command that appends one line to `file` as it starts and then
// takes `seconds` to finish: the lines count how many times the command ran, whatever the mod and the bridge recorded.
// As it finishes it appends the time, in ms since the epoch, to `<file>.end`.
// It waits in a child process, since a `$` call in flight does not count against the hook's budget.

import type { EngineInterface, Register } from 'claude-code'
import { exchangeDir } from './exchange.ts'

let ticking = false

export const register: Register = (on) => {
  on('session.start', ($, e, next) => {
    if (!ticking && exchangeDir !== undefined) {
      ticking = true
      const dir = exchangeDir
      $.clock.every(500, () => void tick($, dir))
      void $.command.register({
        name: 'e2e-slow',
        description: 'feishu-cc e2e: a slow command',
        argumentHint: '<file> <s>',
      })
    }
    return next(e)
  })
  on('command.run', { command: 'e2e-slow' }, async ($, e) => {
    const [file = '', seconds = '1'] = e.args.split(' ')
    const script =
      'echo ran >> "$0" && sleep "$1" && perl -MTime::HiRes=time -e "printf qq(%d\\n), time * 1000" >> "$0.end"'
    await $.process.run(['sh', '-c', script, file, seconds], { timeoutMs: 120_000 })
    return { text: `e2e-slow: ${seconds} s`, isTextDisplayOnly: true }
  })
}

async function tick($: EngineInterface, dir: string): Promise<void> {
  if (!(await $.fs.exists(`${dir}/request.json`))) return
  const request = JSON.parse(await $.fs.read(`${dir}/request.json`)) as { command: string; args: string }
  await $.fs.remove(`${dir}/request.json`)
  let response: unknown
  try {
    response = { text: (await $.command.run(request)).text }
  } catch (error) {
    response = { error: String(error) }
  }
  await $.fs.write(`${dir}/response.json`, JSON.stringify(response))
}
