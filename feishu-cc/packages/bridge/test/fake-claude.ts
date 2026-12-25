// The fake Claude Code of the `claude` run's self-test (M6 ticket 42; spec §19 "M6 的验收运行器"): what stands in for
// Claude Code, so that the run's steps (acceptance-claude.ts) go through the real bridge, the real `claude-code` adapter
// and the man in the middle once each in the gate. How far it goes:
//
// - The run's side of Claude Code (ClaudeSide): `install` and `installDriver` copy the files as the real ones do
//   (@feishu-cc/mod/e2e-launch) and remember what they installed where; `claude` answers `--bg` (a new session),
//   `--bg --resume`, `stop`, `rm` and `agents --json --all` in the process; `typed` runs `/feishu` and the rest as the
//   driver plugin would; `reload` reloads the mod in the processes that loaded it from that directory.
// - The bridge's side: `command` is the fake `claude` command (fixtures/fake-claude-command.ts), which hands its
//   arguments over a socket to this same fake, so that the adapter's runs of `claude` (a new session, a resume, `rm`)
//   reach it as a process of their own, as Claude Code would be.
// - A session's process is a real child process (`sleep`), whose pid stands for Claude Code's: the bridge reads its start
//   through sysctl, and Claude Code's record of it (`<config dir>/sessions/<pid>.json`) carries that start. Its job's
//   `jobs/<short id>/state.json` and its transcript (`projects/<directory>/<session>.jsonl`) are written as Claude Code
//   writes them, as far as the bridge reads them (spec §7.4, §7.7, §7.8).
// - The mod in it is the mod's own code (@feishu-cc/mod/instance) on a host of this file's (FakeLoad, the Host of
//   src/host.ts that src/hooks.ts makes from `$`), talking HTTP over the socket of its install configuration, as
//   `$.http.fetch` does. hooks.ts and boot.ts themselves do not run: the identity is made here, as boot.ts makes it.
// - The model: "Reply with exactly the word: X" answers X; "Count from 1 to N" counts, a line every TICK_MS, until it
//   is aborted or LONG_TURN_MS passed; anything else answers "ok". `/e2e-slow <file> <seconds>` writes a line to the
//   file, takes that long, and writes `<file>.end`; `/clear` and `/branch` move the process to a new session.
// - A trusted directory is the one it is given or one under it; a session started elsewhere fails as Claude Code does
//   ("Workspace not trusted"). A resume of a session it never ran prints that it started and fails `failAfterMs` later
//   (spec §7.7 "退出码不可信"); a failed job woken again starts an empty process with its id, as measured.
//
// What it does not do: a dialog, a terminal typing (`composer` prompts), a session that ends by itself, `claude logs`.

import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { type ClientRequest, request } from 'node:http'
import { createServer, type Server, type Socket } from 'node:net'
import { dirname, join, relative, isAbsolute } from 'node:path'
import { BridgeClient, type HttpAnswer, type HttpRequest, type Transport } from '@feishu-cc/mod/client'
import { install as installMod, installDriver as installDriverFiles } from '@feishu-cc/mod/e2e-launch'
import type { Host, Kept, SubmitOutcome } from '@feishu-cc/mod/host'
import type { InstallConfig } from '@feishu-cc/mod/install'
import { Instance } from '@feishu-cc/mod/instance'
import type { Activity } from '@feishu-cc/mod/protocol'
import { processStart } from '../src/plugins/claude-code/process-start.ts'
import { type ClaudeSide, projectFolder } from './acceptance-claude.ts'
import { type Hooks, atEnd } from './helpers.ts'

/** The fake `claude` command, which `claude.command` names with node and the socket the fake listens on. */
export const FAKE_COMMAND = new URL('fixtures/fake-claude-command.ts', import.meta.url).pathname

/** How often a long answer writes its next line. */
export const TICK_MS = 50

/** How long a long answer runs at most, unless it is aborted. */
export const LONG_TURN_MS = 30_000

/** The version the fake reports, so that a registration says it was the fake. */
export const FAKE_VERSION = '0.0.0-fake'

/** The model the fake's answers name in the transcript. */
export const FAKE_MODEL = 'fake-haiku'

/** How long a session's process lives at most: longer than any self-test, so that none outlives it for long. */
const PROCESS_LIFE_S = 600

/** What the mod's project-level copy is called in a directory (`.claude/skills/feishu-cc`, spec §19). */
const SKILLS = join('.claude', 'skills', 'feishu-cc')

/** One run of `claude`, by the run or by the bridge (through the fake command), as the fake took it. */
export interface Call {
  readonly via: 'run' | 'command'
  readonly args: readonly string[]
  readonly cwd: string
  /** CLAUDE_CONFIG_DIR as the command had it; null when unset (the run's own calls never set it). */
  readonly configDir: string | null
}

/** How a run of `claude` ended. */
interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** A background job, by its short id, as `claude agents --json --all` lists it. */
interface Job {
  readonly short: string
  readonly sessionId: string
  readonly cwd: string
  readonly configDir: string
  readonly name: string | null
  state: string
  process: FakeProcess | undefined
}

export interface FakeClaudeOptions {
  /** The config dir of the only instance: CLAUDE_CONFIG_DIR unset means this one. */
  readonly configDir: string
  /** The trusted directory: it and every directory under it. */
  readonly trusted: string
  /** Where the fake command reaches the fake. */
  readonly socket: string
  /** How long after a resume of a session it never ran the job says `failed`. */
  readonly failAfterMs: number
}

export class FakeClaude implements ClaudeSide {
  /** Every run of `claude`, in order. */
  readonly calls: Call[]
  readonly command: readonly string[]
  readonly options: FakeClaudeOptions
  /** The mod's copies installed, by directory. */
  private readonly mods: Map<string, InstallConfig>
  /** The driver's copies installed, by directory: the exchange folder of each. */
  private readonly drivers: Map<string, string>
  private readonly jobs: Map<string, Job>
  /** The sessions it ran, so that a resume of one is known. */
  private readonly ran: Set<string>
  private readonly server: Server

  private constructor(options: FakeClaudeOptions) {
    this.options = options
    this.calls = []
    this.command = [process.execPath, FAKE_COMMAND, options.socket]
    this.mods = new Map()
    this.drivers = new Map()
    this.jobs = new Map()
    this.ran = new Set()
    this.server = createServer((socket) => {
      this.answer(socket)
    })
  }

  /** The fake, listening for its command on `options.socket`; every process it started is ended once `t` ends. */
  static async start(t: Hooks, options: FakeClaudeOptions): Promise<FakeClaude> {
    const fake = new FakeClaude(options)
    rmSync(options.socket, { force: true })
    await new Promise<void>((resolve) => fake.server.listen(options.socket, resolve))
    atEnd(t, () => fake.close())
    return fake
  }

  install(target: string, config: InstallConfig): void {
    installMod(target, config)
    this.mods.set(target, config)
  }

  installDriver(target: string, exchange: string): void {
    installDriverFiles(target, exchange)
    this.drivers.set(target, exchange)
  }

  /** `claude <args>` as the run calls it: what it printed, or rejected with an error as the runner's rejects. */
  claude(cwd: string, args: readonly string[]): Promise<string> {
    const ran = this.run({ via: 'run', args, cwd, configDir: null })
    if (ran.code !== 0) {
      return Promise.reject(new Error(`claude ${args.join(' ')} exited ${String(ran.code)}: ${ran.stderr}`))
    }
    return Promise.resolve(ran.stdout)
  }

  /** A slash command typed in the process whose driver writes to `exchange`: `{ text }`, or `{ error }`. */
  async typed(exchange: string, command: string, args: string): Promise<unknown> {
    const running = this.processes().find((process) => process.exchange === exchange)
    if (running === undefined) return { error: `no session's driver writes to ${exchange}` }
    return running.typed(command, args)
  }

  /** The mod reloads in every process that loaded it from `target`. */
  reload(target: string): void {
    for (const running of this.processes()) if (running.modFrom === target) running.reload()
  }

  loggedIn(): boolean | undefined {
    return false
  }

  /** The processes running now. */
  processes(): FakeProcess[] {
    return [...this.jobs.values()].flatMap((job) => (job.process === undefined ? [] : [job.process]))
  }

  /** Stops every process and the socket. */
  async close(): Promise<void> {
    for (const running of this.processes()) running.kill()
    await new Promise((resolve) => this.server.close(resolve))
  }

  /** One connection of the fake command: its line of JSON, run, and the answer written back. */
  private answer(socket: Socket): void {
    let read = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      read += chunk
    })
    socket.on('end', () => {
      const asked = JSON.parse(read) as Omit<Call, 'via'>
      socket.end(JSON.stringify(this.run({ via: 'command', ...asked })))
    })
  }

  /** Runs `claude` as `call` asks, recorded. */
  private run(call: Call): Ran {
    this.calls.push(call)
    const [first, second = '', third] = call.args
    if (first === '--bg')
      return third !== undefined && second === '--resume' ? this.resume(call, third) : this.start(call)
    if (first === 'stop') return this.stop(second)
    if (first === 'rm') return this.remove(second)
    if (first === 'agents') return ok(`${JSON.stringify([...this.jobs.values()].map(listed))}\n`)
    return { code: 2, stdout: '', stderr: `fake claude does not know ${call.args.join(' ')}\n` }
  }

  /** `--bg [--name <name>] [--plugin-dir <dir>]…`: a new session in the background. */
  private start(call: Call): Ran {
    if (!this.trusts(call.cwd)) return untrusted(call.cwd)
    const name = valueOf(call.args, '--name') ?? null
    const plugins = valuesOf(call.args, '--plugin-dir')
    const job = this.job(randomUUID(), call, name)
    this.launch(job, call, plugins, false)
    return ok(`${backgrounded(job)}\n`)
  }

  /** `--bg --resume <id>`: the session's job woken, or, for a session never run, one that fails a while later. */
  private resume(call: Call, sessionId: string): Ran {
    const short = sessionId.slice(0, 8)
    const known = this.jobs.get(short)
    if (known !== undefined) {
      known.state = 'running'
      this.write(known)
      if (known.process === undefined) this.launch(known, call, [], !this.ran.has(sessionId))
      return { code: 0, stdout: `${backgrounded(known)}\n`, stderr: `note: woke session ${short}\n` }
    }
    if (this.ran.has(sessionId)) {
      this.launch(this.job(sessionId, call, null), call, [], false)
      return ok(`${backgrounded(this.jobs.get(short))}\n`)
    }
    const job = this.job(sessionId, call, null)
    job.state = 'working'
    this.write(job)
    setTimeout(() => {
      if (this.jobs.get(short) !== job || job.state !== 'working') return
      job.state = 'failed'
      this.write(job, { detail: `source session ${sessionId} not found` })
    }, this.options.failAfterMs)
    return ok(`${backgrounded(job)}\n`)
  }

  /** `stop <short id>`. */
  private stop(short: string): Ran {
    const job = this.jobs.get(short)
    if (job === undefined) return { code: 1, stdout: '', stderr: `no job ${short}\n` }
    job.process?.stop()
    job.process = undefined
    job.state = 'stopped'
    this.write(job)
    return ok('')
  }

  /** `rm <short id>`: the job and its folder gone. */
  private remove(short: string): Ran {
    const job = this.jobs.get(short)
    if (job === undefined) return { code: 1, stdout: '', stderr: `no job ${short}\n` }
    job.process?.stop()
    this.jobs.delete(short)
    rmSync(join(job.configDir, 'jobs', short), { recursive: true, force: true })
    return ok('')
  }

  /** A new job of `sessionId` in the call's directory and instance. */
  private job(sessionId: string, call: Call, name: string | null): Job {
    const configDir = call.configDir ?? this.options.configDir
    const job = { short: sessionId.slice(0, 8), sessionId, cwd: call.cwd, configDir, name, state: 'running' }
    const made: Job = { ...job, process: undefined }
    this.jobs.set(made.short, made)
    this.write(made)
    return made
  }

  /** The job's process started in the call's directory, with the mods of `plugins` or else the directory's. */
  private launch(job: Job, call: Call, plugins: readonly string[], empty: boolean): void {
    const modFrom = [...plugins, join(call.cwd, SKILLS)].find((dir) => this.mods.has(dir))
    const driver = plugins.find((dir) => this.drivers.has(dir))
    job.process = new FakeProcess({
      job,
      cwd: call.cwd,
      configDirEnv: call.configDir,
      modFrom,
      mod: modFrom === undefined ? undefined : this.mods.get(modFrom),
      exchange: driver === undefined ? undefined : this.drivers.get(driver),
      empty,
    })
    this.ran.add(job.sessionId)
  }

  /** Writes the job's `jobs/<short>/state.json` as Claude Code would, with `extra`. */
  private write(job: Job, extra: Record<string, unknown> = {}): void {
    const dir = join(job.configDir, 'jobs', job.short)
    mkdirSync(dir, { recursive: true })
    const state = { state: job.state, sessionId: job.sessionId, cwd: job.cwd, updatedAt: new Date().toISOString() }
    writeFileSync(
      join(dir, 'state.json'),
      JSON.stringify({ ...state, ...(job.name === null ? {} : { name: job.name }), ...extra }),
    )
  }

  /** Whether `cwd` is the trusted directory or under it. */
  private trusts(cwd: string): boolean {
    const rest = relative(this.options.trusted, cwd)
    return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest))
  }
}

/** A run that exited 0 printing `stdout`. */
function ok(stdout: string): Ran {
  return { code: 0, stdout, stderr: '' }
}

/** What Claude Code prints and how it exits in a directory it does not trust (spec §7.8). */
function untrusted(cwd: string): Ran {
  return { code: 1, stdout: '', stderr: `Workspace not trusted: ${cwd}\nRun claude there once and accept.\n` }
}

/** The first line of a backgrounded session (spec §7.8), with its name when it has one. */
function backgrounded(job: Job | undefined): string {
  if (job === undefined) return ''
  return `backgrounded · ${job.short}${job.name === null ? '' : ` · ${job.name}`} (idle — send a prompt to start)`
}

/** A job as `claude agents --json --all` lists it. */
function listed(job: Job): Record<string, unknown> {
  const pid = job.process === undefined ? {} : { pid: job.process.pid }
  return { id: job.short, sessionId: job.sessionId, cwd: job.cwd, kind: 'background', state: job.state, ...pid }
}

/** The value after the first `flag` in `args`. */
function valueOf(args: readonly string[], flag: string): string | undefined {
  const at = args.indexOf(flag)
  return at === -1 ? undefined : args[at + 1]
}

/** The values after each `flag` in `args`. */
function valuesOf(args: readonly string[], flag: string): string[] {
  return args.flatMap((arg, at) => (arg === flag && args[at + 1] !== undefined ? [args[at + 1] ?? ''] : []))
}

/** What a process is started with. */
interface Launched {
  readonly job: Job
  readonly cwd: string
  readonly configDirEnv: string | null
  /** Where its mod was installed; undefined when it loads none. */
  readonly modFrom: string | undefined
  readonly mod: InstallConfig | undefined
  readonly exchange: string | undefined
  /** Whether it is a failed job woken: a process with the session's id and nothing of its conversation. */
  readonly empty: boolean
}

/** The turn running in a process: its id, and whether it was aborted. */
interface Running {
  readonly turnId: string
  aborted: boolean
}

/** One process of the fake Claude Code: a child process for its pid, its session, and the mod loaded in it. */
export class FakeProcess {
  readonly pid: number
  readonly modFrom: string | undefined
  readonly exchange: string | undefined
  sessionId: string
  private readonly launched: Launched
  private readonly child: ChildProcess
  private readonly startedAt: number
  /** What `$.state` keeps for the process, by session. */
  private readonly kept: Map<string, Kept>
  private activityNow: Activity
  private running: Running | undefined
  /** The uuid of the session's last transcript entry. */
  private last: string | null
  private load: FakeLoad | undefined
  private loads: number

  constructor(launched: Launched) {
    this.launched = launched
    this.modFrom = launched.modFrom
    this.exchange = launched.exchange
    this.sessionId = launched.job.sessionId
    this.child = spawn('sleep', [String(PROCESS_LIFE_S)], { stdio: 'ignore' })
    this.pid = this.child.pid ?? 0
    this.startedAt = Date.now()
    this.kept = new Map()
    this.activityNow = { status: 'idle' }
    this.running = undefined
    this.last = null
    this.load = undefined
    this.loads = 0
    this.record()
    if (launched.empty) mkdirSync(dirname(this.transcriptPath), { recursive: true })
    this.reload()
  }

  /** The transcript of the session the process is on. */
  get transcriptPath(): string {
    return join(this.launched.job.configDir, 'projects', projectFolder(this.launched.cwd), `${this.sessionId}.jsonl`)
  }

  /** The mod loaded again, as a change to its files makes Claude Code do; the old load hears nothing more. */
  reload(): void {
    this.load?.die()
    const { mod } = this.launched
    if (mod === undefined) return
    this.loads += 1
    const load = new FakeLoad(this, mod)
    this.load = load
    const identity = {
      instanceId: randomUUID(),
      loadedAt: Date.now(),
      startedAt: this.startedAt,
      enteredNow: this.loads === 1,
      cwd: this.launched.cwd,
      pid: this.pid,
      launch: { kind: 'background', jobId: this.launched.job.short } as const,
      configDir: mod.configDir,
      configDirEnv: this.launched.configDirEnv,
      claudeVersion: FAKE_VERSION,
      modVersion: '0.0.0',
    }
    load.instance = new Instance(load, new BridgeClient(load.transport, mod.token), identity, this.sessionId)
    load.instance.start()
  }

  /** `claude stop`: the session's end reported as the process exits, and the process gone. */
  stop(): void {
    const { load } = this
    if (load?.instance !== undefined) void load.instance.sessionEnded('exit', this.sessionId)
    setTimeout(() => load?.die(), 500)
    this.load = undefined
    this.kill()
  }

  /** The child process ended, and Claude Code's record of it removed. */
  kill(): void {
    this.load?.die()
    this.child.kill('SIGKILL')
    rmSync(join(this.launched.job.configDir, 'sessions', `${String(this.pid)}.json`), { force: true })
  }

  /** What the session is doing. */
  activity(): Activity {
    return this.activityNow
  }

  /** What `$.state` keeps for the process on its session now. */
  keptNow(): Kept | undefined {
    return this.kept.get(this.sessionId)
  }

  keep(value: Kept): void {
    this.kept.set(this.sessionId, value)
  }

  /** A prompt entered as the person's: its transcript entry written, and its turn run once the hook returned. */
  submit(text: string): SubmitOutcome {
    const promptId = randomUUID()
    const uuid = randomUUID()
    const origin = { kind: 'plugin', name: 'feishu-cc', asUser: true }
    const message = { role: 'user', content: text }
    this.entry({ type: 'user', uuid, promptId, origin, message, sentAtMs: Date.now() })
    setTimeout(() => void this.turn(promptId, text), 0)
    return { entered: true }
  }

  /** `/name args`, as Claude Code runs it: its output, if it printed any. */
  async runCommand(name: string, args: string): Promise<string | undefined> {
    if (name === 'e2e-slow') return this.slow(args)
    if (name === 'clear' || name === 'branch') await this.move(name)
    return undefined
  }

  /** The turn `turnId` ends, aborted, if it is the one running. */
  abort(turnId: string): void {
    if (this.running?.turnId === turnId) this.running.aborted = true
  }

  /** A command typed in the terminal through the driver: `/feishu` reaches the bridge; the rest run as they would. */
  async typed(command: string, args: string): Promise<unknown> {
    const instance = this.load?.instance
    if (command === 'feishu' && instance !== undefined) return { text: await instance.terminalCommand(args, true) }
    return { text: (await this.runCommand(command, args)) ?? '' }
  }

  /** One turn on the prompt `promptId`: started, answered as it streams, written, and completed. */
  private async turn(promptId: string, text: string): Promise<void> {
    const running = { turnId: randomUUID(), aborted: false }
    this.running = running
    this.setActivity({ status: 'busy' })
    this.instance()?.turnStarted(running.turnId, undefined, promptId)
    const answer = await this.answer(text, running)
    const message = {
      model: FAKE_MODEL,
      id: `msg_${randomUUID()}`,
      role: 'assistant',
      content: [{ type: 'text', text: answer }],
    }
    this.entry({ type: 'assistant', uuid: randomUUID(), message })
    this.instance()?.turnCompleted(running.turnId, undefined, running.aborted ? 'aborted' : 'completed')
    this.running = undefined
    this.setActivity({ status: 'idle' })
  }

  /** The model's answer to `text`, each piece of it told to the mod as it comes. */
  private async answer(text: string, running: Running): Promise<string> {
    const word = /^Reply with exactly the word: (\S+)/.exec(text)?.[1]
    const counting = /^Count from 1 to (\d+)/.test(text)
    if (!counting) {
      await pause(TICK_MS)
      const answer = word ?? 'ok'
      this.instance()?.textArrived(running.turnId, undefined, answer)
      return answer
    }
    let answer = ''
    for (let n = 1; !running.aborted && n * TICK_MS < LONG_TURN_MS; n += 1) {
      await pause(TICK_MS)
      this.instance()?.textArrived(running.turnId, undefined, `${String(n)}\n`)
      answer += `${String(n)}\n`
    }
    return answer
  }

  /** `/e2e-slow <file> <seconds>`: a line written as it starts, busy that long, and `<file>.end` as it ends. */
  private async slow(args: string): Promise<string> {
    const [file = '', seconds = '0'] = args.split(' ')
    appendFileSync(file, `${String(Date.now())}\n`)
    this.setActivity({ status: 'busy' })
    await pause(Number(seconds) * 1000)
    writeFileSync(`${file}.end`, String(Date.now()))
    this.setActivity({ status: 'idle' })
    return `e2e-slow: ${seconds} s`
  }

  /** `/clear` or `/branch`: the old session ends, and the process is on a new one, which says where it came from. */
  private async move(name: string): Promise<void> {
    const from = this.sessionId
    const instance = this.instance()
    await Promise.race([instance?.sessionEnded(name === 'clear' ? 'clear' : 'resume', from), pause(500)])
    this.sessionId = randomUUID()
    this.last = null
    this.entry({ type: 'derived-from', sessions: [{ type: 'claude_code_session', id: from, via: name }] })
    this.record()
    this.instance()?.sessionBound({ id: this.sessionId })
  }

  /** The session's state changed: told to the mod, as `session.state` is. */
  private setActivity(activity: Activity): void {
    this.activityNow = activity
    this.instance()?.activityChanged(activity)
  }

  /** The instance of the live load, if the mod is loaded. */
  private instance(): Instance | undefined {
    return this.load?.instance
  }

  /** Appends `entry` to the session's transcript, chained to the one before it. */
  private entry(entry: Record<string, unknown>): void {
    const uuid = typeof entry['uuid'] === 'string' ? entry['uuid'] : undefined
    const line = { ...entry, parentUuid: this.last, isSidechain: false, timestamp: new Date().toISOString() }
    mkdirSync(dirname(this.transcriptPath), { recursive: true })
    appendFileSync(this.transcriptPath, `${JSON.stringify(line)}\n`)
    if (uuid !== undefined) this.last = uuid
  }

  /** Claude Code's record of the process: its session and its start, as sysctl reads it. */
  private record(): void {
    const { job, cwd } = this.launched
    const procStart = processStart(this.pid)
    const record = { pid: this.pid, sessionId: this.sessionId, cwd, kind: 'bg', procStart }
    mkdirSync(join(job.configDir, 'sessions'), { recursive: true })
    writeFileSync(join(job.configDir, 'sessions', `${String(this.pid)}.json`), JSON.stringify(record))
  }
}

/** One load of the mod in a process: the Host src/hooks.ts would make from `$`, and its HTTP over the socket. */
class FakeLoad implements Host {
  instance: Instance | undefined
  private readonly process: FakeProcess
  private readonly mod: InstallConfig
  private readonly timers: Set<NodeJS.Timeout>
  /** Its requests on their way. */
  private readonly sent: Set<ClientRequest>
  private live: boolean

  constructor(process: FakeProcess, mod: InstallConfig) {
    this.process = process
    this.mod = mod
    this.timers = new Set()
    this.sent = new Set()
    this.live = true
    this.instance = undefined
  }

  /** No more of its timers fire, and its requests are dropped, none going out again: Claude Code dropped the module. */
  die(): void {
    this.live = false
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    for (const sent of this.sent) sent.destroy(new Error('the mod was unloaded'))
  }

  after(ms: number, fn: () => void): void {
    if (!this.live) return
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      if (this.live) fn()
    }, ms)
    this.timers.add(timer)
  }

  now(): number {
    return Date.now()
  }

  status(): void {
    // The status line is not looked at.
  }

  debug(): void {
    // Nor the debug log.
  }

  activity(): Promise<Activity> {
    return Promise.resolve(this.process.activity())
  }

  submit(text: string): Promise<SubmitOutcome> {
    return Promise.resolve(this.process.submit(text))
  }

  runCommand(name: string, args: string): Promise<string | undefined> {
    return this.process.runCommand(name, args)
  }

  abortTurn(turnId: string): Promise<void> {
    this.process.abort(turnId)
    return Promise.resolve()
  }

  sessionId(): Promise<string | undefined> {
    return Promise.resolve(this.process.sessionId)
  }

  transcriptPath(): Promise<string> {
    return Promise.resolve(this.process.transcriptPath)
  }

  measured(): Promise<undefined> {
    return Promise.resolve(undefined)
  }

  kept(): Promise<Kept | undefined> {
    return Promise.resolve(this.process.keptNow())
  }

  keep(value: Kept): Promise<void> {
    this.process.keep(value)
    return Promise.resolve()
  }

  /** One POST over the socket of the install configuration, as `$.http.fetch` makes it; none once the load is gone. */
  readonly transport: Transport = (asked) => this.post(asked)

  private post(asked: HttpRequest): Promise<HttpAnswer> {
    if (!this.live) return Promise.reject(new Error('the mod was unloaded'))
    return new Promise((resolve, reject) => {
      const { path, headers, body, timeoutMs } = asked
      const options = { socketPath: this.mod.socketPath, method: 'POST', path, headers, agent: false }
      const sent = request(options, (answer) => {
        let text = ''
        answer.setEncoding('utf8')
        answer.on('data', (chunk: string) => {
          text += chunk
        })
        answer.on('end', () => {
          settle()
          resolve({ status: answer.statusCode ?? 0, text })
        })
        answer.on('error', fail)
      })
      const limit = setTimeout(() => {
        sent.destroy(new Error(`no answer within ${String(timeoutMs)} ms`))
      }, timeoutMs)
      const settle = (): void => {
        clearTimeout(limit)
        this.sent.delete(sent)
      }
      function fail(error: Error): void {
        settle()
        reject(error)
      }
      this.sent.add(sent)
      sent.on('error', fail)
      sent.on('close', settle)
      sent.end(body)
    })
  }
}

/** Waits `ms`. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
