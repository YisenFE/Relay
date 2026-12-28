// What the bridge's tests share: a scratch directory short enough for a socket path, a clock moved by hand, a fake
// source of process events and a fake exit, and a request over the socket.
//
// A scratch directory is made under the system's temporary directory, so that what a killed test leaves there goes with
// it: mutator's launcher gives mutator a TMPDIR of its own and deletes it (CONTRIBUTING, "Nothing left behind"). Where a
// socket path would not fit there, as `$HOME/.local/state/feishu-cc/run/bridge.sock` does not under that launcher's
// TMPDIR, it is made under /tmp instead, which only a test that ends deletes. The tests mutator runs make their
// sockets at `<dir>/s/run/bridge.sock`, short enough to stay under its TMPDIR.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { type Agent, request } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type Machine, realMachine } from '../src/cli/machine.ts'
import type { Clock } from '../src/host/clock.ts'
import { DEBOUNCE_MS, POLL_MS } from '../src/host/config-file.ts'
import { type Config, defaults } from '../src/host/config-schema.ts'
import { acquireLock, releaseLock } from '../src/host/lock.ts'

/** macOS keeps 104 bytes for a socket's path, its terminating NUL included. */
const SOCKET_PATH_MAX = 103

/**
 * Where what a test leaves running is ended: a node:test TestContext, or, outside the test runner (the acceptance
 * runner's self-test, dev/acceptance.ts), anything that runs the functions given to `after` once it is done.
 */
export interface Hooks {
  after(fn: () => unknown): void
}

const endings = new WeakMap<Hooks, (() => unknown)[]>()

/**
 * Runs `fn` when the test ends, passed or failed, after whatever was registered later: so a bridge a test started is
 * stopped before the directory it runs in is deleted. (node runs `t.after` hooks in the order they were registered.)
 * Every ending runs even when one before it fails; the first failure is thrown once they all ran.
 */
export function atEnd(t: Hooks, fn: () => unknown): void {
  const known = endings.get(t)
  if (known !== undefined) {
    known.push(fn)
    return
  }
  const list = [fn]
  endings.set(t, list)
  t.after(async () => {
    const failures: unknown[] = []
    for (const ending of list.reverse()) {
      try {
        await ending()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) throw failures[0]
  })
}

/** Whether no bridge holds the lock at `path` (none ever started there counts too). */
export function lockIsFree(path: string): boolean {
  if (!existsSync(path)) return true
  const lock = acquireLock(path)
  if (lock === undefined) return false
  releaseLock(lock)
  return true
}

/**
 * At the end of the test, however it ends, stops every bridge started in-process with `events` and the lock at `lock`:
 * SIGTERM to them all (one that stopped already ignores it), then wait until the lock is free, which a stop releases
 * last. Without this a failed assertion leaves a bridge serving its socket, and the test file never ends.
 */
export function stopAtEnd(t: Hooks, events: EventEmitter, lock: string): void {
  atEnd(t, async () => {
    events.emit('SIGTERM')
    await until(() => lockIsFree(lock), 15_000)
  })
}

/** Where the bridge's socket is under a home directory (spec §3.3): the longest socket path the tests make. */
const HOME_SOCKET = '/.local/state/feishu-cc/run/bridge.sock'

/** The base used when the system's temporary directory is too long for a socket path: short on macOS and Linux. */
const SHORT_BASE = '/tmp'

/** The prefix of a scratch directory under SHORT_BASE, which names what a killed test left there. */
const SHORT_PREFIX = 'feishu-cc-test-'

/**
 * A new directory, deleted when the test ends. The longest socket path the test makes under it is `suffix` ('' for a
 * test that makes none). It is under the system's temporary directory when that path fits the limit there, and under
 * /tmp (named SHORT_PREFIX…) when it does not; the check here fails only should even that be too long, rather than as a
 * confusing listen error.
 */
export function scratch(t: Hooks, suffix = HOME_SOCKET): string {
  const dir = mkdtempSync(scratchBase(suffix))
  atEnd(t, () => {
    rmSync(dir, { recursive: true, force: true })
  })
  assert.ok(`${dir}${suffix}`.length <= SOCKET_PATH_MAX, `the socket path under ${dir} would be too long`)
  return dir
}

/** The mkdtemp prefix for a scratch directory whose longest socket path is `suffix`. */
function scratchBase(suffix: string): string {
  const usual = join(tmpdir(), 'fcc-')
  // mkdtemp appends six characters.
  return `${usual}XXXXXX${suffix}`.length <= SOCKET_PATH_MAX ? usual : join(SHORT_BASE, SHORT_PREFIX)
}

/**
 * A fake App ID in the form feishu.app_id must have (spec §16.1): `cli_` and 16 hex digits. It is no app's, so nothing
 * real is ever reached with it.
 */
export const APP_ID = 'cli_0000000000000000'

/**
 * The `feishu` section with the fake App ID. feishu.app_id is required (spec §16.1), so every configuration a test writes
 * has it, the tests' own included; it goes last, so that the lines before it keep their numbers.
 */
export const FEISHU_SECTION = `feishu:\n  app_id: ${APP_ID}\n`

/**
 * A configuration that validates and turns no plugin off: for a bridge whose plugin roots are fixture directories, which
 * hold no `feishu` plugin, so that turning it off would only add a host notice (config.unknown-plugin).
 */
export const FIXTURE_CONFIG = `takeover:\n  default_new: false\n${FEISHU_SECTION}`

/**
 * A configuration that validates, the `feishu` plugin turned off (spec §8.9 "跑真入口的测试") and those that need it
 * with it: for `feishu-cc run`, whose plugin root src/plugins/ holds them, so that no test reads the keychain or
 * reaches Feishu; and `power`, so that none starts `caffeinate` or `pmset`. The bridge stalls without a configuration that validates (spec §16.1).
 */
export const VALID_CONFIG = `${FIXTURE_CONFIG}plugins:\n  feishu: false\n  takeover: false\n  inbound: false\n  main-chat: false\n  next-in-line: false\n  group: false\n  new-session: false\n  settings: false\n  render: false\n  questions: false\n  catchup: false\n  power: false\n`

/** The configuration that the `feishu` section alone parses to, the defaults filled in: for code given no file. */
export function defaultConfig(): Config {
  return { ...defaults(), feishu: { app_id: APP_ID } }
}

/** Writes `text` as config.yaml in the configuration directory `dir`, made when missing. */
export function writeConfig(dir: string, text = VALID_CONFIG): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.yaml'), text)
}

/** For the commands that reach nothing of the machine: one that runs no command. */
export const NO_MACHINE: Machine = { ...realMachine(), run: refuseToRun, attended: refuseToRun }

function refuseToRun(): never {
  throw new Error('this command runs no other')
}

/** How many timers in a row FakeClock fires at one instant before it takes them for one that sets itself again. */
const STILL_TIMERS = 10_000

/** A clock that moves only when told to; due timers fire, in order, inside advance(). */
export class FakeClock implements Clock {
  private time: number
  private timers: { at: number; ms: number; fn: () => void; cancelled: boolean }[] = []

  constructor(start = Date.UTC(2026, 11, 9, 8, 0, 0)) {
    this.time = start
  }

  now(): number {
    return this.time
  }

  setTimeout(fn: () => void, ms: number): () => void {
    const timer = { at: this.time + ms, ms, fn, cancelled: false }
    this.timers.push(timer)
    return () => {
      timer.cancelled = true
    }
  }

  /** How many timers are set (for `ms`, when given) and neither due yet nor cancelled. */
  pending(ms?: number): number {
    return this.timers.filter((t) => !t.cancelled && (ms === undefined || t.ms === ms)).length
  }

  advance(ms: number): void {
    const until = this.time + ms
    let still = 0
    for (;;) {
      const due = this.timers.filter((t) => !t.cancelled && t.at <= until).sort((a, b) => a.at - b.at)[0]
      if (due === undefined) break
      due.cancelled = true
      // Fired and cancelled timers are dropped, so that the list stays as short as the timers set: a timer that sets
      // itself again (ConfigFile's poll every POLL_MS) fires 43,200 times in a day, and a search over every timer ever
      // set made one advance of a day take 8 s.
      this.timers = this.timers.filter((t) => !t.cancelled)
      // A timer that sets itself again for 0 ms would fire here for good, the clock never moving, and its test would
      // hang with the event loop starved, its own timeout included (a mutant of the send queue's `pump` does so); it
      // fails instead.
      still = due.at === this.time ? still + 1 : 0
      assert.ok(
        still < STILL_TIMERS,
        `${String(STILL_TIMERS)} timers fired at one instant: a timer that sets itself again`,
      )
      this.time = due.at
      due.fn()
    }
    this.time = until
  }

  /** The clock jumps `ms` on, as over a sleep: the timers wait as long as they still had to, and none fires. */
  jump(ms: number): void {
    this.time += ms
    for (const timer of this.timers) timer.at += ms
  }

  /**
   * Runs now, without moving the clock, every pending timer set for `ms`, as though each had come due this moment; a
   * timer one of them sets is left pending. A test brings forward a timer whose phase is not the point, such as
   * ConfigFile's poll (`polled`), and keeps every other timer where it was.
   */
  runNow(ms: number): void {
    for (const timer of this.timers) if (!timer.cancelled && timer.ms === ms) timer.at = this.time
    this.advance(0)
  }
}

/**
 * Has ConfigFile's poll (spec §16.1 "监听") run now on `clock`, as though the save the test just made had landed the
 * moment before the poll was due, and checks that it found the file changed: the read is then DEBOUNCE_MS away on the
 * clock, and so the test does not wait for the directory watch, whose events come late or not at all under load
 * (tickets 46, 50). The poll restarts the debounce, so a read that a late event of an earlier save made due cannot
 * read the file before it. `logFile` is the bridge's log. A save of the content last taken in fails here: the poll
 * finds nothing to read.
 */
export function polled(clock: FakeClock, logFile: string): void {
  const count = (): number => logLines(logFile).filter((line) => line['event'] === 'config.polled').length
  const before = count()
  assert.equal(clock.pending(POLL_MS), 1, "ConfigFile's poll, and no other timer of POLL_MS, is set")
  clock.runNow(POLL_MS)
  assert.equal(count(), before + 1, 'the poll found the file changed')
}

/**
 * Has the bridge read the configuration file `file` as it is now, as a late event of the watch for a save already
 * taken in would: other content for a moment makes the poll find a change (`polled`), and the file is back as it was
 * when it is read, DEBOUNCE_MS later on `clock`.
 */
export function reread(clock: FakeClock, file: string, logFile: string): void {
  const text = readFileSync(file)
  writeFileSync(file, '# other content for a moment\n')
  polled(clock, logFile)
  writeFileSync(file, text)
  clock.advance(DEBOUNCE_MS)
}

/** The fake exit: records each code and each line meant for stderr, and lets a test wait for the next one. */
export class Exits {
  readonly codes: number[] = []
  /** The lines the bridge wrote to stderr as it exited, in order. */
  readonly stderr: string[] = []
  private waiting: ((code: number) => void)[] = []
  /** Runs at the moment exit is called, before anything after it: what the process would see last. */
  onExit: (code: number) => void = () => undefined

  readonly exit = (code: number, line?: string): void => {
    this.codes.push(code)
    if (line !== undefined) this.stderr.push(line)
    this.onExit(code)
    for (const resolve of this.waiting.splice(0)) resolve(code)
  }

  next(): Promise<number> {
    return new Promise((resolve) => this.waiting.push(resolve))
  }
}

export function fakeEvents(): EventEmitter {
  return new EventEmitter()
}

export interface Reply {
  readonly status: number
  readonly body: string
  /** The `Connection` header the answer came with: `close` when the bridge closes the connection after it. */
  readonly connection: string | undefined
}

/**
 * How long `post` waits for a whole answer by default. A request nobody answers would otherwise hold its connection, and
 * with it the bridge it went to and the test file, for good: `--test-timeout` cancels the test but not the socket
 * (ticket 32 saw a file hang 246 s until killed by hand).
 */
export const ANSWER_LIMIT_MS = 15_000

/**
 * One request over the socket (a POST unless `method` says otherwise), with `token` as the bearer when given, `body`
 * as its body, on a connection of its own unless `agent` is given. With no whole answer within `limitMs` (a long poll
 * a test holds on purpose passes a longer one), the request is destroyed, closing its connection, and the promise
 * rejects with an assertion naming the request.
 */
export function post(
  socketPath: string,
  path: string,
  token?: string,
  method = 'POST',
  body = '{}',
  agent: Agent | false = false,
  limitMs = ANSWER_LIMIT_MS,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` }
    const sent = request({ socketPath, path, method, agent, headers }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => {
        body += chunk
      })
      response.on('end', () => {
        clearTimeout(limit)
        resolve({ status: response.statusCode ?? 0, body, connection: response.headers.connection })
      })
      response.on('error', fail)
    })
    const limit = setTimeout(() => {
      reject(
        new assert.AssertionError({ message: `${method} ${path} got no whole answer within ${String(limitMs)} ms` }),
      )
      sent.destroy()
    }, limitMs)
    function fail(error: Error): void {
      clearTimeout(limit)
      reject(error)
    }
    sent.on('error', fail)
    sent.end(body)
  })
}

/** The log's lines, parsed. */
export function logLines(file: string): Record<string, unknown>[] {
  return readFileSync(file, 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Waits until `check` holds, polling; fails after `ms`. */
export async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not reached')
    await sleep(5)
  }
}

/**
 * Puts a plugin directory under `root`, named as the plugin directory `dir`, that stands for it: its index.ts re-exports
 * `dir`'s index.ts by its absolute URL. A symbolic link would do the same in a plain run, but under `--preserve-symlinks`
 * (mutator's runs) the linked module's relative imports would resolve from the link's place, where nothing is, so the
 * loader could not load it there.
 */
export function standIn(root: string, dir: string): void {
  const made = join(root, basename(dir))
  mkdirSync(made)
  const target = pathToFileURL(join(dir, 'index.ts')).href
  writeFileSync(join(made, 'index.ts'), `export { plugin } from ${JSON.stringify(target)}\n`)
}
