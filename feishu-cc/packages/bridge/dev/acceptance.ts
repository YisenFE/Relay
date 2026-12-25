#!/usr/bin/env -S node --conditions=dreamux-source
// The acceptance runner of M5 (ticket 33; spec §19 "M5 的验收运行器") and M6 (ticket 42; spec §19 "M6 的验收运行器"):
// a dev script, run by hand, outside the gate (quality/gate.json, `outside`). It starts the bridge in its own process
// through "start the bridge" (src/host/bridge.ts), on the system clock and with `process` for its signals and faults, as
// `feishu-cc run` does, but with the plugin roots of the run. Its directories are those of spec §3.3 under the home
// directory it is given, never the user's own, at most 64 bytes long so that the socket under it fits.
//
// M5's two runs (`self-test`, `app`) have the plugin roots src/plugins/ and the root of the M5 acceptance fixture, a
// fake agent adapter that, once someone has paired, registers a session taken over, makes its topic and answers in it
// (test/fixtures/acceptance-plugins/acceptance/index.ts), so that `feishu-cc pair`, `status` and `logs`, run with HOME
// set to that directory, reach the bridge it started. At each start it writes config.yaml there: the App ID and an
// empty allowlist, which pairing fills.
//
// Run it from packages/bridge; `node --conditions=dreamux-source dev/acceptance.ts …` does the same.
//
//   dev/acceptance.ts self-test <home>
//     The self-test (spec §19 "运行器的自测"), on the local fake Feishu of the tests (test/fake-feishu-ws.ts), which it
//     starts in this process: nothing real is reached, and there is nothing to prepare. <home> must be new or empty,
//     and at most 64 bytes long, so that the socket under it fits. The plugin roots start with
//     test/fixtures/feishu-real-plugins/, whose `feishu` is the real plugin's constructor on its real shells: so
//     src/plugins/feishu is not installed, and the host says so in a notice. The fake's address goes to that plugin
//     through test/fixtures/real-feishu.ts, a module this process shares with the plugins (the loader imports them
//     into the process that runs it), set before the bridge starts; the App Secret, through the fake keychain of
//     test/fixtures/keychain.ts, which holds one for the fake App ID it configures. The runner then plays Feishu's
//     side and the person on it (test/acceptance-run.ts, selfTest): it runs `feishu-cc pair` as a process of its own
//     with HOME=<home>, sends the code, and so on through M5's exit, printing each step 通过 or 没通过; the first that
//     fails ends the steps. Last it stops the bridge and the fake, checks that nothing is left running and that the
//     user's own directories of spec §3.3 were neither made nor changed, and exits 0 when all of it passed, else 1.
//     <home> stays as the run left it, its log and state store there to read.
//
//   dev/acceptance.ts app <home> <App ID>
//     Against the test app (ticket 34), with src/plugins/feishu itself, which reads the App Secret from the login
//     keychain (item feishu-cc, account <App ID>; spec §16.3 "读法") and reaches Feishu. To prepare: that keychain
//     item, and the test app set up as spec §8.0 says. It prints where its files are and what to do (pair with
//     HOME=<home> src/cli/feishu-cc.ts pair from another terminal, then the topic, the commands, the allowlist), and
//     runs until Ctrl-C. <home> may be one a run used before: the fixture's session keeps its topic. Each call of the
//     open API (Node's fetch, which the plugin's open API shell uses, in this process) is traced to
//     <home>/feishu-calls.jsonl: its method, its path without query, the HTTP status, Feishu's code and msg, how long
//     it took, and the streaming mode a CardKit settings call sets; never a header or any other body, so no token or
//     secret (ticket 34: what Feishu answered the stream's writes is in no log of the bridge).
//
//   dev/acceptance.ts claude <home> <directory A> <directory B> <evidence directory>
//     M6's run (test/acceptance-claude.ts, claudeRun): the real bridge, the local fake Feishu of the self-test (its
//     `feishu` first among the plugin roots, as above), src/plugins/ (the real `claude-code` adapter) and the M6 fixture
//     (test/fixtures/acceptance-m6-plugins/), against the Claude Code on this machine, run as `claude` from PATH, its
//     default instance ~/.claude. Run it as `nice -n 15 dev/acceptance.ts claude …`; it takes about ten minutes and
//     sends a few short prompts to haiku. config.yaml presets the allowlist (a fake open_id, nothing paired) and
//     claude.config_dirs; install.json holds the mod's token and configDirs; the mod's install config names the man in
//     the middle (test/acceptance-mitm.ts) in front of the bridge's socket. To prepare: nothing but the arguments.
//     <home>: a new or empty directory in the session's scratch directory, at most 64 bytes. <directory A> and
//     <directory B>: two directories that are not there yet, under a directory this instance of Claude Code already
//     trusts (trust is inherited from a parent), outside the repository; the run makes them and deletes them.
//     <evidence directory>: where steps.json, the man in the middle's records (mitm.jsonl), copies of events.jsonl, the
//     bridge's log, the state store and the transcripts go. Directory A holds only the throwaway session started with
//     `claude --bg --plugin-dir` (the mod and the driver plugin, from <home>/plugins/); directory B holds the mod in its
//     project skills (.claude/skills/feishu-cc/) and `"model": "haiku"` in .claude/settings.json, for the session the
//     bridge starts and resumes. Never run it from inside directory A or B.
//     It prints each step 通过 or 没通过, going on after one that did not pass; the clean-up runs whatever they came to,
//     and Ctrl-C skips the steps not yet begun and goes to it (a second Ctrl-C exits at once, leaving the clean-up to
//     do by hand: claude stop and claude rm the short ids printed, delete the directories). It exits 0 when every step
//     and the clean-up passed, 1 otherwise, 2 when it refused to start. What it never does: install anything into
//     ~/.claude or ~/.claude-ng2, write settings.json or ~/.claude.json (read only, for the trust entries of its
//     directories), trust a directory, log in; a trust prompt or an expired login stops that step, left to the person.

import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, writeFileSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { inspect } from 'node:util'
import { type Bridge, startBridge } from '../src/host/bridge.ts'
import { systemClock } from '../src/host/clock.ts'
import { LOG_FILE } from '../src/host/log.ts'
import { install, installDriver, typed } from '@feishu-cc/mod/e2e-launch'
import { type BridgeDirs, CONFIG_FILE, homeDirs, storeFile } from '../src/host/paths.ts'
import { type ClaudeCheck, type ClaudePlace, type ClaudeSide, claudeRun } from '../test/acceptance-claude.ts'
import {
  acceptanceConfig,
  acceptanceOptions,
  type Against,
  type Check,
  type PairRun,
  PLACEHOLDER,
  selfTest,
  selfTestFeishu,
  type SelfTestRun,
  snapshot,
  unfitHome,
  userDirs,
  waitFor,
} from '../test/acceptance-run.ts'
import { ENTRY, start } from '../test/entry.ts'
import type { FakeFeishu } from '../test/fake-feishu-ws.ts'
import { COMMANDS, HEADER_TITLE, LONG } from '../test/fixtures/acceptance.ts'
import { APP_ID, type Hooks, logLines, sleep } from '../test/helpers.ts'

const USAGE = [
  '用法（在 packages/bridge 下）：',
  '  dev/acceptance.ts self-test <home>       在本机的假飞书上自测；<home> 是新的或空的目录',
  '  dev/acceptance.ts app <home> <App ID>    连测试应用跑，按 Ctrl-C 停下',
  '  nice -n 15 dev/acceptance.ts claude <home> <目录甲> <目录乙> <证据目录>',
  '                                           连本机的 Claude Code 跑 M6 的验收；目录甲、乙在已信任的目录下、还不存在',
]

/** The user's own directories of spec §3.3, which a run neither makes nor changes. */
const USER_DIRS = userDirs(homedir())

/** Writes `text` and a newline to stdout before it returns, so that exiting right after loses none of it. */
function line(text: string): void {
  writeSync(1, `${text}\n`)
}

/** Why the runner cannot run in `home`, or undefined when it can; the self-test (`fresh`) needs it new or empty. */
function unfit(home: string, fresh: boolean): string | undefined {
  return unfitHome(home, homedir(), fresh)
}

/** What the user's own directories hold now, against `before`: a line that says whether the run left them alone. */
function untouched(before: string): { readonly ok: boolean; readonly text: string } {
  const ok = snapshot(USER_DIRS) === before
  const which = USER_DIRS.join('、')
  return { ok, text: ok ? `你自己的 ${which} 没有被创建或改动` : `你自己的 ${which} 有被创建或改动的` }
}

/** config.yaml as the runner writes it at each start, in the configuration directory of `dirs`. */
function writeConfig(dirs: BridgeDirs, text: string): void {
  mkdirSync(dirs.config, { recursive: true, mode: 0o700 })
  writeFileSync(join(dirs.config, CONFIG_FILE), text, { mode: 0o600 })
}

/** The bridge's exit, which the runner waits for: the code, once the bridge called it, why written to stderr first. */
function bridgeExit(): { readonly code: Promise<number>; readonly exit: (code: number, why?: string) => void } {
  const { promise, resolve: ended } = Promise.withResolvers<number>()
  return {
    code: promise,
    exit: (code, why) => {
      if (why !== undefined) writeSync(2, `${why}\n`)
      ended(code)
    },
  }
}

/** The bridge on the directories under `home`, for `against`; undefined, said why, when another holds them. */
async function started(home: string, against: Against, exit: (code: number, why?: string) => void) {
  const ports = { clock: systemClock, events: process, exit }
  const bridge = await startBridge(acceptanceOptions(homeDirs(home), against, ports))
  if (bridge !== 'already-running') return bridge
  line(`已经有一个桥接程序在用 ${home} 下的目录：先停下它。`)
  return undefined
}

/** One line for each plugin: its state, and why when the kernel says. */
function pluginLines(bridge: Bridge): string[] {
  return bridge
    .status()
    .plugins.map((plugin) => `  ${plugin.name}：${plugin.state}${plugin.reason === null ? '' : `（${plugin.reason}）`}`)
}

/** What the self-test leaves to its end (test/helpers.ts, atEnd), run once the bridge has stopped. */
class Afterwards implements Hooks {
  private readonly ends: (() => unknown)[] = []

  after(fn: () => unknown): void {
    this.ends.push(fn)
  }

  async run(): Promise<void> {
    for (const end of this.ends) await end()
  }
}

/** Runs one step of the self-test, and prints whether it passed, and why not when it did not. */
const printed: Check = async (title, step) => {
  try {
    await step()
  } catch (error) {
    line(`没通过  ${title}`)
    line(inspect(error).replaceAll(/^/gm, '        '))
    throw error
  }
  line(`通过    ${title}`)
}

/** `feishu-cc pair` as a process of its own, with HOME=<home>: once it printed its code, the code, and how it ends. */
async function pairProcess(home: string, hooks: Hooks): Promise<PairRun> {
  const child = start(hooks, home, ENTRY, ['pair'])
  const exited = (): boolean => child.process.exitCode !== null || child.process.signalCode !== null
  const code = await waitFor('feishu-cc pair 给出配对码', () => {
    const found = /^配对码：([0-9]{6})$/m.exec(child.output())?.[1]
    if (found === undefined && exited()) throw new Error(`feishu-cc pair 没给码就结束了：\n${child.output()}`)
    return found
  })
  return {
    code,
    end: async () => {
      await waitFor('feishu-cc pair 结束', () => (exited() ? true : undefined))
      const { code: status } = await child.ended
      return { status, printed: child.output() }
    },
  }
}

/** The self-test's place on the system clock: time passes as it does, and config.yaml is read as the bridge reads it. */
function systemRun(bridge: Bridge, home: string, feishu: FakeFeishu, hooks: Hooks): SelfTestRun {
  const dirs = homeDirs(home)
  const loaded = (): number =>
    logLines(join(dirs.logs, LOG_FILE)).filter((logged) => logged['event'] === 'config.loaded').length
  return {
    bridge,
    dirs,
    feishu,
    now: () => Date.now(),
    pass: async (ms) => {
      await sleep(ms)
      await bridge.idle()
    },
    configure: async (text) => {
      const before = loaded()
      writeConfig(dirs, text)
      await waitFor('桥接程序读到改过的配置', () => (loaded() > before ? true : undefined))
      await bridge.idle()
    },
    pair: async () => pairProcess(home, hooks),
  }
}

/** The self-test's steps, each printed; whether all passed. */
async function steps(run: SelfTestRun): Promise<boolean> {
  try {
    await selfTest(run, printed)
    return true
  } catch {
    return false
  }
}

/** Ends the self-test: the bridge stopped, then the fake, and nothing left running. Whether all of that went well. */
async function ended(bridge: Bridge, exit: Promise<number>, afterwards: Afterwards): Promise<boolean> {
  await bridge.stop('SIGTERM')
  const code = await exit
  try {
    await afterwards.run()
  } catch (error) {
    line(`没通过  跑完之后桥接程序和本机的假飞书都停了，没有东西剩下在跑\n${inspect(error)}`)
    return false
  }
  line(`${code === 0 ? '通过  ' : '没通过'}  跑完之后桥接程序和本机的假飞书都停了，没有东西剩下在跑`)
  return code === 0
}

/** `self-test <home>`: the exit status. */
async function runSelfTest(home: string): Promise<number> {
  const why = unfit(home, true)
  if (why !== undefined) {
    line(why)
    return 2
  }
  const before = snapshot(USER_DIRS)
  const dirs = homeDirs(home)
  const began = Date.now()
  line(`自测：桥接程序连本机的假飞书，目录都在 ${home} 下。`)
  writeConfig(dirs, acceptanceConfig(APP_ID))
  const afterwards = new Afterwards()
  const feishu = await selfTestFeishu(afterwards)
  const { code, exit } = bridgeExit()
  const bridge = await started(home, 'self-test', exit)
  if (bridge === undefined) return 1
  const run = systemRun(bridge, home, feishu, afterwards)
  const outcome = await Promise.race([steps(run), code.then(() => 'stopped' as const)])
  if (outcome === 'stopped') line('没通过  桥接程序在自测跑完之前自己停了')
  const passed = outcome === true
  const clean = await ended(bridge, code, afterwards)
  const left = untouched(before)
  line(`${left.ok ? '通过  ' : '没通过'}  ${left.text}`)
  const ok = passed && clean && left.ok
  const seconds = ((Date.now() - began) / 1000).toFixed(1)
  line(
    `${ok ? '自测通过' : '自测没通过'}（${seconds} 秒）。日志 ${join(dirs.logs, LOG_FILE)}，状态库 ${storeFile(dirs.state)}`,
  )
  return ok ? 0 : 1
}

/** What the runner prints once the bridge for the test app is up: where its files are, and what to do. */
function appLines(home: string, appId: string, bridge: Bridge): string[] {
  const dirs = homeDirs(home)
  const command = (sub: string): string => `HOME=${home} ${ENTRY} ${sub}`
  const stalled = bridge.stalled
  return [
    `验收运行器起来了：连测试应用 ${appId}。按 Ctrl-C 停下。`,
    ...(stalled === null ? [] : [`桥接程序停工了：${stalled.message}`]),
    '插件：',
    ...pluginLines(bridge),
    `配置 ${join(dirs.config, CONFIG_FILE)}（白名单起初为空，配对后只有发码的人）`,
    `状态库 ${storeFile(dirs.state)}，日志 ${join(dirs.logs, LOG_FILE)}`,
    `1. 另开一个终端运行 ${command('pair')}，把它给的 6 位码发到飞书里和机器人的单聊。`,
    `2. 配对成功后，单聊里出现话题头卡片“${HEADER_TITLE}”，下面一句话开出话题。在话题里发一句话，回“收到：<原文>”；发“${COMMANDS.card}”“${COMMANDS.stream}”“${COMMANDS.history}”试三个命令，点“${COMMANDS.card}”那张卡片的按钮。`,
    `3. 试白名单外的点击：把配置里的 allowlist 改成 ["${PLACEHOLDER}"] 存盘，再点按钮，应提示“无权操作”；然后改回你的 open_id（配对成功时 pair 打印过它），不会另建话题。`,
    `4. 长流式（票 34）：发“${LONG.open}”开一张不关的流式卡片 #n，之后“${LONG.write}”“${LONG.whole}”“${LONG.burst}”“${LONG.close}”（可带编号 n）写它；开放接口每次调用的结果记在 ${join(home, CALLS_FILE)}。`,
    `看状态 ${command('status')}，看日志 ${command('logs')}`,
  ]
}

/** The file under the home directory of an `app` run that traces the open API's calls. */
const CALLS_FILE = 'feishu-calls.jsonl'

/**
 * From now on, Node's fetch in this process appends a line for each call to `file`: the method, the path without its
 * query, the HTTP status, Feishu's code and msg from a JSON answer, the milliseconds, and `streaming_mode` for a CardKit
 * settings call. Nothing else of a request or an answer: the token interface's answer holds the token.
 */
function traceCalls(file: string): void {
  const fetched = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const began = Date.now()
    const url = new URL(input instanceof Request ? input.url : String(input))
    const response = await fetched(input, init)
    const json = await answerOf(response.clone())
    const entry = {
      at: new Date(began).toISOString(),
      method: init?.method ?? 'GET',
      path: url.pathname,
      status: response.status,
      code: json?.['code'],
      msg: json?.['msg'],
      ms: Date.now() - began,
      ...(url.pathname.endsWith('/settings') ? { streaming: streamingOf(init?.body) } : {}),
    }
    appendFileSync(file, `${JSON.stringify(entry)}\n`)
    return response
  }
}

/** The JSON answer of `response`, or undefined for one that is not JSON (a file). */
async function answerOf(response: Response): Promise<Record<string, unknown> | undefined> {
  if (!(response.headers.get('content-type') ?? '').includes('json')) return undefined
  try {
    return (await response.json()) as Record<string, unknown>
  } catch {
    return undefined
  }
}

/** The streaming mode a CardKit settings call's body sets: `{ settings: '{"config":{"streaming_mode":…}}' }`. */
function streamingOf(body: unknown): unknown {
  try {
    const { settings } = JSON.parse(String(body)) as { settings: string }
    return (JSON.parse(settings) as { config?: { streaming_mode?: unknown } }).config?.streaming_mode
  } catch {
    return undefined
  }
}

/** `app <home> <App ID>`: runs until the bridge stops; its exit status. */
async function runApp(home: string, appId: string): Promise<number> {
  const why = unfit(home, false)
  if (why !== undefined) {
    line(why)
    return 2
  }
  const before = snapshot(USER_DIRS)
  writeConfig(homeDirs(home), acceptanceConfig(appId))
  traceCalls(join(home, CALLS_FILE))
  const { code, exit } = bridgeExit()
  const bridge = await started(home, 'app', exit)
  if (bridge === undefined) return 1
  for (const text of appLines(home, appId, bridge)) line(text)
  const status = await code
  line(untouched(before).text)
  return status
}

/**
 * Claude Code itself, as the `claude` run reaches it: the functions of @feishu-cc/mod/e2e-launch, a reload as a change
 * to the installed mod's hooks module (packages/mod/e2e/run.ts), and the login of an instance read with
 * `claude auth status`. The bridge runs `claude` with its default command, through the login shell.
 */
const REAL_CLAUDE: ClaudeSide = {
  install,
  installDriver,
  claude: claudeAsync,
  typed,
  reload: (target) => {
    appendFileSync(
      join(target, 'hooks', 'register.ts'),
      `\n// reloaded by the acceptance run at ${String(Date.now())}\n`,
    )
  },
  loggedIn,
  command: undefined,
}

/**
 * Runs `claude <args>` in `cwd` as e2e-launch's `claude` does (stdin closed), but as a child process the runner does not
 * wait on: the bridge and the man in the middle run in this process and go on answering the mod meanwhile (M6 ticket 37).
 * What it printed; rejects, with its stderr, when it exits other than 0.
 */
function claudeAsync(cwd: string, args: readonly string[]): Promise<string> {
  const child = spawn('claude', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
  })
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code === 0) resolve(stdout)
      else reject(new Error(`claude ${args.join(' ')} exited ${String(code ?? signal)}: ${stderr}`))
    })
  })
}

/**
 * Whether the instance of `configDir` is logged in, as `claude auth status` says it with CLAUDE_CONFIG_DIR set to it;
 * false for a config dir that is not there (nothing is run, so nothing is made there); undefined when it cannot tell.
 */
function loggedIn(configDir: string): boolean | undefined {
  if (!existsSync(configDir)) return false
  let printed: string
  try {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir }
    printed = execFileSync('claude', ['auth', 'status'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch {
    return false
  }
  try {
    const status = JSON.parse(printed) as { loggedIn?: unknown }
    return typeof status.loggedIn === 'boolean' ? status.loggedIn : undefined
  } catch {
    if (/not logged in/i.test(printed)) return false
    return /logged in/i.test(printed) ? true : undefined
  }
}

/** Runs one step of the `claude` run, and prints whether it passed, with its note, and why not; it goes on either way. */
const printedStep: ClaudeCheck = async (title, step) => {
  try {
    const note = await step()
    line(`通过    ${title}${note === undefined ? '' : `\n        ${note}`}`)
    return true
  } catch (error) {
    line(`没通过  ${title}`)
    line(inspect(error).replaceAll(/^/gm, '        '))
    return false
  }
}

/** `claude <home> <A> <B> <evidence>`: its exit status. */
async function runClaude(home: string, a: string, b: string, evidence: string): Promise<number> {
  const own = homedir()
  const aborting = new AbortController()
  process.on('SIGINT', () => {
    if (aborting.signal.aborted) process.exit(130)
    line('收到 Ctrl-C：这一步完了就收尾，后面的步骤不跑（最多等约 2 分钟）；再按一次直接退出，收尾要自己做。')
    aborting.abort()
  })
  const afterwards = new Afterwards()
  const place: ClaudePlace = {
    home,
    a,
    b,
    evidence,
    ownHome: own,
    configDir: join(own, '.claude'),
    trustFile: join(own, '.claude.json'),
    other: join(own, '.claude-ng2'),
    ports: {
      clock: systemClock,
      events: process,
      exit: (code, why) => {
        if (why !== undefined) writeSync(2, `${why}\n`)
        if (code !== 0) line(`桥接程序以 ${String(code)} 退出`)
      },
    },
    hooks: afterwards,
    repoStatus: () => execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }),
    waitMs: 120_000,
    slowSeconds: 20,
    print: line,
    signal: aborting.signal,
  }
  const began = Date.now()
  line(`M6 的验收：桥接程序的目录在 ${home} 下，目录甲 ${a}，目录乙 ${b}，证据放在 ${evidence}。`)
  const outcome = await claudeRun(place, REAL_CLAUDE, printedStep)
  if (outcome.status === 2) return 2
  const stopped = await afterwards.run().then(
    () => true,
    (error: unknown) => {
      line(`没通过  本机的假飞书停下来，没有东西剩下在跑\n${inspect(error)}`)
      return false
    },
  )
  const ok = outcome.status === 0 && stopped
  const seconds = ((Date.now() - began) / 1000).toFixed(1)
  line(
    `${ok ? 'M6 的验收通过' : 'M6 的验收没通过'}（${seconds} 秒）。记下的短 ID：${outcome.shorts.join('、')}。证据在 ${evidence}。`,
  )
  return ok ? 0 : 1
}

/** Runs the command `args`; its exit status. */
async function main(args: readonly string[]): Promise<number> {
  const [mode = '', ...rest] = args
  const run = RUNS[mode]
  if (run !== undefined && rest.length === run.count) return run.run(rest)
  for (const text of USAGE) line(text)
  return 2
}

/** Each run by its name: how many arguments it takes after the name, and how it runs with them. */
const RUNS: Readonly<Record<string, { count: number; run: (rest: readonly string[]) => Promise<number> }>> = {
  'self-test': { count: 1, run: ([home = '']) => runSelfTest(resolve(home)) },
  app: { count: 2, run: ([home = '', appId = '']) => runApp(resolve(home), appId) },
  claude: {
    count: 4,
    run: ([home = '', a = '', b = '', evidence = '']) =>
      runClaude(resolve(home), resolve(a), resolve(b), resolve(evidence)),
  },
}

process.exit(await main(process.argv.slice(2)))
