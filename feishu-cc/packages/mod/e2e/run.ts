// node e2e/run.ts <trusted directory> <evidence directory>
//
// The end-to-end check of the mod inside Claude Code, where the unit tests stand in for Claude Code's `on` and `$`. It
// installs the mod the way feishu-cc install will (the files of MOD_FILES plus a generated hooks/install-config.ts)
// into a scratch folder, checks it with `claude plugin validate`, starts the reference bridge (bridge.ts) on a Unix
// socket there, and loads the copy into a throwaway background session (`claude --bg --plugin-dir`, in a directory
// Claude Code already trusts; never installed for the user), beside two fixture plugins: the driver (e2e/driver), which
// types slash commands, and the catcher (e2e/catcher), which answers them unrun while its marker is there. The bridge
// then drives the session: /feishu, the names of the protocol's lists of slash commands as Claude Code resolves them, a
// submit, a busy session holding a submit, aborts, an abort while a slow slash command runs, /clear typed in the
// terminal, /resume, a bridge at fault, a bridge restart, a reload of the mod while a command runs, and a slash command
// that opens a dialog. It sends real prompts to the model (haiku). The session is stopped and removed at the end, and
// the scratch folder deleted; the transcript stays under the configuration directory's projects/ folder. The pieces it
// shares with the bridge's acceptance runner are in e2e/launch.ts.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { NOT_AVAILABLE } from '../src/commands.ts'
import {
  type Command,
  DIALOG_WITHOUT_ARGUMENTS,
  type Registration,
  RESUME_ALIASES,
  SESSION_MOVING,
  type SessionEvent,
} from '../src/protocol.ts'
import { processStart } from '@feishu-cc/bridge/claude-code/process-start'
import { recordedOn } from '@feishu-cc/bridge/claude-code/records'
import { ReferenceBridge } from './bridge.ts'
import {
  CATCH_MARKER,
  claude as claudeIn,
  install,
  installCatcher,
  installDriver,
  RESOLVED_PREFIX,
  typed,
  until,
} from './launch.ts'

function argument(index: number): string {
  const value = process.argv[2 + index]
  if (value === undefined) throw new Error('usage: node e2e/run.ts <trusted dir> <evidence dir>')
  return value
}
const trusted = argument(0)
const evidence = argument(1)
const configDir = process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude')
const steps: { step: string; ok: boolean; note?: string }[] = []

function claude(args: readonly string[]): string {
  return claudeIn(trusted, args)
}

async function step(name: string, run: () => Promise<string | undefined>): Promise<void> {
  process.stdout.write(`… ${name}\n`)
  try {
    const note = await run()
    steps.push(note === undefined ? { step: name, ok: true } : { step: name, ok: true, note })
    process.stdout.write(`✔ ${name}${note === undefined ? '' : ` (${note})`}\n`)
  } catch (error) {
    steps.push({ step: name, ok: false, note: String(error) })
    process.stdout.write(`✘ ${name}: ${String(error)}\n`)
  }
}

function eventsOf(bridge: ReferenceBridge, sessionId: string, from = 0): SessionEvent[] {
  return bridge.events.slice(from).flatMap((item) => (item.sessionId === sessionId ? [item.event] : []))
}

interface Entry {
  readonly type?: string
  readonly origin?: unknown
  readonly promptId?: string
  readonly message?: { readonly content?: unknown }
}

/** The transcript's user entries for a prompt the mod submitted. */
function submittedEntries(transcriptPath: string, text: string): Entry[] {
  return readFileSync(transcriptPath, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Entry)
    .filter((item) => item.type === 'user' && item.origin !== undefined && JSON.stringify(item.message).includes(text))
}

function submittedEntry(transcriptPath: string, text: string): Entry {
  const [entry] = submittedEntries(transcriptPath, text)
  if (entry === undefined) throw new Error(`no user entry for ${JSON.stringify(text)} in ${transcriptPath}`)
  return entry
}

/** How many times /e2e-slow ran with this file: it writes one line as it starts. */
function runs(file: string): number {
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line !== '').length
    : 0
}

function slow(id: string, file: string, seconds: number): Command {
  return { kind: 'slash', id, name: 'e2e-slow', args: `${file} ${String(seconds)}` }
}

function isTurnStart(event: SessionEvent): event is Extract<SessionEvent, { kind: 'turn.start' }> {
  return event.kind === 'turn.start'
}

async function result(bridge: ReferenceBridge, sessionId: string, command: Command): Promise<unknown> {
  bridge.enqueue(sessionId, command)
  return until(`the result of ${command.id}`, () => bridge.results.get(command.id))
}

/**
 * Names tried in the hope of finding an alias of /resume, /clear or /branch the protocol's lists lack: Claude Code lists
 * no aliases (`$.command.list()` gives none), so a new one is found only by trying its name.
 */
const GUESSES: readonly string[] = [
  'restore',
  'switch',
  'open',
  'load',
  'fresh',
  'fork',
  'reopen',
  'recover',
  'return',
  'back',
  'history',
  'sessions',
  'session',
  'conversation',
  'conversations',
  'start',
  'restart',
  'reload',
  'wipe',
  'empty',
  'blank',
  'split',
  'copy',
  'duplicate',
  'checkout',
  'clone',
  'newsession',
  'new-session',
  'continue-session',
  'resume-session',
]

/**
 * The name Claude Code resolves `name` to, as the catcher saw it; undefined for a name it has no command by. Throws
 * when the command was not caught, so that no further name runs: one not caught would run for real.
 */
async function resolved(exchange: string, name: string): Promise<string | undefined> {
  const got = (await typed(exchange, name, '')) as { readonly text?: unknown; readonly error?: unknown }
  if (typeof got.text === 'string' && got.text.startsWith(RESOLVED_PREFIX))
    return got.text.slice(RESOLVED_PREFIX.length)
  if (typeof got.error === 'string' && got.error.includes('no command named')) return undefined
  throw new Error(`/${name} was not caught: ${JSON.stringify(got)}`)
}

/**
 * Checks the protocol's lists of slash commands (rule 9) through Claude Code's own resolution (spec §7.5): each name of
 * them resolves as the bridge takes it, and no guessed name resolves to /resume, /clear or /branch off the lists.
 * The catcher answers every command while its marker is there, so none of them runs; a first name whose running
 * would be harmless (`reset`, which would clear the conversation) shows the marker works before any other is tried.
 */
async function checkLists(exchange: string): Promise<string> {
  const marker = join(exchange, CATCH_MARKER)
  writeFileSync(marker, '')
  try {
    assert.equal(await resolved(exchange, 'reset'), 'clear', 'the catcher caught /reset')
    for (const name of ['resume', ...RESUME_ALIASES])
      assert.equal(await resolved(exchange, name), 'resume', `/${name} resolves to resume`)
    for (const name of SESSION_MOVING)
      assert.ok(['clear', 'branch'].includes(String(await resolved(exchange, name))), `/${name} moves the session`)
    for (const name of DIALOG_WITHOUT_ARGUMENTS)
      assert.equal(await resolved(exchange, name), name, `/${name} is itself`)
    const listed = new Set(['resume', ...RESUME_ALIASES, ...SESSION_MOVING])
    const found: string[] = []
    for (const name of GUESSES) {
      const to = await resolved(exchange, name)
      found.push(`${name}→${to ?? '(none)'}`)
      if (to !== undefined && ['resume', 'clear', 'branch'].includes(to))
        assert.ok(listed.has(name), `/${name} resolves to ${to} but is on no list of the protocol`)
    }
    return found.join(' ')
  } finally {
    rmSync(marker, { force: true })
  }
}

async function scenario(bridge: ReferenceBridge, job: string, work: string): Promise<void> {
  const exchange = join(work, 'exchange')
  let first: Registration | undefined
  await step('registers as a background session', async () => {
    first = await until('a registration', () => bridge.registrations[0])
    assert.deepEqual(first.launch, { kind: 'background', jobId: job })
    assert.equal(first.configDir, configDir)
    assert.ok(first.transcriptPath.startsWith(`${configDir}/projects/`))
    assert.ok(first.pid > 1)
    assert.equal(first.cwd, trusted)
    return `session ${first.sessionId}, pid ${String(first.pid)}, CLAUDE_CONFIG_DIR ${String(first.configDirEnv)}`
  })
  if (first === undefined) return
  // The mod takes a load for the process entering its session when its first hook finds no prompt id (src/uses.ts):
  // with nothing kept yet, that alone makes the first registration a use. Should Claude Code give a prompt id there
  // one day, this fails.
  const opening = first
  await step('the background session’s first hook finds no prompt id: its first registration is a use', () => {
    assert.deepEqual([opening.fresh, opening.useSeq], [true, 1])
    assert.equal(opening.usedAt, opening.observedAt, 'used as it entered the session')
    return Promise.resolve(undefined)
  })
  // The bridge takes a record of Claude Code's whose `procStart` is not the start it reads for the pid for one left by
  // a process that is gone (bridge.ts recordedOn, macOS only): a terminal it judges absent may see its conversation
  // resumed in the background. The format is Claude Code's and undocumented: should it drift, this fails.
  await step('Claude Code’s record of the background process carries the start the bridge reads for its pid', () => {
    if (process.platform !== 'darwin')
      return Promise.resolve(`not compared on ${process.platform}: the bridge compares starts only on macOS`)
    const record = JSON.parse(readFileSync(join(configDir, 'sessions', `${String(opening.pid)}.json`), 'utf8')) as {
      readonly sessionId?: unknown
      readonly procStart?: unknown
    }
    const start = processStart(opening.pid)
    assert.equal(typeof start, 'string', 'ps read the start of the background process')
    assert.equal(record.sessionId, opening.sessionId)
    assert.equal(record.procStart, start)
    assert.ok(recordedOn([configDir], opening.sessionId, processStart), 'the record shows the process on its session')
    return Promise.resolve(String(start))
  })
  const registered = first
  const s1 = first.sessionId
  const instanceId = first.instanceId

  await step('/feishu reaches the bridge and prints its line', async () => {
    assert.deepEqual(await typed(exchange, 'feishu', 'ping'), { text: 'reference bridge: ping' })
    const seen = bridge.of('terminal-command').at(-1)?.body
    assert.deepEqual(seen, { sessionId: s1, instanceId, args: 'ping' })
    return undefined
  })

  // The bridge refuses /resume from Feishu by its aliases too, and takes the session-moving names as moves (rule 9).
  await step(
    'Claude Code resolves the names on the protocol’s lists as the bridge takes them, and no guess off them',
    () => checkLists(exchange),
  )
  await step('with the catcher’s marker gone, a slash command runs again', async () => {
    assert.deepEqual(await typed(exchange, 'feishu', 'again'), { text: 'reference bridge: again' })
    return undefined
  })

  await step('a submit runs as one turn, reported as it streams', async () => {
    const from = bridge.events.length
    const got = await result(bridge, s1, { kind: 'submit', id: 'c-hello', text: 'Reply with exactly the word: pong' })
    assert.deepEqual(got, { outcome: 'accepted' })
    await until('turn.complete', () => eventsOf(bridge, s1, from).find((event) => event.kind === 'turn.complete'))
    const events = eventsOf(bridge, s1, from)
    const start = events.find(isTurnStart)
    const text = events.flatMap((event) => (event.kind === 'text' ? [event.text] : [])).join('')
    assert.match(text, /pong/i)
    assert.ok(events.some((event) => event.kind === 'activity' && event.activity.status === 'busy'))
    const entry = submittedEntry(registered.transcriptPath, 'Reply with exactly the word: pong')
    assert.deepEqual(entry.origin, { kind: 'plugin', name: 'feishu-cc', asUser: true })
    assert.equal(start?.promptId, entry.promptId, "turn.start carries the prompt id of the turn's transcript entry")
    return `${String(events.filter((event) => event.kind === 'text').length)} text events: ${JSON.stringify(text)}`
  })

  await step(
    'a submit waits in Claude Code while an answer is written; aborts hit only the named turn; it enters then',
    async () => {
      const from = bridge.events.length
      const long = 'Count from 1 to 3000, one number per line, nothing else.'
      assert.deepEqual(await result(bridge, s1, { kind: 'submit', id: 'c-long', text: long }), { outcome: 'accepted' })
      const start = await until('the long turn', () => eventsOf(bridge, s1, from).find(isTurnStart))
      await until('text of the long turn', () => eventsOf(bridge, s1, from).find((event) => event.kind === 'text'))
      bridge.enqueue(s1, { kind: 'submit', id: 'c-queued', text: 'Reply with exactly the word: after' })
      await until('a poll running c-queued', () =>
        bridge.of('poll').find((entry) => (entry.body as { running: string[] }).running.includes('c-queued')),
      )
      assert.equal(bridge.results.get('c-queued'), undefined, 'not entered yet')
      const stale = await result(bridge, s1, { kind: 'abort', id: 'c-stale', turnId: 'not-this-turn' })
      assert.deepEqual(stale, { outcome: 'stale' })
      const aborted = await result(bridge, s1, { kind: 'abort', id: 'c-abort', turnId: start.turnId })
      assert.deepEqual(aborted, { outcome: 'aborted' })
      const complete = await until('the long turn ends', () =>
        eventsOf(bridge, s1, from).find((event) => event.kind === 'turn.complete' && event.turnId === start.turnId),
      )
      assert.deepEqual(await until('c-queued runs', () => bridge.results.get('c-queued')), { outcome: 'accepted' })
      return `long turn ended: ${JSON.stringify(complete)}`
    },
  )

  await step('an abort is not held up by a slow slash command, and polling goes on meanwhile', async () => {
    const file = join(work, 'slow-a')
    bridge.enqueue(s1, slow('c-slow', file, 15))
    await until('/e2e-slow starts', () => (runs(file) === 1 ? true : undefined))
    const polls = bridge.of('poll').length
    const stale = await result(bridge, s1, { kind: 'abort', id: 'c-abort-slow', turnId: 'not-this-turn' })
    assert.deepEqual(stale, { outcome: 'stale' })
    assert.equal(bridge.results.get('c-slow'), undefined, 'the abort was answered while /e2e-slow still ran')
    assert.ok(bridge.of('poll').length > polls, 'the mod polled while /e2e-slow ran')
    const ran = await until('/e2e-slow ends', () => bridge.results.get('c-slow'), 30_000)
    assert.deepEqual(ran, { outcome: 'ran', text: 'e2e-slow: 15 s' })
    assert.equal(runs(file), 1)
    return undefined
  })

  let s2: string | undefined
  await step('/clear in the terminal registers the new id from the same instance, and polls it at once', async () => {
    const registered = bridge.registrations.length
    await typed(exchange, 'clear', '')
    const moved = await until('a registration after /clear', () =>
      bridge.registrations.slice(registered).find((r) => r.sessionId !== s1),
    )
    s2 = moved.sessionId
    assert.equal(moved.instanceId, instanceId, 'a /clear keeps the instance')
    assert.ok(moved.transcriptPath.endsWith(`/${moved.sessionId}.jsonl`), 'with the transcript of the new session')
    const at = bridge.of('register').find((entry) => entry.sessionId === s2)?.at ?? 0
    const poll = await until('a poll of the new id', () => bridge.of('poll').find((entry) => entry.sessionId === s2))
    assert.ok(poll.at - at < 3000, `polled ${String(poll.at - at)} ms after registering, not after the old poll's hold`)
    await until('session.end of the old id', () =>
      eventsOf(bridge, s1).find((event) => event.kind === 'session.end' && event.reason === 'clear'),
    )
    return `${s1} → ${s2}`
  })

  if (s2 !== undefined) {
    const from2 = s2
    await step('/resume to another conversation in the terminal registers it like any move', async () => {
      const registered = bridge.registrations.length
      await typed(exchange, 'resume', s1)
      const resumed = await until(
        'a registration after /resume',
        () => bridge.registrations.slice(registered).find((r) => r.sessionId === s1),
        30_000,
      )
      assert.equal(resumed.instanceId, instanceId)
      await until('session.end of the left id', () =>
        eventsOf(bridge, from2).find((event) => event.kind === 'session.end' && event.reason === 'resume'),
      )
      return `${from2} → ${s1}`
    })
  }

  // The bridge sends /branch and /clear from Feishu (protocol rule 9): the mod reports `ran`, and the same process
  // registers a new session; the bridge moves the topic on that alone. /branch goes first, on a conversation with turns
  // (measured that way, probe5).
  for (const name of ['branch', 'clear']) {
    await step(`/${name} sent by the bridge reports ran, and the same process registers a new session`, async () => {
      const now = bridge.registrations.at(-1)
      if (now === undefined) throw new Error('no registration')
      const registered = bridge.registrations.length
      const got = (await result(bridge, now.sessionId, { kind: 'slash', id: `c-${name}`, name, args: '' })) as {
        outcome?: unknown
      }
      assert.equal(got.outcome, 'ran')
      const moved = await until(`a registration after /${name}`, () =>
        bridge.registrations.slice(registered).find((r) => r.sessionId !== now.sessionId),
      )
      assert.equal(moved.pid, now.pid, 'the same process')
      assert.equal(moved.instanceId, now.instanceId, 'the same load')
      assert.ok(moved.transcriptPath.endsWith(`/${moved.sessionId}.jsonl`), 'with the transcript of the new session')
      return `${now.sessionId} → ${moved.sessionId}, ${JSON.stringify(got)}`
    })
  }

  await step('the status line shows the takeover state', async () => {
    const screen = await until('the status line', () => {
      const logs = claude(['logs', job])
      return logs.includes('飞书已接管') ? logs : undefined
    })
    return `found in claude logs (${String(screen.length)} characters)`
  })

  await step('a bridge restart is followed by a new registration of the same instance', async () => {
    const registered = bridge.registrations.length
    await bridge.close()
    await sleep(3000)
    await bridge.listen()
    const startedAt = Date.now()
    const again = await until('a registration after the restart', () => bridge.registrations[registered], 20_000)
    assert.equal(again.instanceId, instanceId)
    return `registered again ${String(Date.now() - startedAt)} ms after the bridge came back`
  })

  await step(
    'a bridge that keeps refusing polls shows on the status line, and it polls again once it stops',
    async () => {
      bridge.faults.refusePolls = true
      try {
        await bridge.close()
        await bridge.listen()
        // The terminal redraws only the cells that changed, so the line is not one run of text in the log; its new
        // end is ("…已接管" becomes "…桥接程序异常" with 接 left standing).
        await until(
          'the status line saying the bridge is at fault',
          () => (claude(['logs', job]).includes('异常') ? true : undefined),
          30_000,
        )
      } finally {
        bridge.faults.refusePolls = false
      }
      const answered = bridge.of('poll').length
      await until('a poll after the bridge recovered', () => bridge.of('poll')[answered], 20_000)
      return undefined
    },
  )

  await step('a reload while a command runs: it runs once, and what was held runs once', async () => {
    const now = bridge.registrations.at(-1)
    if (now === undefined) throw new Error('no registration')
    const file = join(work, 'slow-r')
    const held = 'Reply with exactly the word: reloaded'
    // The old instance cannot report the slow command: the bridge holds its done, as one that went away would.
    bridge.faults.stallDone.add('c-slow-r')
    bridge.enqueue(now.sessionId, slow('c-slow-r', file, 20))
    await until('/e2e-slow starts', () => (runs(file) === 1 ? true : undefined))
    bridge.enqueue(now.sessionId, { kind: 'submit', id: 'c-held-r', text: held })
    await until('a poll holding c-held-r', () =>
      bridge.of('poll').find((entry) => (entry.body as { held: string[] }).held.includes('c-held-r')),
    )
    const registered = bridge.registrations.length
    appendFileSync(
      join(work, 'feishu-cc', 'hooks', 'register.ts'),
      `\n// reloaded by the e2e run at ${String(Date.now())}\n`,
    )
    const fresh = await until('a registration of a new instance', () =>
      bridge.registrations.slice(registered).find((r) => r.instanceId !== now.instanceId),
    )
    assert.equal(fresh.sessionId, now.sessionId)
    assert.equal(fresh.fresh, false, 'a reload is no use')
    assert.ok(fresh.loadSeq > now.loadSeq, 'the new load comes after the old one')
    assert.ok(fresh.usedAt >= now.usedAt, 'it goes on with the use kept')
    assert.deepEqual(fresh.unfinished, [], 'the new instance knows nothing of what the old one ran')
    assert.equal(bridge.stateOf('c-slow-r'), 'unknown')
    // Listed to the new instance as a bridge that slipped would list it: the mod asks, is voided, and does not run it.
    bridge.faults.listUnknown.add('c-slow-r')
    bridge.enqueue(now.sessionId, { kind: 'abort', id: 'c-wake-r', turnId: 'none' })
    assert.deepEqual(await until('c-held-r runs', () => bridge.results.get('c-held-r'), 60_000), {
      outcome: 'accepted',
    })
    await sleep(25_000) // past the slow command's end, and some polls of the new instance
    assert.equal(runs(file), 1, '/e2e-slow ran once')
    const starts = bridge
      .of('start')
      .map((entry) => entry.body as { commandId: string; instanceId: string; decision: string })
    // Which load runs the held submit depends on when Claude Code loads the new module, which it sometimes defers
    // until the running command ends (measured: most runs load it within a second of the file change, some 17 to 24 s
    // later, in earlier code too); the new load registers within 55 ms of loading. Loaded before /e2e-slow ended, the
    // new load holds the session by the time the session lane is free, and runs it; loaded after, the old load, still
    // the holder, ran it as soon as the session was idle. `usedAt` is when the new load was loaded. /e2e-slow writes
    // when it ended itself: the old load's done may never come (Claude Code unloads it). `loadSeq` is when the new load
    // was loaded (the wall clock, which is above the old load's).
    const slowEnded = Number(readFileSync(`${file}.end`, 'utf8').trim())
    const runner = fresh.loadSeq < slowEnded ? fresh.instanceId : now.instanceId
    const heldBy = starts
      .filter((start) => start.commandId === 'c-held-r' && start.decision === 'execute')
      .map((start) => start.instanceId)
    assert.deepEqual(heldBy, [runner], 'c-held-r was confirmed once, by the load holding the session when it was free')
    assert.deepEqual(
      starts.filter((start) => start.commandId === 'c-slow-r').map((start) => [start.instanceId, start.decision]),
      [
        [now.instanceId, 'execute'],
        [fresh.instanceId, 'void'],
      ],
    )
    assert.equal(submittedEntries(now.transcriptPath, held).length, 1, 'the held submit entered once')
    const logs = claude(['logs', job])
    assert.ok(!/另一个|进程连接/.test(logs), 'the old load did not draw the standby line over the new one')
    const unloads = bridge.events.filter((item) => item.event.kind === 'session.end' && item.event.reason === 'unload')
    assert.deepEqual(unloads, [], 'a reload sends no session.end unload (measured, F17)')
    assert.deepEqual(bridge.of('leave'), [], 'nor a leave')
    assert.equal(bridge.instanceOf(now.sessionId), fresh.instanceId, 'the process holds the session as before')
    const ranIn = runner === fresh.instanceId ? 'the new' : 'the old'
    const loaded = `${String(fresh.loadSeq - slowEnded)} ms after /e2e-slow ended`
    return `instance ${now.instanceId} → ${fresh.instanceId}, loaded ${loaded}; c-held-r ran in ${ranIn} load`
  })

  await step('every event reached the bridge once, in order, none missing', () => {
    assert.deepEqual([...bridge.gaps], [])
    return Promise.resolve(`${String(bridge.events.length)} events`)
  })

  // Last: the dialog stays open, as only a person at the terminal can close it; stopping the session ends it. A bridge
  // refuses a bare /resume before it reaches the mod (protocol rule 9); sent here anyway, it is the one command measured
  // to open a dialog, which is what the mod must report for any that is not on the bridge's list.
  // A submit listed with it waits behind the dialog in the mod; one sent once the dialog is open is not sent (rule 6).
  await step(
    'a slash command that opens a dialog is reported at once; a submit listed with it waits behind it',
    async () => {
      const now = bridge.registrations.at(-1)
      if (now === undefined) throw new Error('no registration')
      assert.equal(bridge.enqueue(now.sessionId, { kind: 'slash', id: 'c-refused', name: 'resume', args: '' }), false)
      bridge.faults.sendRefused = true
      const from = bridge.events.length
      bridge.enqueue(now.sessionId, { kind: 'slash', id: 'c-dialog', name: 'resume', args: '' })
      bridge.enqueue(now.sessionId, { kind: 'submit', id: 'c-after-dialog', text: 'Reply with exactly the word: late' })
      assert.deepEqual(await until('the result of c-dialog', () => bridge.results.get('c-dialog')), {
        outcome: 'dialog',
      })
      // The bridge knows the session waits on the person from the activity events alone (rule 6): the dialog is said
      // as `waiting` before the mod can report `dialog`.
      await until('the activity event of the open dialog', () =>
        eventsOf(bridge, now.sessionId, from).find(
          (event) =>
            event.kind === 'activity' &&
            event.activity.status === 'waiting' &&
            event.activity.waitingFor === 'dialog open',
        ),
      )
      await until('a poll holding c-after-dialog', () =>
        bridge.of('poll').find((entry) => (entry.body as { held: string[] }).held.includes('c-after-dialog')),
      )
      await sleep(5000)
      assert.equal(bridge.results.get('c-after-dialog'), undefined, 'not run while the dialog is open')
      const during = { kind: 'submit', id: 'c-during-dialog', text: 'Reply with exactly the word: never' } as const
      assert.equal(bridge.enqueue(now.sessionId, during), false, 'not sent while the dialog is open')
      assert.equal(bridge.stateOf('c-during-dialog'), 'rejected')
      return undefined
    },
  )
}

async function stopAndRemove(bridge: ReferenceBridge, job: string): Promise<void> {
  const stopped = bridge.events.length
  await step('the session stops, and reports its end', async () => {
    claude(['stop', job])
    const end = await until(
      'session.end',
      () => bridge.events.slice(stopped).find((item) => item.event.kind === 'session.end'),
      10_000,
    )
    const after = bridge.resultOf('c-after-dialog')
    assert.notEqual(after?.outcome, 'failed', 'a command caught by the exit is left for a later holder, not failed')
    return `${JSON.stringify(end)}; c-after-dialog ${after === undefined ? String(bridge.stateOf('c-after-dialog')) : JSON.stringify(after)}`
  })
  await step('the session is removed', () => {
    claude(['rm', job])
    return Promise.resolve(undefined)
  })
}

async function main(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'fcc-e2e-'))
  const socketPath = join(work, 'b.sock')
  const token = crypto.randomUUID()
  const bridge = new ReferenceBridge(socketPath, token, { takeover: true, installedIn: [configDir] })
  let job: string | undefined
  try {
    install(join(work, 'feishu-cc'), { socketPath, token, configDir })
    const exchange = join(work, 'exchange')
    mkdirSync(exchange)
    installDriver(join(work, 'driver'), exchange)
    installCatcher(join(work, 'catcher'), exchange)
    await step('claude plugin validate passes on the installed copy', () => {
      claude(['plugin', 'validate', join(work, 'feishu-cc')])
      return Promise.resolve(undefined)
    })
    // The mod tells "this process takes no commands" by the words of Claude Code's error (Commands.execute). It only
    // shows as a process exits, which this run cannot time; the words are looked for in the Claude Code it runs.
    await step('the Claude Code run here still words a call with no session bound as the mod expects', () => {
      const binary = realpathSync(execFileSync('which', ['claude'], { encoding: 'utf8' }).trim())
      assert.ok(readFileSync(binary).includes(NOT_AVAILABLE), `"${NOT_AVAILABLE}" is not in ${binary}`)
      return Promise.resolve(binary)
    })
    await bridge.listen()
    const plugins = ['feishu-cc', 'driver', 'catcher'].flatMap((name) => ['--plugin-dir', join(work, name)])
    const output = claude(['--bg', '--model', 'haiku', ...plugins])
    job = /backgrounded · (\w+)/.exec(output)?.[1]
    if (job === undefined) throw new Error(`claude --bg printed no session id:\n${output}`)
    process.stdout.write(`background session ${job}, socket ${socketPath}\n`)
    await scenario(bridge, job, work)
  } finally {
    // Each clean-up step runs whatever the one before it came to: a failed stop still removes the session.
    if (job !== undefined) await stopAndRemove(bridge, job)
    await step('the mod sent nothing the protocol says it never sends, to the end', () => {
      assert.deepEqual(bridge.violations, [])
      return Promise.resolve(`${String(bridge.log.length)} requests and answers judged`)
    })
    await step('the reference bridge closes', async () => {
      await bridge.close()
      return undefined
    })
    mkdirSync(evidence, { recursive: true })
    writeFileSync(join(evidence, 'steps.json'), JSON.stringify(steps, undefined, 2))
    writeFileSync(join(evidence, 'bridge-log.json'), JSON.stringify(bridge.log, undefined, 2))
    rmSync(work, { recursive: true, force: true })
  }
  const failed = steps.filter((item) => !item.ok)
  process.stdout.write(`${String(steps.length - failed.length)}/${String(steps.length)} steps passed\n`)
  process.exitCode = failed.length === 0 ? 0 : 1
}

await main()
