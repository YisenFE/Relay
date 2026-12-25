// npm run types -w @feishu-cc/mod [-- <trusted directory>]
//
// Writes Claude Code's mod API declarations into .claude-plugin/types, where npm run check type-checks the code
// against them. They are not committed: they carry no licence, and they belong to the Claude Code on this machine (run
// this again after it updates). The build itself uses the hand-written subset in types/claude-code.d.ts. Claude Code
// writes them beside a mod only when an interactive session loads it from a folder it watches; `claude -p`,
// `claude plugin validate` and `claude plugin test` do not (measured). So this loads an empty mod into a background
// session, which never sends a prompt, copies what Claude Code wrote, and stops and removes the session.
//
// `claude --bg` needs a directory this Claude Code instance trusts: the one given, or else the current one, which
// under `npm run -w` is packages/mod, not the directory npm was run from. Name one you have opened Claude Code in and
// accepted, and run with the CLAUDE_CONFIG_DIR you open Claude Code with, since that is where the trust is kept:
//
//   CLAUDE_CONFIG_DIR=<your config dir> npm run types -w @feishu-cc/mod -- <trusted directory>
//
// When a claude command fails, this prints claude's own message, then one line saying what to do, and exits 1.

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** Where the declarations go, relative to the mod; tsconfig.claude-code.json reads them from there (a typeRoot). */
export const DECLARATIONS = join('.claude-plugin', 'types')
/** The file that says they are there: quality/gate.json waits for it (test/gate.test.ts holds the two together). */
export const API = join(DECLARATIONS, 'claude-code', 'index.d.ts')
const TARGET = join(import.meta.dirname, '..', DECLARATIONS)
const WAIT_MS = 60_000

/** A failure the user can act on: its message is the one line to print, without a stack. */
class Refused extends Error {}

/** Runs claude in `cwd`; when it fails, Refused carries `hint`, what to do about it. */
function claude(args: readonly string[], cwd: string, hint: string): string {
  try {
    return execFileSync('claude', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  } catch (error) {
    // claude's stderr has reached the terminal already; what it printed to stdout has not.
    const { stdout } = error as { stdout?: unknown }
    if (typeof stdout === 'string') process.stderr.write(stdout)
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Refused('claude is not on PATH: put the Claude Code you use on PATH, then run again')
    throw new Refused(`claude ${args.join(' ')} failed in ${cwd}: ${hint}`)
  }
}

/** What to do when `claude --bg` fails in `cwd`: almost always, the directory is not one this Claude Code trusts. */
function trustHint(cwd: string): string {
  return (
    `run again in a directory this Claude Code trusts, with the CLAUDE_CONFIG_DIR you open Claude Code with: ` +
    `npm run types -w @feishu-cc/mod -- <trusted directory> (without it, ${cwd} is used)`
  )
}

function writeEmptyMod(dir: string): void {
  const files: Record<string, string> = {
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'feishu-cc-types', version: '0.0.0', description: 'empty' }),
    'hooks/hooks.json': JSON.stringify({ modules: ['./register.ts'] }),
    'hooks/register.ts': 'export const register = (): void => undefined\n',
  }
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
}

async function waitFor(file: string): Promise<void> {
  for (let waited = 0; !existsSync(file); waited += 250) {
    if (waited > WAIT_MS) throw new Refused(`Claude Code wrote no ${file} within ${String(WAIT_MS / 1000)} s`)
    await sleep(250)
  }
  await sleep(1000) // the folder is written file by file
}

async function main(trusted: string): Promise<void> {
  const mod = mkdtempSync(join(tmpdir(), 'feishu-cc-types-'))
  try {
    writeEmptyMod(mod)
    const output = claude(['--bg', '--plugin-dir', mod], trusted, trustHint(trusted))
    const job = /backgrounded · (\w+)/.exec(output)?.[1]
    if (job === undefined)
      throw new Refused(`claude --bg printed no session id (${JSON.stringify(output.trim())}): ${trustHint(trusted)}`)
    const left = `the background session ${job} may still run: claude stop ${job}; claude rm ${job}`
    try {
      await waitFor(join(mod, API))
    } finally {
      claude(['stop', job], trusted, left)
      claude(['rm', job], trusted, left)
    }
    rmSync(TARGET, { recursive: true, force: true })
    cpSync(join(mod, DECLARATIONS), TARGET, { recursive: true })
    const [writtenBy] = readFileSync(join(import.meta.dirname, '..', API), 'utf8').split('\n', 1)
    process.stdout.write(`${String(writtenBy)} → ${TARGET}\n`)
  } finally {
    rmSync(mod, { recursive: true, force: true })
  }
}

async function run(trusted: string): Promise<void> {
  try {
    await main(trusted)
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    process.stderr.write(`npm run types: ${error.message}\n`)
    process.exitCode = 1
  }
}

if (import.meta.main) await run(process.argv[2] ?? process.cwd())
