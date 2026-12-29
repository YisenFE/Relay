// The `claude-code` agent adapter's constructor (spec §7.2 "适配插件的结构和测试"): the plugin made from what the host's
// factory gets and the ports it reaches the world through. index.ts gives it the real ports, and the tests fakes,
// through a fixture plugin (test/fixtures/claude-code-plugins/), so that the members, the endpoints and the dispatch
// run on a fake process table, a fake clock, the real core and the factory's store.
//
// How the directory is split, so that each ticket adds files of its own and only a few lines here:
// - index.ts: the plugin as the loader finds it, its factory calling createClaudeCode with the real ports.
// - plugin.ts (this file): the ports' types, setup(), dispose() and the mounting, nothing else. setup() makes the
//   generation and starts what runs on its own (the check every 2 s, liveness.ts; following transcripts, ticket 31),
//   which dispose() stops; mount() hangs every handler at the root (spec §7.2 "处理函数挂在哪"): the session endpoints by
//   path template, the adapter by agent kind, the observations the plugin taps.
// - The ports, five, each a thin shell over one thing outside the bridge. Reading a process's
//   start (process-start.ts) and Claude Code's records of its processes (records.ts) are synchronous, so that the
//   members' logic runs whole inside the core's transaction (spec §7.2 "进程在不在"). Running `claude` (spec §7.7,
//   §7.8) and reading a background job's state.json (spec §7.7) are claude-run.ts; following a transcript (spec §7.4
//   item 1) is transcript-file.ts.
// - generation.ts: what one generation's handlers share, the members rebuilt from the store and changed in one
//   transaction of the core's, and the per-session key.
// - One file per endpoint, exporting its handler: hello.ts, register.ts, leave.ts, poll.ts (with the held polls and
//   whether each holder answers), start.ts, done.ts, events.ts (with the sessions' running turns), terminal.ts
//   (/terminal-command); stuck.ts times the commands the polls say run (ticket 27).
//   commands.ts turns commands, results and `unfinished` between the protocol and the core.
// - adapter.ts: the dispatch of `agent.adapter` by `op`; each op's function in a file of its own, added to its OPS.
// - members.ts, process-start.ts, records.ts: the members' logic and the real shells of the first two ports, which the
//   reference bridge imports too; transcript.ts: the transcript's parse and translation; follow.ts: following the
//   transcripts of the sessions taken over, on the real shell of transcript-file.ts.

import { type Fragment, type PluginSetupCtx } from '@excitedjs/dreamux-kernel'
import { HELLO_PATH, SESSIONS_PATH, TERMINAL_COMMAND_PATH } from '@feishu-cc/mod/protocol'
import manifest from '../../../package.json' with { type: 'json' }
import { type FactoryInput, host, sessions } from '../../host/contract.ts'
import { adapt } from './adapter.ts'
import { DONE_TEMPLATE, done } from './done.ts'
import { EVENTS_TEMPLATE, events } from './events.ts'
import { Followers, named, titleIn } from './follow.ts'
import { AGENT, type ClaudeCodeCtx, DEPS, Generation } from './generation.ts'
import { hello } from './hello.ts'
import { leave } from './leave.ts'
import { LivenessTimer, reportStored } from './liveness.ts'
import { POLL_TEMPLATE, poll } from './poll.ts'
import type { ProcessStart, UNREADABLE } from './process-start.ts'
import { register } from './register.ts'
import { START_TEMPLATE, start as startCommand } from './start.ts'
import { terminalCommand } from './terminal.ts'

/** The start of the process `pid` (protocol rule 17): its text, undefined for no such process, or UNREADABLE. */
export type StartOf = (pid: number) => ProcessStart

/** Claude Code's records of its processes, `<configDir>/sessions/<pid>.json` (protocol rule 1). */
export interface Records {
  /** The session the record of `pid` in `configDir` names; UNREADABLE when it cannot be read or names none. */
  readonly sessionOf: (configDir: string, pid: number) => string | typeof UNREADABLE
  /**
   * The sessions the records of `configDirs` show a running process on, member or not, from one read of them all; each
   * record's process is read with `startOf`, and one whose start is not its record's is gone (records.ts,
   * `recordedSessions`).
   */
  readonly shown: (configDirs: Iterable<string>, startOf: StartOf) => ReadonlySet<string>
}

/** One run of `claude` (spec §3.4): the whole argv, the command of `claude.command` first. */
export interface ClaudeRun {
  readonly argv: readonly string[]
  readonly cwd: string
  /** `CLAUDE_CONFIG_DIR` for the run: set to this, or removed from the environment when null (spec §3.4). */
  readonly configDir: string | null
  /** Past this the run is ended, and counts as timed out (45 s, spec §3.4). */
  readonly timeoutMs: number
  /** What it reads on stdin; /dev/null without. */
  readonly input?: string
}

/** How a run of `claude` ended, with what it wrote. */
export type ClaudeExit =
  | { readonly outcome: 'exited'; readonly code: number | null; readonly stdout: string; readonly stderr: string }
  | { readonly outcome: 'timedOut'; readonly stdout: string; readonly stderr: string }

/** Runs `claude` as asked; never rejects for what the run did, only says it. */
export type RunClaude = (run: ClaudeRun) => Promise<ClaudeExit>

/** `<configDir>/jobs/<jobId>/state.json` as parsed (spec §7.7, §7.8); undefined when it cannot be read or parsed. */
export type ReadJob = (configDir: string, jobId: string) => Readonly<Record<string, unknown>> | undefined

/**
 * What following a transcript tells, once for each read: the whole lines it found, in order, none when it found none;
 * a read that found the file shrunk tells `reset` first, and then the lines the file has from its start. The first
 * read is made before `follow` returns, so its lines are what the file held then (none when it is not there yet); it
 * never finds the file shrunk, so a listener stopped after it needs no `reset`.
 */
export interface TranscriptListener {
  lines(lines: readonly string[]): void
  reset?(): void
}

/** A transcript being followed, until stopped. */
export interface Following {
  stop(): void
}

/** Follows the transcript at `path` from its start, read-only (spec §7.4 item 1; the real shell, transcript-file.ts). */
export type FollowTranscript = (path: string, listener: TranscriptListener) => Following

/** The plugin's ports, and what it knows of the account it runs for. */
export interface ClaudeCodePorts {
  readonly startOf: StartOf
  readonly records: Records
  readonly runClaude: RunClaude
  readonly readJob: ReadJob
  readonly follow: FollowTranscript
  /** The last lines of the transcript at `path`, whole; none when it cannot be read (transcript-file.ts). */
  readonly lastLines: (path: string) => readonly string[]
  /** The account's home: `~` in `claude.config_dirs`, and `<home>/.claude` the default instance (spec §3.4). */
  readonly home: string
  /** The command `claude` runs with while `claude.command` is not written (spec §3.4, §16.2). */
  readonly defaultCommand: readonly string[]
}

/** The path template of a leave (protocol `leavePath`). */
export const LEAVE_TEMPLATE = '/sessions/{id}/leave'

/** What a generation's setup() hangs at the root. */
type ClaudeCodeFragment = Fragment<typeof host.members, ClaudeCodeCtx>

/** The `claude-code` plugin, reading the `claude` section, versioned as the bridge is. */
export function createClaudeCode(input: FactoryInput<'claude'>, ports: ClaudeCodePorts) {
  return host.plugin({
    name: AGENT,
    version: manifest.version,
    deps: DEPS,
    setup: (ctx) => start(input, ports, ctx),
  })
}

/**
 * One generation's setup(): its members rebuilt from the store, the stored sessions with an eligible member reported
 * attached, its check started, the sessions taken over followed (both stopped by its dispose()), and its handlers
 * mounted.
 */
function start(
  input: FactoryInput<'claude'>,
  ports: ClaudeCodePorts,
  ctx: PluginSetupCtx<readonly [], typeof DEPS, readonly []>,
): ClaudeCodeFragment {
  const { store, clock, log, installed, report } = input
  const generation = new Generation({ store, clock, log, installed, claude: input.config.claude, ports, ctx, report })
  reportStored(generation)
  const timer = new LivenessTimer(generation)
  timer.start(input.current)
  const followers = new Followers({ ctx, log, follow: ports.follow })
  followers.start()
  return mount(generation, followers, timer)
}

/** Every handler of the generation, at the root, and its dispose(). */
function mount(generation: Generation, followers: Followers, timer: LivenessTimer): ClaudeCodeFragment {
  return {
    'local.endpoint': {
      [HELLO_PATH]: (request) => hello(request),
      [SESSIONS_PATH]: (request) => register(generation, request),
      [LEAVE_TEMPLATE]: (request) => leave(generation, request),
      [POLL_TEMPLATE]: (request, release) => poll(generation, request, release),
      [START_TEMPLATE]: (request) => startCommand(generation, request),
      [DONE_TEMPLATE]: (request) => done(generation, request),
      [EVENTS_TEMPLATE]: (request) => events(generation, request),
      [TERMINAL_COMMAND_PATH]: (request) => terminalCommand(generation, request),
    },
    'agent.adapter': { [AGENT]: (request, ctx) => adapt(generation, request, ctx.signal) },
    'session.forgotten': (sessionId) => {
      generation.forgotten(sessionId)
    },
    'session.registered': ({ sessionId }) => {
      followers.registered(sessionId)
      titled(generation, sessionId)
    },
    // One not taken over is not followed: what it is called is looked up as each of its turns ends.
    'session.state': (sessionId, { state }) => {
      if (state === 'idle') titled(generation, sessionId)
    },
    'takeover.changed': (sessionId, row) => {
      followers.changed(sessionId, row)
      generation.polls.recheck()
    },
    // The terminal links to the topic.
    'binding.changed': () => {
      generation.polls.recheck()
    },
    dispose: () => {
      timer.stop()
      generation.stuck.stop()
      followers.stop()
    },
  }
}

/** Has the core call the session what the end of its transcript says it is called. */
function titled({ parts: { ctx, ports } }: Generation, sessionId: string): void {
  const all = ctx.use(sessions)
  const session = all.get(sessionId)
  if (session?.agent === AGENT) named(all, sessionId, titleIn(ports.lastLines(session.transcriptPath)))
}
