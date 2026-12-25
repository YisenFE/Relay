// The fake `claude` command of the acceptance run's self-test (test/fake-claude.ts; spec §19 "M6 的验收运行器"): what
// `claude.command` names in its configuration, so that the `claude-code` adapter runs it as it would run Claude Code
// (src/plugins/claude-code/claude-run.ts). Run as `node fake-claude-command.ts <socket> <claude's arguments…>`, it hands
// the fake Claude Code of the self-test its arguments, its working directory and its CLAUDE_CONFIG_DIR over the socket,
// one line of JSON, and prints what the fake answers: stdout, stderr, and the exit status it exits with. It ends by
// itself after LIFE_MS whatever happens (CONTRIBUTING.md, "Nothing left behind").

import { connect } from 'node:net'

/** How long the command may live: within the adapter's 45 s for a run of `claude` (spec §3.4). */
const LIFE_MS = 12_000

/** What the fake answers, as one line of JSON. */
interface Answer {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** Asks the fake at `socket` to run `args`; its answer once the line came, or why there was none. */
function ask(socket: string, args: readonly string[]): Promise<Answer> {
  return new Promise((resolve) => {
    const asked = { args, cwd: process.cwd(), configDir: process.env['CLAUDE_CONFIG_DIR'] ?? null }
    const connection = connect(socket, () => {
      connection.end(`${JSON.stringify(asked)}\n`)
    })
    let read = ''
    connection.setEncoding('utf8')
    connection.on('data', (chunk: string) => {
      read += chunk
    })
    connection.on('end', () => {
      resolve(JSON.parse(read) as Answer)
    })
    connection.on('error', (error) => {
      resolve({ code: 70, stdout: '', stderr: `fake claude: ${error.message}\n` })
    })
  })
}

/** Runs the command: its exit status. */
async function main(argv: readonly string[]): Promise<number> {
  const [socket, ...args] = argv
  if (socket === undefined) return 64
  const answer = await ask(socket, args)
  process.stdout.write(answer.stdout)
  process.stderr.write(answer.stderr)
  return answer.code
}

setTimeout(() => process.exit(75), LIFE_MS).unref()
process.exitCode = await main(process.argv.slice(2))
