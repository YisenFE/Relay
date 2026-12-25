// The `claude-code` plugin starting sessions in the background (M6 ticket 30; brief seam 1; spec §7.7, §7.8, §3.4):
// `spawn` and `resume` asked through `agent.adapter` as the core asks them, and a background session's registration,
// on the plugin's fixture (test/claude-code-world.ts), whose fake machine runs a fake `claude` and holds jobs'
// state.json; the fake clock moved through a resume's watch; what came of it read from the runs of `claude`, the
// answers, the log and the core.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AdapterAnswer, SpawnForm } from '../src/host/contract.ts'
import { AGENT, launchKey } from '../src/plugins/claude-code/generation.ts'
import type { ClaudeExit, ClaudeRun } from '../src/plugins/claude-code/plugin.ts'
import { failureSince, ResumeWatch, WATCH_EVERY_MS, WATCH_LIMIT_MS } from '../src/plugins/claude-code/resume.ts'
import { CONFIG_DIR, registrationOf, type World, world } from './claude-code-world.ts'
import { FAKE_JOB, jobKey, machine, recordKey } from './fixtures/machine.ts'
import { UNREGISTERED_MS } from '../src/plugins/claude-code/unregistered.ts'
import { FakeClock, sleep, until } from './helpers.ts'

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** A session id as Claude Code makes them, and the short id of its job: its first 8 characters. */
const SID = 'c0ffee00-1111-4222-8333-444455556666'
const JOB = 'c0ffee00'

/** The time `at` as state.json writes it. */
function iso(at: number): string {
  return new Date(at).toISOString()
}

function exited(code: number | null, stdout = '', stderr = ''): ClaudeExit {
  return { outcome: 'exited', code, stdout, stderr }
}

/** What a run that times out answers. */
const TIMED_OUT: ClaudeExit = { outcome: 'timedOut', stdout: '', stderr: 'Starting background service…\n' }

/** A run of `claude` as the plugin asks it, the fake machine's default command first. */
function runOf(args: readonly string[], cwd: string, configDir: string | null): ClaudeRun {
  return { argv: ['claude', ...args], cwd, configDir, timeoutMs: 45_000 }
}

/** The runs of `claude` so far, by their arguments after the command. */
function argsRun(): string[][] {
  return machine.runs.map((run) => run.argv.slice(1))
}

/** Not answered yet. */
const PENDING = 'pending'

/**
 * Asks the plugin to resume `sessionId`, as the core does, and waits until its job is being watched or it answered:
 * the answer, and what it is so far.
 */
async function resuming(w: World, sessionId = SID, signal?: AbortSignal) {
  const answer = w.adapter(AGENT, { op: 'resume', sessionId }, signal)
  let got: AdapterAnswer | undefined | typeof PENDING | Error = PENDING
  answer.then(
    (value) => {
      got = value
    },
    (error: unknown) => {
      got = error instanceof Error ? error : new Error(String(error))
    },
  )
  await until(() => w.clock.pending(WATCH_EVERY_MS) === 1 || got !== PENDING)
  return { answer, got: () => got }
}

/** Lets what the fake clock just fired run on. */
async function settled(): Promise<void> {
  await sleep(20)
}

/** A started world whose session SID was registered from a terminal with `rest`, its process gone since. */
async function detachedWorld(t: Parameters<typeof world>[0], rest: Parameters<typeof registrationOf>[3] = {}) {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, { sessionId: SID, configDirEnv: '/u/other', cwd: '/w/a', ...rest }))
  machine.gone.add(101)
  return w
}

// --- spawn ----------------------------------------------------------------------------------------------------------

test('spawn: `claude --bg --name <name>` in the directory asked, the default instance with CLAUDE_CONFIG_DIR removed, within 45 s; the short id of the line that says it backgrounded is the ticket', async (t) => {
  const w = world(t)
  await w.start()
  machine.answer = () =>
    exited(
      0,
      'Starting…\nbackgrounded · 254be3e5 · feishu-1 (idle — send a prompt to start)\n  claude attach 254be3e5\n',
      "(eval):1: can't change option: zle\n",
    )
  assert.deepEqual(await w.adapter(AGENT, { op: 'spawn', cwd: '/work/a', name: 'feishu-1' }), { ticket: '254be3e5' })
  assert.deepEqual(machine.runs, [runOf(['--bg', '--name', 'feishu-1'], '/work/a', null)])
  assert.deepEqual(w.lines('claude-code.ran').at(-1)?.['detail'], {
    argv: ['claude', '--bg', '--name', 'feishu-1'],
    cwd: '/work/a',
    configDir: null,
    code: 0,
    stderr: "(eval):1: can't change option: zle\n",
  })
  machine.answer = () => exited(0, 'backgrounded · 9f00aa11 (idle — send a prompt to start)\n')
  assert.deepEqual(await w.adapter(AGENT, { op: 'spawn', cwd: '/w', name: 'n' }), { ticket: '9f00aa11' }, 'no name')
  assert.deepEqual(w.lines('claude-code.spawn-failed'), [])
  await w.adapter(AGENT, { op: 'spawn', cwd: '/w', name: '修登录页 1a2b3c4d' })
  const logged = w.lines('claude-code.ran').at(-1)?.['detail'] as { readonly argv: readonly string[] }
  assert.equal(logged.argv.at(-1), '1a2b3c4d', 'the log has no word of what the person said')
})

test('spawn: in the instance of the first of claude.config_dirs, ~ the home, with claude.command as written, the arguments appended', async (t) => {
  const w = world(t, { dirs: ['~/other/', '~/.claude'], command: ['/bin/sh', '-c', 'claude "$@"', 'claude'] })
  await w.start()
  assert.deepEqual(await w.adapter(AGENT, { op: 'spawn', cwd: '/w', name: 'a b' }), { ticket: FAKE_JOB })
  await w.reload({ dirs: ['/u/.claude/', '/x'] })
  assert.deepEqual(await w.adapter(AGENT, { op: 'spawn', cwd: '/w', name: 'c' }), { ticket: FAKE_JOB })
  await w.reload({ dirs: ['/elsewhere'] })
  assert.deepEqual(await w.adapter(AGENT, { op: 'spawn', cwd: '/w', name: 'd' }), { ticket: FAKE_JOB })
  assert.deepEqual(machine.runs, [
    {
      argv: ['/bin/sh', '-c', 'claude "$@"', 'claude', '--bg', '--name', 'a b'],
      cwd: '/w',
      configDir: '/u/other',
      timeoutMs: 45_000,
    },
    runOf(['--bg', '--name', 'c'], '/w', null),
    runOf(['--bg', '--name', 'd'], '/w', '/elsewhere'),
  ])
})

test('spawn fails in one of three ways, said for the person, the run’s own words logged as claude-code.spawn-failed: the directory not trusted; no end in 45 s; else the exit status and the last line of stderr', async (t) => {
  const w = world(t)
  await w.start()
  const spawn = () => w.adapter(AGENT, { op: 'spawn', cwd: '/w/new', name: 'n' })
  const untrusted =
    "(eval):1: can't change option: zle\nWorkspace not trusted. Run `claude` in /w/new once and accept the trust prompt, then retry.\n"
  machine.answer = () => exited(1, '', untrusted)
  assert.deepEqual(await spawn(), {
    failed: '这个目录还没被 Claude Code 信任：先在电脑终端里进入 /w/new 运行一次 claude、接受信任提示，再新开',
  })
  machine.answer = () => TIMED_OUT
  assert.deepEqual(await spawn(), { failed: '启动 Claude Code 超过 45 秒没有结果' })
  machine.answer = () => exited(2, '', "(eval):1: can't change option: zle\n  boom  \n\n")
  assert.deepEqual(await spawn(), { failed: '启动 Claude Code 失败（退出码 2）：boom' })
  machine.answer = () => exited(1, '', 'Workspace trusted? no idea\n')
  assert.deepEqual(await spawn(), { failed: '启动 Claude Code 失败（退出码 1）：Workspace trusted? no idea' })
  machine.answer = () => exited(2, '', untrusted)
  assert.match(JSON.stringify(await spawn()), /退出码 2/, 'untrusted only with exit status 1')
  machine.answer = () => exited(0, 'backgrounded · 254BE3E5 (idle)\nbackgrounded · 254be3e (idle)\n')
  assert.deepEqual(await spawn(), { failed: '启动 Claude Code 失败（退出码 0）' }, 'no short id in its stdout')
  machine.answer = () => exited(null, '', 'spawn claude ENOENT')
  assert.deepEqual(await spawn(), { failed: '启动 Claude Code 失败（没有退出码）：spawn claude ENOENT' })
  machine.answer = () => exited(3, 'backgrounded · 254be3e5 (idle)\n')
  assert.deepEqual(await spawn(), { failed: '启动 Claude Code 失败（退出码 3）' }, 'a short id with a failed exit')
  const logged = w.lines('claude-code.spawn-failed').map((line) => line['detail'])
  assert.equal(logged.length, 8)
  assert.deepEqual(logged[0], {
    purpose: 'spawn',
    cwd: '/w/new',
    failed: '这个目录还没被 Claude Code 信任：先在电脑终端里进入 /w/new 运行一次 claude、接受信任提示，再新开',
    code: 1,
    stderr: untrusted,
  })
  assert.deepEqual(logged[1], {
    purpose: 'spawn',
    cwd: '/w/new',
    failed: '启动 Claude Code 超过 45 秒没有结果',
    timedOut: true,
    stderr: 'Starting background service…\n',
  })
})

test('through the core: a form’s session is started by the adapter, its ticket recorded, and its registration as a background job with that short id recognised', async (t) => {
  const w = world(t)
  await w.start()
  machine.answer = () => exited(0, 'backgrounded · 254be3e5 (idle — send a prompt to start)\n')
  const form: SpawnForm = { cardId: 'om_form', messageId: null, path: 'new', agent: AGENT, cwd: '/w/a', text: 'hi' }
  await w.via().inbound.claimSpawn(form)
  await until(() => w.via().inbound.get('spawn:om_form')?.spawn?.progress === 'launched')
  const spawn = w.via().inbound.get('spawn:om_form')?.spawn
  assert.ok(spawn)
  assert.equal(spawn.ticket, '254be3e5')
  assert.deepEqual(argsRun(), [['--bg', '--name', spawn.name]])
  assert.equal(machine.runs[0]?.cwd, '/w/a')
  await w.register(registrationOf('i-1', 101, T, { sessionId: SID, launch: { kind: 'background', jobId: '254be3e5' } }))
  assert.equal(w.via().inbound.get('spawn:om_form')?.spawn?.progress, 'arrived')
  assert.equal(w.via().inbound.get('spawn:om_form')?.sessionId, SID)
})

// --- registration ---------------------------------------------------------------------------------------------------

test('a background session registers with its job’s short id as its ticket and its state.json’s name as its name; a terminal with neither; a job with no state.json or no name, no name', async (t) => {
  const w = world(t)
  await w.start()
  machine.jobs.set(jobKey(CONFIG_DIR, 'a1b2c3d4'), { state: 'running', name: 'feishu-m606a001', nameSource: 'user' })
  machine.jobs.set(jobKey('/u/two', 'a1b2c3d4'), { state: 'running', name: 'in another instance' })
  machine.jobs.set(jobKey(CONFIG_DIR, 'b1b2c3d4'), { state: 'running', name: 5 })
  const background = (jobId: string) => ({ launch: { kind: 'background' as const, jobId } })
  await w.register(registrationOf('i-1', 101, T, background('a1b2c3d4')))
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2', ...background('b1b2c3d4') }))
  await w.register(registrationOf('i-3', 103, T, { sessionId: 's-3', ...background('d1b2c3d4') }))
  await w.register(registrationOf('i-4', 104, T, { sessionId: 's-4' }))
  const names = ['s-1', 's-2', 's-3', 's-4'].map((id) => w.via().sessions.get(id)?.name)
  assert.deepEqual(names, ['feishu-m606a001', null, null, null])
})

test('through the core: a started session that registers with another short id is recognised by the name its state.json gives', async (t) => {
  const w = world(t)
  await w.start()
  machine.answer = () => exited(0, 'backgrounded · 254be3e5 (idle — send a prompt to start)\n')
  const form: SpawnForm = { cardId: 'om_form', messageId: null, path: 'new', agent: AGENT, cwd: '/w/a', text: 'hi' }
  await w.via().inbound.claimSpawn(form)
  await until(() => w.via().inbound.get('spawn:om_form')?.spawn?.progress === 'launched')
  const name = w.via().inbound.get('spawn:om_form')?.spawn?.name
  machine.jobs.set(jobKey(CONFIG_DIR, '77777777'), { state: 'running', name })
  await w.register(registrationOf('i-1', 101, T, { sessionId: SID, launch: { kind: 'background', jobId: '77777777' } }))
  assert.equal(w.via().inbound.get('spawn:om_form')?.sessionId, SID)
})

// --- resume ---------------------------------------------------------------------------------------------------------

test('resume: `claude --bg --resume <session id>` and nothing else, in the session’s directory, its process’s CLAUDE_CONFIG_DIR set back; true once 20 s of its job went by', async (t) => {
  const w = await detachedWorld(t)
  const resume = await resuming(w)
  assert.deepEqual(machine.runs, [runOf(['--bg', '--resume', SID], '/w/a', '/u/other')])
  w.clock.advance(WATCH_LIMIT_MS - WATCH_EVERY_MS)
  await settled()
  assert.equal(resume.got(), PENDING, 'read 19 times')
  w.clock.advance(WATCH_EVERY_MS)
  assert.equal(await resume.answer, true)
  assert.equal(w.clock.pending(WATCH_EVERY_MS), 0)
  assert.deepEqual(w.lines('claude-code.config-dir-guessed'), [])
})

test('resume: a process that ran with no CLAUDE_CONFIG_DIR is resumed with none', async (t) => {
  const w = await detachedWorld(t, { configDirEnv: null })
  const resume = await resuming(w)
  assert.deepEqual(machine.runs, [runOf(['--bg', '--resume', SID], '/w/a', null)])
  w.clock.advance(WATCH_LIMIT_MS)
  assert.equal(await resume.answer, true)
})

test('resume with nothing kept of what the process ran with: guessed from the core’s config dir, <home>/.claude none, any other itself, and logged as claude-code.config-dir-guessed', async (t) => {
  const w = world(t)
  await w.start()
  for (const [sessionId, configDir] of [
    [SID, '/u/.claude'],
    ['d00dfeed-1111-4222-8333-444455556666', '/u/two'],
  ] as const) {
    w.via().sessions.upsert({
      sessionId,
      agent: AGENT,
      configDir,
      cwd: '/w/b',
      transcriptPath: `${configDir}/projects/p/${sessionId}.jsonl`,
      kind: 'terminal',
      name: null,
      capabilities: [],
    })
    assert.equal(w.stored().get(launchKey(sessionId)), undefined)
    const resume = await resuming(w, sessionId)
    w.clock.advance(WATCH_LIMIT_MS)
    assert.equal(await resume.answer, true)
  }
  assert.deepEqual(machine.runs, [
    runOf(['--bg', '--resume', SID], '/w/b', null),
    runOf(['--bg', '--resume', 'd00dfeed-1111-4222-8333-444455556666'], '/w/b', '/u/two'),
  ])
  const guessed = w.lines('claude-code.config-dir-guessed')
  assert.deepEqual(
    guessed.map((line) => [line['level'], line['session'], line['detail']]),
    [
      ['warn', SID, { configDir: '/u/.claude', configDirEnv: null }],
      ['warn', 'd00dfeed-1111-4222-8333-444455556666', { configDir: '/u/two', configDirEnv: '/u/two' }],
    ],
  )
})

test('resume: a job of the session that failed before is removed first; a failure written before the resume started does not count, and it is true after 20 s', async (t) => {
  const w = await detachedWorld(t)
  machine.jobs.set(jobKey(CONFIG_DIR, JOB), { state: 'failed', detail: 'old', updatedAt: iso(T - 60_000) })
  machine.answer = (run) =>
    run.argv.includes('--bg') ? exited(0, `backgrounded · ${JOB} (idle — send a prompt to start)\n`) : exited(0)
  const resume = await resuming(w)
  assert.deepEqual(machine.runs, [
    runOf(['rm', JOB], '/w/a', '/u/other'),
    runOf(['--bg', '--resume', SID], '/w/a', '/u/other'),
  ])
  w.clock.advance(WATCH_LIMIT_MS)
  assert.equal(await resume.answer, true)
  assert.equal(machine.runs.length, 2, 'the old failure is not removed again')
})

test('resume: a failed job that cannot be removed is not woken: no resume is run, and the answer says so', async (t) => {
  for (const exit of [TIMED_OUT, exited(1, '', 'no')]) {
    const w = await detachedWorld(t)
    machine.jobs.set(jobKey(CONFIG_DIR, JOB), { state: 'failed', updatedAt: iso(T - 60_000) })
    machine.answer = () => exit
    assert.deepEqual(await w.adapter(AGENT, { op: 'resume', sessionId: SID }), {
      failed: '上次续接失败留下的后台任务没能清掉，这次没有续接',
    })
    assert.deepEqual(argsRun(), [['rm', JOB]])
  }
})

test('resume: a job of the session in another state is left alone', async (t) => {
  const w = await detachedWorld(t)
  machine.jobs.set(jobKey(CONFIG_DIR, JOB), { state: 'done', updatedAt: iso(T - 60_000) })
  const resume = await resuming(w)
  assert.deepEqual(argsRun(), [['--bg', '--resume', SID]])
  w.clock.advance(WATCH_LIMIT_MS)
  assert.equal(await resume.answer, true)
})

test('resume: the job failing within 20 s of the start is removed, and the answer says why with Claude Code’s detail', async (t) => {
  const w = await detachedWorld(t)
  machine.answer = (run) =>
    run.argv.includes('--bg') ? exited(0, `backgrounded · ${JOB} (idle — send a prompt to start)\n`) : exited(0)
  machine.jobs.set(jobKey(CONFIG_DIR, JOB), { state: 'working', updatedAt: iso(T) })
  const resume = await resuming(w)
  w.clock.advance(10 * WATCH_EVERY_MS)
  await settled()
  assert.equal(resume.got(), PENDING)
  machine.jobs.set(jobKey(CONFIG_DIR, JOB), {
    state: 'failed',
    detail: `source session ${SID} not found`,
    updatedAt: iso(w.clock.now()),
  })
  w.clock.advance(WATCH_EVERY_MS)
  assert.deepEqual(await resume.answer, { failed: `Claude Code 没能续接这个会话：source session ${SID} not found` })
  assert.deepEqual(argsRun(), [
    ['--bg', '--resume', SID],
    ['rm', JOB],
  ])
  assert.equal(machine.runs[1]?.configDir, '/u/other')
})

test('resume: a member registering within the 20 s answers true at the next read', async (t) => {
  const w = await detachedWorld(t)
  const resume = await resuming(w)
  w.clock.advance(3 * WATCH_EVERY_MS)
  await w.register(registrationOf('i-2', 202, T, { sessionId: SID, launch: { kind: 'background', jobId: FAKE_JOB } }))
  await settled()
  assert.equal(resume.got(), PENDING)
  w.clock.advance(WATCH_EVERY_MS)
  assert.equal(await resume.answer, true)
  assert.equal(w.clock.pending(WATCH_EVERY_MS), 0)
  assert.equal(machine.runs.length, 1)
})

test('resume: a start that fails at once says why as a spawn does, and is logged', async (t) => {
  const w = await detachedWorld(t)
  machine.answer = () => exited(1, '', 'Workspace not trusted. Run `claude` in /w/a once\n')
  const resume = await resuming(w)
  assert.deepEqual(await resume.answer, {
    failed: '这个目录还没被 Claude Code 信任：先在电脑终端里进入 /w/a 运行一次 claude、接受信任提示，再新开',
  })
  assert.deepEqual(
    w.lines('claude-code.spawn-failed').map((line) => (line['detail'] as Record<string, unknown>)['purpose']),
    ['resume'],
  )
})

test('resume: a call aborted stops reading its job, and removes nothing', async (t) => {
  const w = await detachedWorld(t)
  const abort = new AbortController()
  const resume = await resuming(w, SID, abort.signal)
  abort.abort()
  await assert.rejects(resume.answer)
  assert.equal(w.clock.pending(WATCH_EVERY_MS), 0)
  machine.jobs.set(jobKey(CONFIG_DIR, FAKE_JOB), { state: 'failed', updatedAt: iso(w.clock.now()) })
  w.clock.advance(WATCH_LIMIT_MS)
  assert.equal(machine.runs.length, 1)
})

test('the watch of a resume answers true, never throwing, once its call is aborted, before or while it reads', async () => {
  const clock = new FakeClock(T)
  const reads: string[] = []
  const parts = {
    clock,
    since: T,
    read: () => {
      reads.push('read')
      return undefined
    },
    attached: () => false,
    remove: () => Promise.resolve(),
  }
  const before = new AbortController()
  before.abort()
  assert.equal(await new ResumeWatch(parts).watch(before.signal), true)
  const during = new AbortController()
  const watched = new ResumeWatch(parts).watch(during.signal)
  clock.advance(WATCH_EVERY_MS)
  during.abort()
  assert.equal(await watched, true)
  clock.advance(WATCH_LIMIT_MS)
  assert.deepEqual(reads, ['read'])
})

test('the watch answers once: a failure being removed when the call aborts is answered true', async () => {
  const clock = new FakeClock(T)
  let removed: () => void = () => undefined
  const abort = new AbortController()
  const watched = new ResumeWatch({
    clock,
    since: T,
    read: () => ({ state: 'failed', updatedAt: T }),
    attached: () => false,
    remove: () =>
      new Promise<void>((resolve) => {
        removed = resolve
      }),
  }).watch(abort.signal)
  clock.advance(WATCH_EVERY_MS)
  abort.abort()
  removed()
  assert.equal(await watched, true)
})

test('a failure counts from the start of its resume: updatedAt at or after it, as text or a number; none, or one that is no time, does not', () => {
  const failed = 'Claude Code 没能续接这个会话'
  assert.equal(failureSince({ state: 'failed', updatedAt: iso(T) }, T), failed)
  assert.equal(failureSince({ state: 'failed', updatedAt: T + 1 }, T), failed)
  assert.equal(failureSince({ state: 'failed', updatedAt: iso(T - 1) }, T), undefined)
  assert.equal(failureSince({ state: 'failed', updatedAt: 'yesterday' }, T), undefined)
  assert.equal(failureSince({ state: 'failed' }, T), undefined)
  assert.equal(failureSince({ state: 'running', updatedAt: iso(T) }, T), undefined)
  assert.equal(failureSince(undefined, T), undefined)
})

test('resume: a failure with no detail says only that it failed', async (t) => {
  const w = await detachedWorld(t)
  const resume = await resuming(w)
  machine.jobs.set(jobKey(CONFIG_DIR, FAKE_JOB), { state: 'failed', detail: '', updatedAt: iso(w.clock.now()) })
  w.clock.advance(WATCH_EVERY_MS)
  assert.deepEqual(await resume.answer, { failed: 'Claude Code 没能续接这个会话' })
})

// --- a process still on the session ---------------------------------------------------------------------------------

test('resume of a session an eligible member is still on: the check reports it attached, nothing is run, true; the message waiting for the resume goes to its holder', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, { sessionId: SID }))
  w.via().sessions.setLiveness(SID, 'detached')
  w.via().takeover.set(SID, true, 'test')
  const claim = await w.via().inbound.claim(w.message('om_1', w.bind(SID)))
  assert.deepEqual(claim, { outcome: 'first', state: 'queued' })
  await until(() => w.via().inbound.get('om_1')?.state === 'sent')
  assert.equal(w.via().sessions.get(SID)?.liveness, 'attached')
  assert.deepEqual(machine.runs, [])
  assert.equal(await w.adapter(AGENT, { op: 'resume', sessionId: SID }), true)
  assert.deepEqual(machine.runs, [])
})

test('resume of a session only a process with its mod off is on: the check reports it blocked, nothing is run, true; the message waiting for the resume is taken back', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, { sessionId: SID }))
  await w.leave('i-1', SID)
  w.via().sessions.setLiveness(SID, 'detached')
  w.via().takeover.set(SID, true, 'test')
  await w.via().inbound.claim(w.message('om_1', w.bind(SID)))
  await until(() => w.via().inbound.get('om_1')?.state === 'rejected')
  assert.equal(w.via().inbound.get('om_1')?.reason?.code, 'blocked')
  assert.equal(w.via().sessions.get(SID)?.liveness, 'blocked')
  assert.equal(await w.adapter(AGENT, { op: 'resume', sessionId: SID }), true)
  assert.deepEqual(machine.runs, [])
})

test('resume of a session a terminal without the mod is on, as its config dir’s records show: blocked, nothing run', async (t) => {
  const w = await detachedWorld(t)
  machine.records.set(recordKey(CONFIG_DIR, 300), SID)
  assert.equal(await w.adapter(AGENT, { op: 'resume', sessionId: SID }), true)
  assert.equal(w.via().sessions.get(SID)?.liveness, 'blocked')
  assert.deepEqual(machine.runs, [])
})

test('through the core: a message to a blocked session asks for no resume', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, { sessionId: SID }))
  await w.leave('i-1', SID)
  w.clock.advance(6000)
  assert.equal(w.via().sessions.get(SID)?.liveness, 'blocked')
  w.via().takeover.set(SID, true, 'test')
  const claim = await w.via().inbound.claim(w.message('om_1', w.bind(SID)))
  assert.deepEqual(claim, { outcome: 'first', state: 'rejected' })
  await settled()
  assert.deepEqual(machine.runs, [])
})

test('resume of a session the core never registered fails at once, saying so, and runs nothing', async (t) => {
  const w = world(t)
  await w.start()
  assert.deepEqual(await w.adapter(AGENT, { op: 'resume', sessionId: SID }), {
    failed: `会话 ${SID} 没有登记过`,
  })
  assert.deepEqual(machine.runs, [])
})

test('resume: a member that registers while the failed job is being removed is not resumed over: nothing more is run, true', async (t) => {
  const w = await detachedWorld(t)
  machine.jobs.set(jobKey(CONFIG_DIR, JOB), { state: 'failed', detail: 'old', updatedAt: iso(T - 60_000) })
  const removed = Promise.withResolvers<undefined>()
  machine.answer = async (run) => {
    if (run.argv.includes('rm')) await removed.promise
    return exited(0)
  }
  const answer = w.adapter(AGENT, { op: 'resume', sessionId: SID })
  await until(() => machine.runs.length === 1)
  machine.gone.delete(101)
  await w.register(registrationOf('i-2', 101, T, { sessionId: SID, configDirEnv: '/u/other', cwd: '/w/a' }))
  removed.resolve(undefined)
  assert.equal(await answer, true)
  assert.deepEqual(argsRun(), [['rm', JOB]])
})

// --- a resume's own process, not registered yet -----------------------------------------------------------------------

/** Session SID detached, and the message om_1 in its topic waiting for the resume it started, whose process runs. */
async function resumingFromFeishu(t: Parameters<typeof world>[0]): Promise<World> {
  const w = await detachedWorld(t)
  await w.walk(6000)
  assert.equal(w.via().sessions.get(SID)?.liveness, 'detached')
  w.via().takeover.set(SID, true, 'test')
  await w.via().inbound.claim(w.message('om_1', w.bind(SID)))
  await until(() => w.clock.pending(WATCH_EVERY_MS) === 1)
  machine.records.set(recordKey(CONFIG_DIR, 202), SID)
  return w
}

/** Moves the clock `ms` on, a second at a time, letting what falls due run. */
async function pass(w: World, ms: number): Promise<void> {
  for (let gone = 0; gone < ms; gone += 1000) {
    await w.walk(1000)
    await sleep(2)
  }
}

test('through the core: the process a resume started, on the session and not registered yet, does not turn the message away: once it registers, the message goes to it', async (t) => {
  const w = await resumingFromFeishu(t)
  await pass(w, 12_000)
  assert.equal(w.via().inbound.get('om_1')?.state, 'queued')
  await w.register(registrationOf('i-2', 202, w.clock.now(), { sessionId: SID }))
  await w.idle()
  assert.equal(w.via().inbound.get('om_1')?.state, 'sent')
})

test('through the core: a resume whose process runs 12 s unregistered before its job fails gives the person the resume’s own failure, not that the session is blocked', async (t) => {
  const w = await resumingFromFeishu(t)
  await pass(w, 12_000)
  assert.equal(w.via().sessions.get(SID)?.liveness, 'detached')
  const detail = `source session ${SID} not found`
  machine.jobs.set(jobKey(CONFIG_DIR, FAKE_JOB), { state: 'failed', detail, updatedAt: iso(w.clock.now()) })
  machine.gone.add(202)
  await pass(w, 1000)
  await until(() => w.via().inbound.get('om_1')?.state === 'failed')
  assert.deepEqual(w.via().inbound.get('om_1')?.reason, {
    code: 'resume-failed',
    text: `Claude Code 没能续接这个会话：${detail}`,
  })
})

test('through the core: a process still not registered 10 s after the resume’s watch ended blocks the session, and the message is turned away', async (t) => {
  const w = await resumingFromFeishu(t)
  await pass(w, WATCH_LIMIT_MS + UNREGISTERED_MS - 2000)
  assert.equal(w.via().inbound.get('om_1')?.state, 'queued')
  await pass(w, 6000)
  assert.equal(w.via().sessions.get(SID)?.liveness, 'blocked')
  assert.equal(w.via().inbound.get('om_1')?.reason?.code, 'blocked')
})

test('the check before a resume counts an unregistered process at once on its own session only: resuming another does not block one being resumed', async (t) => {
  const w = await resumingFromFeishu(t)
  await w.register(registrationOf('i-3', 103, w.clock.now(), { sessionId: 's-2' }))
  machine.gone.add(103)
  const other = w.adapter(AGENT, { op: 'resume', sessionId: 's-2' })
  await until(() => argsRun().length === 2)
  await w.idle()
  assert.deepEqual(argsRun()[1], ['--bg', '--resume', 's-2'])
  assert.equal(w.via().sessions.get(SID)?.liveness, 'detached')
  assert.equal(w.via().inbound.get('om_1')?.state, 'queued')
  await pass(w, WATCH_LIMIT_MS)
  assert.equal(await other, true)
})
