#!/usr/bin/env node
// Makes the transcript fixtures (M6 ticket 24; spec §7.4 "夹具"): a dev script, run by hand, outside the gate
// (quality/gate.json, `outside`). It starts real Claude Code sessions on haiku, which cost a few cents and about two
// minutes, and writes test/fixtures/transcripts/ from what they leave, redacted by dev/transcript-redact.ts. It never
// reads a transcript it did not make, never writes the configuration directory's settings, and starts no background
// session (spec §19 "M6 的验收运行器", "卫生"):
//
// - sdk: `claude -p` in <work>/sdk, a directory of the session's own: read a file put there, run `exit 3` and
//   `echo hi` in parallel, then once resumed count to five, then once resumed `/compact`;
// - terminal and cleared: an interactive session in <test dir>, which must not exist yet and must sit under a
//   directory Claude Code trusts (trust passes to subdirectories, and the script trusts nothing), given a terminal by
//   Python's pty module. A probe mod named like the mod (loaded with --plugin-dir from <work>/probe) submits one prompt as the
//   user 5 seconds after the session starts; then the script types a prompt that runs `echo hi`, `/clear` and one
//   more prompt, and `/exit`. Both get a PostToolUse hook from --settings, so the transcript holds hook attachments.
//
// The raw transcripts are copied to <work>/raw/ and stay there; only the redacted ones go into the repository. At the
// end, whatever happened, it ends the interactive session, deletes <test dir> and the folders these sessions made
// under the configuration directory's projects/, and prints the Claude Code version for the fixtures' README. With
// `redact` first it only redacts the raw transcripts of an earlier run (<work>/raw/, with the session IDs that run
// wrote to <work>/raw/ids.json) into the fixtures again, starting nothing.
// Run from packages/bridge, from a shell whose working directory is not <test dir>:
//
//   dev/transcript-fixtures.ts [redact] <work> <test dir>

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { redactTranscript, sanitized } from './transcript-redact.ts'

const FIXTURES = join(import.meta.dirname, '..', 'test', 'fixtures', 'transcripts')
const CONFIG_DIR = process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude')
const PROJECTS = join(CONFIG_DIR, 'projects')
const HOOK_SETTINGS = JSON.stringify({
  hooks: { PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'true' }] }] },
})
const MOD_PROMPT = 'Reply with exactly the word: feishu'
const SDK_PROMPT =
  'Read the file note.txt in the current directory. Then, in one single message, call the Bash tool twice in ' +
  'parallel: one call runs `exit 3`, the other runs `echo hi`. Then reply with exactly the word: done'
const TERMINAL_PROMPT = 'Run the Bash command `echo hi`, then reply with exactly the word: done'
const AFTER_PROMPT = 'Reply with exactly the word: after'

interface Entry {
  readonly type?: string
  readonly message?: { readonly content?: unknown }
}

function entries(file: string): Entry[] {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Entry)
}

/** Whether an assistant entry of the transcript says the word. */
function said(file: string, word: string): boolean {
  return entries(file).some(
    (entry) => entry.type === 'assistant' && JSON.stringify(entry.message?.content ?? '').includes(word),
  )
}

async function until(what: string, found: () => boolean, ms = 120_000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (found()) return
    await sleep(250)
  }
  throw new Error(`timed out waiting for ${what}`)
}

/** The transcript of a session, wherever under projects/ Claude Code put it. */
function transcriptOf(sessionId: string): string | undefined {
  if (!existsSync(PROJECTS)) return undefined
  for (const folder of readdirSync(PROJECTS)) {
    const file = join(PROJECTS, folder, `${sessionId}.jsonl`)
    if (existsSync(file)) return file
  }
  return undefined
}

function claude(cwd: string, args: readonly string[]): void {
  execFileSync('claude', args, { cwd, stdio: ['ignore', 'inherit', 'inherit'], timeout: 300_000 })
}

function writeProbe(dir: string, flag: string): void {
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
  mkdirSync(join(dir, 'hooks'), { recursive: true })
  const manifest = { name: 'feishu-cc', version: '0.0.0', description: 'feishu-cc transcript fixture probe' }
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }))
  writeFileSync(
    join(dir, 'hooks', 'register.ts'),
    [
      '// Submits one prompt as the user, 5 s after the first session starts; a flag file keeps it to once.',
      'export const register = (on) => {',
      "  on('session.start', ($, e, next) => {",
      '    $.clock.after(5000, () => void (async () => {',
      `      if (await $.fs.exists(${JSON.stringify(flag)})) return`,
      `      await $.fs.write(${JSON.stringify(flag)}, 'submitted')`,
      `      await $.prompt.submit({ text: ${JSON.stringify(MOD_PROMPT)}, asUser: true })`,
      '    })())',
      '    return next(e)',
      '  })',
      '}',
      '',
    ].join('\n'),
  )
}

function makeSdk(work: string): string {
  const dir = join(work, 'sdk')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'note.txt'), 'The note says: blue\n')
  const id = randomUUID()
  const tools = ['--allowedTools', 'Read', 'Bash(exit 3)', 'Bash(echo hi)']
  const common = ['-p', '--model', 'haiku', '--settings', HOOK_SETTINGS, ...tools]
  claude(dir, [...common, '--session-id', id, SDK_PROMPT])
  claude(dir, [...common, '--resume', id, 'Count from 1 to 5, separated by spaces.'])
  claude(dir, [...common, '--resume', id, '/compact'])
  return id
}

// A terminal for Claude Code: Python's pty module, since `script` wants a terminal of its own on stdin. It relays its
// stdin to the terminal and the terminal to its stdout, and on SIGTERM kills Claude Code.
const PTY = `
import fcntl, os, pty, select, signal, struct, sys, termios
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
    os.execvp(sys.argv[1], sys.argv[1:])
signal.signal(signal.SIGTERM, lambda *_: (os.kill(pid, signal.SIGKILL), os._exit(1)))
inputs = [fd, 0]
while True:
    ready = select.select(inputs, [], [])[0]
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        os.write(1, data)
    if 0 in ready:
        data = os.read(0, 65536)
        if data:
            os.write(fd, data)
        else:
            inputs.remove(0)
os.waitpid(pid, 0)
`

class Terminal {
  private readonly child: ChildProcess

  constructor(cwd: string, args: readonly string[], log: string) {
    this.child = spawn('python3', ['-I', '-c', PTY, 'claude', ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    this.child.stdout?.on('data', (chunk: Buffer) => {
      appendFileSync(log, chunk)
    })
    this.child.stderr?.on('data', (chunk: Buffer) => {
      appendFileSync(log, chunk)
    })
  }

  get exited(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null
  }

  async type(text: string): Promise<void> {
    this.child.stdin?.write(text)
    await sleep(1500)
    this.child.stdin?.write('\r')
    await sleep(500)
  }

  end(): void {
    if (!this.exited) this.child.kill('SIGTERM')
  }
}

async function makeTerminal(work: string, testDir: string): Promise<{ terminal: string; cleared: string }> {
  const probe = join(work, 'probe')
  writeProbe(probe, join(work, 'probe-submitted'))
  const id = randomUUID()
  const args = ['--model', 'haiku', '--session-id', id, '--plugin-dir', probe]
  const session = new Terminal(
    testDir,
    [...args, '--settings', HOOK_SETTINGS, '--allowedTools', 'Bash(echo hi)'],
    join(work, 'terminal.log'),
  )
  try {
    await until('the session to start', () => transcriptOf(id) !== undefined, 60_000)
    const terminal = transcriptOf(id) ?? ''
    await until('the answer to the probe mod', () => said(terminal, 'feishu'))
    await session.type(TERMINAL_PROMPT)
    await until('the answer to the terminal', () => said(terminal, 'done'))
    const before = new Set(readdirSync(join(terminal, '..')))
    await session.type('/clear')
    let cleared = ''
    await until('the transcript after /clear', () => {
      const added = readdirSync(join(terminal, '..')).find((name) => !before.has(name) && name.endsWith('.jsonl'))
      cleared = added === undefined ? '' : join(terminal, '..', added)
      return cleared !== ''
    })
    await sleep(2000)
    await session.type(AFTER_PROMPT)
    await until('the answer after /clear', () => said(cleared, 'after'))
    await session.type('/exit')
    await until('the session to exit', () => session.exited, 20_000).catch(() => undefined)
    return { terminal, cleared }
  } finally {
    session.end()
  }
}

/** The /rewind fixture: the terminal one with its second turn hung where the first began, as /rewind leaves it. */
function rewound(text: string): string {
  const lines = text
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  const opens = lines.filter((entry) => entry['type'] === 'user' && typeof entry['turnOrigin'] === 'string')
  const [first, second] = opens
  if (first === undefined || second === undefined) throw new Error('the terminal transcript has fewer than two turns')
  second['parentUuid'] = first['parentUuid'] ?? null
  return `${lines.map((entry) => JSON.stringify(entry)).join('\n')}\n`
}

function sessionIdOf(file: string): string {
  return (
    file
      .split('/')
      .at(-1)
      ?.replace(/\.jsonl$/, '') ?? ''
  )
}

function cleanUp(work: string, testDir: string, folders: ReadonlySet<string>): void {
  for (const folder of folders) {
    const path = join(PROJECTS, folder)
    if (!path.startsWith(`${PROJECTS}/`) || folder === '' || !existsSync(path)) continue
    rmSync(path, { recursive: true })
    process.stdout.write(`deleted ${path}\n`)
  }
  rmSync(testDir, { recursive: true, force: true })
  process.stdout.write(`deleted ${testDir}; the raw transcripts stay in ${join(work, 'raw')}\n`)
}

/** The session IDs of the raw transcripts, by fixture name, and the stand-ins they get. */
const STAND_INS: Readonly<Record<string, string>> = {
  sdk: '00000000-0000-4000-8000-000000000001',
  terminal: '00000000-0000-4000-8000-000000000002',
  cleared: '00000000-0000-4000-8000-000000000003',
  outer: '00000000-0000-4000-8000-000000000009',
}

function realOrSame(path: string): string {
  return existsSync(path) ? realpathSync(path) : path
}

/** Redacts <work>/raw/ into the fixtures, by the session IDs of <work>/raw/ids.json. */
function writeFixtures(work: string, testDir: string): void {
  const raw = join(work, 'raw')
  const ids = JSON.parse(readFileSync(join(raw, 'ids.json'), 'utf8')) as Record<string, string>
  const sessions = new Map(Object.entries(ids).map(([name, id]) => [id, STAND_INS[name] ?? '']))
  const local = [testDir, join(work, 'sdk'), work]
  const paths = [...local, ...local.map(realOrSame), CONFIG_DIR, homedir()]
  const refuse = [homedir(), userInfo().username, realOrSame(work), sanitized(realOrSame(work))]
  const redaction = { paths, sessions, refuse }
  mkdirSync(FIXTURES, { recursive: true })
  for (const name of ['sdk', 'terminal', 'cleared']) {
    const out = redactTranscript(readFileSync(join(raw, `${name}.jsonl`), 'utf8'), redaction)
    writeFileSync(join(FIXTURES, `${name}.jsonl`), out)
  }
  writeFileSync(join(FIXTURES, 'rewind.jsonl'), rewound(readFileSync(join(FIXTURES, 'terminal.jsonl'), 'utf8')))
  process.stdout.write(`fixtures written to ${FIXTURES}\n`)
}

async function make(work: string, testDir: string): Promise<void> {
  if (existsSync(testDir)) throw new Error(`${testDir} exists already`)
  mkdirSync(work, { recursive: true })
  mkdirSync(testDir)
  const before = new Set(existsSync(PROJECTS) ? readdirSync(PROJECTS) : [])
  const raw = join(work, 'raw')
  mkdirSync(raw, { recursive: true })
  try {
    const sdkId = makeSdk(work)
    const sdk = transcriptOf(sdkId)
    if (sdk === undefined) throw new Error('the -p session left no transcript')
    copyFileSync(sdk, join(raw, 'sdk.jsonl'))
    const { terminal, cleared } = await makeTerminal(work, testDir)
    copyFileSync(terminal, join(raw, 'terminal.jsonl'))
    copyFileSync(cleared, join(raw, 'cleared.jsonl'))
    const outer = process.env['CLAUDE_CODE_SESSION_ID'] ?? ''
    const ids = { sdk: sdkId, terminal: sessionIdOf(terminal), cleared: sessionIdOf(cleared), outer }
    writeFileSync(join(raw, 'ids.json'), JSON.stringify(ids))
    writeFixtures(work, testDir)
  } finally {
    const made = new Set((existsSync(PROJECTS) ? readdirSync(PROJECTS) : []).filter((name) => !before.has(name)))
    cleanUp(work, testDir, made)
    process.stdout.write(`Claude Code ${execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim()}\n`)
  }
}

async function main(args: readonly string[]): Promise<void> {
  const [first, ...rest] = args
  const redactOnly = first === 'redact'
  const [work, testDir] = redactOnly ? rest : args
  if (work === undefined || testDir === undefined) {
    throw new Error('usage: dev/transcript-fixtures.ts [redact] <work> <test dir>')
  }
  if (redactOnly) writeFixtures(work, testDir)
  else await make(work, testDir)
}

if (import.meta.main) await main(process.argv.slice(2))
