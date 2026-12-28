// The acceptance run's `claude` run (M6 tickets 12 and 42; spec §19 "M6 的验收运行器"; plan M6 item 7): what the
// runner (dev/acceptance.ts, outside the gate) and its self-test in the gate (acceptance-claude.test.ts) share. The run
// starts the real bridge in its own process through "start the bridge" with the plugin roots of the self-test's
// `feishu` on the local fake Feishu, src/plugins/ (the real `claude-code` adapter) and the M6 fixture (ticket 36); puts
// the man in the middle (acceptance-mitm.ts) between the mod and the bridge's socket; installs the mod as feishu-cc
// install will, once beside the driver plugin for the throwaway session of directory A and once in directory B's
// project skills; and then takes each item of plan M6 item 7 as a step with its assertions, through Feishu's side (a
// message in a topic), the fixture's actions (delivery.cancel, inbound.claimSpawn, a fake session) and Claude Code's
// side (ClaudeSide). It judges each step on what the run sees: the state store, the bridge's log, the fixture's
// `<home>/events.jsonl`, the man in the middle's records and the transcripts.
//
// Claude Code's side is a parameter, so that the self-test puts a fake in its place (fake-claude.ts): the runner gives
// the real one, the functions of @feishu-cc/mod/e2e-launch (ticket 35) and the few it adds.
//
// Its clean-up runs whatever the steps came to (`claudeRun`'s finally; decision ticket 12 item 4): every short id the
// run started or had started is stopped and removed, and then not listed by `claude agents --json --all`; directories
// A and B (the mod with its token in B's skills among them), the untrusted directory and the plugin copies are
// deleted, and so are the folders under `<config dir>/projects/` computed from those three directories, and no other:
// never the one of their parent. The trust file is read, never written, before and after; the person's own
// directories of spec §3.3 and the repository's `git status` are compared before and after.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { InstallConfig } from '@feishu-cc/mod/install'
import { parse, registration, SESSIONS_PATH, sessionRoute } from '@feishu-cc/mod/protocol'
import { type Bridge, type BridgeOptions, newToken } from '../src/host/bridge.ts'
import type { Thread } from '../src/host/contract.ts'
import { FROM_INSTALL, INSTALL_FILE } from '../src/host/install-file.ts'
import { LOG_FILE } from '../src/host/log.ts'
import { type BridgeDirs, CONFIG_FILE, homeDirs, runFiles, storeFile } from '../src/host/paths.ts'
import { startBridge } from '../src/host/bridge.ts'
import { defaultCommand, loginShell } from '../src/plugins/claude-code/claude-run.ts'
import { processStart } from '../src/plugins/claude-code/process-start.ts'
import { SocketMitm } from './acceptance-mitm.ts'
import {
  ACCEPTANCE_M6_ROOT,
  type RunPorts,
  SELF_TEST_ROOT,
  selfTestFeishu,
  snapshot,
  SRC_PLUGINS,
  unfitHome,
  USER,
  userDirs,
} from './acceptance-run.ts'
import type { FakeFeishu } from './fake-feishu-ws.ts'
import { messageFrame } from './feishu-frames.ts'
import { acceptanceM6, EVENTS_FILE, type M6Actions } from './fixtures/acceptance-m6.ts'
import { APP_ID, type Hooks, logLines, sleep } from './helpers.ts'

/** Claude Code as the run reaches it: the real one in the runner, a fake in the self-test. */
export interface ClaudeSide {
  /** Installs the mod into `target` the way feishu-cc install will (e2e-launch `install`). */
  install(target: string, config: InstallConfig): void
  /** Installs the driver plugin, which types slash commands written to `exchange` (e2e-launch `installDriver`). */
  installDriver(target: string, exchange: string): void
  /**
   * Runs `claude <args>` in `cwd`; what it printed, or it rejects. Asynchronous, so that the bridge and the man in the
   * middle, in the same process, go on answering the mod while it runs (a synchronous run stalled them, and the gaps of
   * V23 measured across it would be the runner's, not the mod's).
   */
  claude(cwd: string, args: readonly string[]): Promise<string>
  /** Types `/command args` through the driver writing to `exchange`: `{ text }` or `{ error }` (e2e-launch `typed`). */
  typed(exchange: string, command: string, args: string): Promise<unknown>
  /** Makes Claude Code reload the mod installed at `target`: the real one changes its hooks module (run.ts). */
  reload(target: string): void
  /** Whether the instance of `configDir` is logged in, read only (`claude auth status`); undefined when it cannot tell. */
  loggedIn(configDir: string): boolean | undefined
  /** `claude.command` for the bridge; undefined for its default, through the login shell (spec §3.4). */
  readonly command: readonly string[] | undefined
}

/** Where and how the run runs, besides Claude Code's side. */
export interface ClaudePlace {
  /** The bridge's home: its directories of spec §3.3 under it, and the run's own files; new or empty, short. */
  readonly home: string
  /** Directory A, for the throwaway session: under a trusted directory, not there yet. */
  readonly a: string
  /** Directory B, whose project skills hold the mod, for the sessions the bridge starts and resumes. */
  readonly b: string
  /** Where the run leaves what it saw: steps.json, the man in the middle's records, copies of the rest. */
  readonly evidence: string
  /** The person's home, which `home` must not be, and whose directories of spec §3.3 are compared. */
  readonly ownHome: string
  /** The config dir of Claude Code's instance (`claude.config_dirs`, install.json's `configDirs`). */
  readonly configDir: string
  /** Claude Code's file of trusted directories (`~/.claude.json`), read only. */
  readonly trustFile: string
  /** The config dir of the other instance looked at, read only (`~/.claude-ng2`). */
  readonly other: string
  readonly ports: RunPorts
  /** What stops the local fake Feishu once the run is over. */
  readonly hooks: Hooks
  /** The repository's `git status --porcelain`, compared before and after. */
  repoStatus(): string
  /** How long a step waits for what it set going. */
  readonly waitMs: number
  /** How long `/e2e-slow` runs in the step that reloads the mod while it runs. */
  readonly slowSeconds: number
  /** Prints a line. */
  print(line: string): void
  /** Once aborted (Ctrl-C), the steps not yet begun are not run, and the clean-up runs. */
  readonly signal: AbortSignal
}

/** Runs one step by its title; resolves with whether it passed. A step's function may say something worth noting. */
export type ClaudeCheck = (title: string, step: () => Promise<string | undefined>) => Promise<boolean>

/** What a run came to: its exit status, and for the self-test what it started and deleted. */
export interface ClaudeOutcome {
  /** 0: every step and the clean-up passed; 1: some did not; 2: it refused to start. */
  readonly status: number
  /** Every short id of a job the run started or had started. */
  readonly shorts: readonly string[]
  /** The folders it deleted under `<config dir>/projects/`. */
  readonly projectFolders: readonly string[]
}

/** The plugin roots of the `claude` run, in order (spec §19 "M6 的验收运行器"): no M5 acceptance fixture. */
export function claudeRoots(): string[] {
  return [SELF_TEST_ROOT, SRC_PLUGINS, ACCEPTANCE_M6_ROOT]
}

/** config.yaml of the `claude` run: the allowlist preset to the fake person, the instance, and `claude.command`. */
export function claudeConfig(configDir: string, command: readonly string[] | undefined): string {
  return [
    '# Written by the acceptance runner (packages/bridge/dev/acceptance.ts claude): nothing is paired.',
    'security:',
    `  allowlist: ${JSON.stringify([USER])}`,
    '  dirs: [/]',
    'plugins:',
    '  takeover: false # the M6 fixture answers topic.create and takes sessions over itself',
    '  render: false # the run reads the updates themselves',
    '  questions: false # nothing is asked in the run',
    '  inbound: false # the run reads what becomes of a message from the core, and expects nothing in the topic',
    '  main-chat: false',
    '  next-in-line: false',
    '  group: false',
    '  new-session: false',
    '  settings: false',
    '  catchup: false',
    '  power: false # no run keeps the computer awake',
    'feishu:',
    `  app_id: ${APP_ID}`,
    'claude:',
    `  config_dirs: ${JSON.stringify([configDir])}`,
    ...(command === undefined ? [] : [`  command: ${JSON.stringify(command)}`]),
    '',
  ].join('\n')
}

/** The folder under a config dir's projects/ that holds the transcripts of the sessions run in `dir`. */
export function projectFolder(dir: string): string {
  return dir.replaceAll(/[^a-zA-Z0-9]/g, '-')
}

/** Why the run cannot run in `place`, or undefined when it can. */
export function unfitPlace(place: ClaudePlace): string | undefined {
  const home = unfitHome(place.home, place.ownHome, true)
  if (home !== undefined) return home
  for (const dir of [place.a, place.b]) {
    if (!isAbsolute(dir)) return `${dir} 要是绝对路径。`
    if (existsSync(dir)) return `${dir} 已经有了：运行器自己建目录甲、乙，跑完删掉，给不存在的目录。`
    if (!existsSync(dirname(dir))) return `${dirname(dir)} 不存在：目录甲、乙建在一个已信任的目录下。`
  }
  if (within(place.a, place.b) || within(place.b, place.a)) return '目录甲、乙要分开，谁也不在谁下面。'
  return undefined
}

/** Whether `path` is `dir` or under it, by path segments. */
function within(dir: string, path: string): boolean {
  const rest = relative(dir, path)
  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest))
}

/** Runs the `claude` run in `place` on `side`, each step through `check`; its clean-up runs whatever the steps did. */
export async function claudeRun(place: ClaudePlace, side: ClaudeSide, check: ClaudeCheck): Promise<ClaudeOutcome> {
  const why = unfitPlace(place)
  if (why !== undefined) {
    place.print(why)
    return { status: 2, shorts: [], projectFolders: [] }
  }
  const play = new ClaudePlay(place, side, check)
  let passed = false
  try {
    passed = await play.steps()
  } finally {
    const clean = await play.cleanUp()
    passed &&= clean
  }
  return { status: passed ? 0 : 1, shorts: [...play.shorts], projectFolders: play.deleted }
}

/** What a step waits for before the first message: one within 2 s of the connection is offline (spec §4.4 第 3 步). */
const LIVE_AFTER_MS = 2500

/** How long the bridge may take to have a member register again after it restarted (plan M6 item 7). */
const REREGISTER_MS = 6000

/** The longest gap after which "终端没有响应"'s 10 s would be reopened (decision ticket 08; spec §21 V23). */
const GAP_LIMIT_MS = 5000

/** What `/feishu` with a subcommand answers while the bridge has none (spec §7.5, M6 ticket 11). */
const NO_SUBCOMMANDS = '飞书：接管功能没有在运行，/feishu 现在用不了；运行 feishu-cc doctor 看原因'

/** How a backgrounded session's first line names its short id (spec §7.8). */
const BACKGROUNDED = /backgrounded · ([0-9a-f]{8})/

/** A registration as the man in the middle saw it, read by the protocol's reader, and when. */
interface Seen {
  readonly at: number
  readonly sessionId: string
  readonly instanceId: string
  readonly pid: number
  readonly cwd: string
  readonly launch: { readonly kind: string; readonly jobId?: string }
  readonly configDirEnv: string | null
  readonly transcriptPath: string
}

/** A session the run follows: as its latest registration said, and its topic. */
interface Tracked {
  readonly sessionId: string
  readonly instanceId: string
  readonly pid: number
  readonly short: string | undefined
  readonly configDirEnv: string | null
  readonly transcriptPath: string
  readonly topic: Thread
}

/** One line of a JSON-lines file, as a record. */
type Line = Record<string, unknown>

/** The run's steps, its clean-up, and what they share. */
class ClaudePlay {
  /** Every short id of a job the run started or had started: the clean-up stops and removes each. */
  readonly shorts: Set<string>
  /** The folders under `<config dir>/projects/` the clean-up deleted. */
  readonly deleted: string[]
  private readonly place: ClaudePlace
  private readonly side: ClaudeSide
  private readonly check: ClaudeCheck
  private readonly dirs: BridgeDirs
  private readonly token: string
  /** The processes the run's sessions run in: a registration of any other is not the run's. */
  private readonly pids: Set<number>
  /** What each step came to, for steps.json. */
  private readonly results: { step: string; ok: boolean; note?: string; ms: number }[]
  private readonly exits: number[]
  private readonly before: { user: string; repo: string }
  private bridge: Bridge | undefined
  private mitm: SocketMitm | undefined
  private feishu: FakeFeishu | undefined
  /** Directories A and B and the untrusted one, as the run made them (real paths). */
  private made: { a: string; b: string; untrusted: string } | undefined
  private sent: number
  private a: Tracked | undefined
  private spawned: Tracked | undefined

  constructor(place: ClaudePlace, side: ClaudeSide, check: ClaudeCheck) {
    this.place = place
    this.side = side
    this.check = check
    this.dirs = homeDirs(place.home)
    this.token = randomUUID()
    this.shorts = new Set()
    this.deleted = []
    this.pids = new Set()
    this.results = []
    this.exits = []
    this.before = { user: snapshot(userDirs(place.ownHome)), repo: place.repoStatus() }
    this.bridge = undefined
    this.mitm = undefined
    this.feishu = undefined
    this.made = undefined
    this.sent = 0
    this.a = undefined
    this.spawned = undefined
  }

  /** Every step, in order; whether all passed. A step that needs what an earlier one failed to make fails at once. */
  async steps(): Promise<boolean> {
    const steps: [string, () => Promise<string | undefined>][] = [
      [
        '准备：建目录甲、乙和没信任的目录，写配置和 install.json，起本机假飞书、桥接程序和中间人，装 mod',
        () => this.prepare(),
      ],
      [
        '目录甲的一次性会话注册上来：jobId 是 claude --bg 给的短 ID，进程号的记录对得上会话，记录里的 procStart 等于 sysctl 读出的，夹具接管、绑上话题',
        () => this.registers(),
      ],
      [
        '话题里一句话：delivered；中性更新有 source 是 feishu 的用户块、committed 为 false 的助手块和回合结束；转录里恰一条 mod 提交的条目',
        () => this.echo(),
      ],
      [
        '/feishu xyz 回“飞书：接管功能没有在运行，/feishu 现在用不了；运行 feishu-cc doctor 看原因”',
        () => this.feishuCommand(),
      ],
      ['斜杠命令归类：/resume、/Clear 都 rejected（agent-refused），转录里没有', () => this.refused()],
      [
        '中断：长回合里排着一句，夹具调 delivery.cancel 回 sent，排着的那句当场 rejected（interrupted），回合结束带 interrupted，那句不在转录里',
        () => this.interrupt(),
      ],
      [
        'mod 重载时没回报的那句：中间人扣下一条 submit 的 done，mod 重载，转录里有那句、仍是 unknown，放行 done 后 delivered',
        () => this.unknownUntilReported(),
      ],
      ['命令执行到一半时 mod 重载：/e2e-slow 只跑一次，扣着的那句转录里只一条', () => this.reloadMidCommand()],
      [
        '飞书发 /clear 之后的话进了新会话：那句在新会话的转录里、不在旧的，绑定换过去，有 session.moved',
        () => this.clearFollows(),
      ],
      ['桥接程序重启：同一实例 6 秒内重新注册，setup() 从存储报了 attached，之后照常送达', () => this.restart()],
      ['新开（目录乙）：读出短 ID，注册带 jobId，名字从 state.json 认出，第一句话进新会话的转录', () => this.spawn()],
      ['目录没被信任：回那句中文，信任文件里没有这个目录', () => this.untrusted()],
      [
        '续接被 claude stop 的会话：argv 只有 --bg --resume <完整 ID>，CLAUDE_CONFIG_DIR 照原值，那句进同一份转录',
        () => this.resumeStopped(),
      ],
      [
        '续接失败：那句 failed，适配插件 claude rm 了，再发一句仍失败，没唤醒出空进程，走到 claude-code.config-dir-guessed',
        () => this.resumeFails(),
      ],
      ['中间人记下持有者的轮询被答之后到下一个轮询到达的最长间隔，不超过 5 秒（V23）', () => this.longestGap()],
      ['可选：~/.claude-ng2 只读查登录', () => this.otherInstance()],
      ['全程没有一条命令执行两遍', () => this.noneTwice()],
    ]
    let passed = true
    for (const [title, step] of steps) {
      const run = this.place.signal.aborted ? () => Promise.reject(new Error('收到中止，没跑')) : step
      passed = (await this.step(title, run)) && passed
    }
    return passed
  }

  /** The clean-up, each part a step of its own that runs whatever the one before it came to; whether all passed. */
  async cleanUp(): Promise<boolean> {
    const parts: [string, () => Promise<string | undefined>][] = [
      ['收尾：记下的短 ID 都 claude stop、claude rm 了，claude agents --json --all 里查不到', () => this.removeJobs()],
      [
        '收尾：删了目录甲、乙、没信任的目录、mod 的副本和 projects 下按这三个目录算出的文件夹，没动别的',
        () => this.removeDirs(),
      ],
      ['收尾：信任文件里这几个目录跑前跑后都没有 hasTrustDialogAccepted', () => this.trustUntouched()],
      ['收尾：中间人和桥接程序停了，退出码都是 0', () => this.stopAll()],
      ['收尾：你自己的配置、状态、日志、缓存目录没被创建或改动，git status 没多出东西', () => this.leftAlone()],
    ]
    let passed = true
    for (const [title, part] of parts) passed = (await this.step(title, part)) && passed
    mkdirSync(this.place.evidence, { recursive: true })
    writeFileSync(join(this.place.evidence, 'steps.json'), JSON.stringify(this.results, undefined, 2))
    return passed
  }

  /** Runs `step` through the run's check, timed and its outcome kept for steps.json. */
  private async step(title: string, step: () => Promise<string | undefined>): Promise<boolean> {
    const began = Date.now()
    let note: string | undefined
    let error: unknown
    const ok = await this.check(title, async () => {
      try {
        note = await step()
        return note
      } catch (thrown) {
        error = thrown
        throw thrown
      }
    })
    const said = note ?? (error === undefined ? undefined : firstLine(error))
    this.results.push({ step: title, ok, ...(said === undefined ? {} : { note: said }), ms: Date.now() - began })
    return ok
  }

  // --- the steps -----------------------------------------------------------------------------------------------------

  private async prepare(): Promise<string> {
    const { place } = this
    mkdirSync(place.evidence, { recursive: true })
    mkdirSync(place.home, { recursive: true })
    for (const dir of [place.a, place.b]) mkdirSync(dir)
    mkdirSync(join(place.home, 'untrusted'))
    const made = {
      a: realpathSync(place.a),
      b: realpathSync(place.b),
      untrusted: realpathSync(join(place.home, 'untrusted')),
    }
    this.made = made
    assert.deepEqual(this.trusted(), [], '跑之前信任文件里这几个目录没有 hasTrustDialogAccepted')
    mkdirSync(this.dirs.config, { recursive: true, mode: 0o700 })
    writeFileSync(join(this.dirs.config, CONFIG_FILE), claudeConfig(place.configDir, this.side.command), {
      mode: 0o600,
    })
    const install = { token: this.token, configDirs: [place.configDir] }
    writeFileSync(join(this.dirs.config, INSTALL_FILE), JSON.stringify(install), { mode: 0o600 })
    acceptanceM6.home = place.home
    acceptanceM6.dirs = [made.a, made.b]
    acceptanceM6.actions = undefined
    this.feishu = await selfTestFeishu(place.hooks)
    const mitm = await SocketMitm.start({
      listen: this.mitmSocket,
      bridge: runFiles(this.dirs.state).socket,
      file: join(place.evidence, 'mitm.jsonl'),
    })
    this.mitm = mitm
    await this.startBridge()
    const config = { socketPath: this.mitmSocket, token: this.token, configDir: place.configDir }
    this.side.install(this.modA, config)
    mkdirSync(this.exchange, { recursive: true })
    this.side.installDriver(this.driver, this.exchange)
    this.side.install(join(made.b, '.claude', 'skills', 'feishu-cc'), config)
    writeFileSync(join(made.b, '.claude', 'settings.json'), `${JSON.stringify({ model: 'haiku' })}\n`)
    await this.connected()
    return `目录甲 ${made.a}，目录乙 ${made.b}，没信任的 ${made.untrusted}`
  }

  private async registers(): Promise<string> {
    const { a } = this.madeDirs
    const printed = await this.side.claude(a, [
      '--bg',
      '--model',
      'haiku',
      '--plugin-dir',
      this.modA,
      '--plugin-dir',
      this.driver,
    ])
    const short = BACKGROUNDED.exec(printed)?.[1]
    assert.ok(short !== undefined, `claude --bg 没打印短 ID：${printed}`)
    this.shorts.add(short)
    const seen = await this.registered('目录甲的会话注册', (r) => r.cwd === a)
    assert.deepEqual(seen.launch, { kind: 'background', jobId: short })
    const start = await this.own(seen)
    this.a = await this.track(seen)
    return `会话 ${seen.sessionId}，进程 ${String(seen.pid)}，procStart ${start}`
  }

  private async echo(): Promise<string> {
    const a = this.need(this.a, '目录甲的会话')
    const text = 'Reply with exactly the word: pong'
    const key = await this.say(text, a.topic)
    await this.reached(key, 'delivered')
    const [entry, ...more] = await this.wait('转录里那句话', () => nonEmpty(this.submitted(a.transcriptPath, text)))
    assert.deepEqual(more, [], '转录里恰一条')
    const promptId = String(entry?.['promptId'])
    await this.wait('source 是 feishu 的用户块', () =>
      this.updates(a.sessionId).find((update) => {
        const content = record(update['content'])
        return (
          update['committed'] === true &&
          content['role'] === 'user' &&
          content['source'] === 'feishu' &&
          content['text'] === text
        )
      }),
    )
    const typing = await this.wait('committed 为 false 的助手块', () =>
      nonEmpty(
        this.updates(a.sessionId).filter(
          (update) =>
            update['committed'] === false &&
            update['promptId'] === promptId &&
            record(update['content'])['role'] === 'assistant',
        ),
      ),
    )
    const ended = await this.wait('回合结束', () => this.completed(a.sessionId, promptId))
    assert.equal(record(ended['ended'])['interrupted'], false)
    return `promptId ${promptId}，助手块 ${String(typing.length)} 段`
  }

  private async feishuCommand(): Promise<undefined> {
    this.need(this.a, '目录甲的会话')
    assert.deepEqual(await this.side.typed(this.exchange, 'feishu', 'xyz'), { text: NO_SUBCOMMANDS })
    return undefined
  }

  private async refused(): Promise<string> {
    const a = this.need(this.a, '目录甲的会话')
    const said: string[] = []
    for (const text of ['/resume', '/Clear']) {
      const key = await this.say(text, a.topic)
      await this.reached(key, 'rejected')
      const reason = this.reasonOf(key)
      assert.equal(reason['code'], 'agent-refused', `${text} 的原因`)
      said.push(`${text}：${String(reason['text'])}`)
      assert.deepEqual(this.submitted(a.transcriptPath, text), [], `${text} 不在转录里`)
    }
    return said.join('；')
  }

  private async interrupt(): Promise<string> {
    const a = this.need(this.a, '目录甲的会话')
    const long = 'Count from 1 to 3000, one number per line, nothing else.'
    const longKey = await this.say(long, a.topic)
    await this.reached(longKey, 'delivered')
    const [entry] = await this.wait('长回合的转录条目', () => nonEmpty(this.submitted(a.transcriptPath, long)))
    const promptId = String(entry?.['promptId'])
    await this.wait('长回合在打字', () =>
      this.updates(a.sessionId).find((update) => update['committed'] === false && update['promptId'] === promptId),
    )
    const after = 'Reply with exactly the word: after'
    const queued = await this.say(after, a.topic)
    await this.reached(queued, 'sent')
    assert.deepEqual(await (await this.actions()).cancel(a.sessionId, promptId), { outcome: 'sent' })
    assert.equal(this.inbound(queued)?.['state'], 'rejected', '排着的那句当场 rejected')
    assert.equal(this.reasonOf(queued)['code'], 'interrupted')
    const ended = await this.wait('长回合结束', () => this.completed(a.sessionId, promptId))
    assert.equal(record(ended['ended'])['interrupted'], true)
    assert.deepEqual(this.submitted(a.transcriptPath, after), [], '那句不在转录里')
    const done = this.requests().find((request) => {
      const route = sessionRoute(request.path)
      return route?.endpoint === 'done' && route.commandId.startsWith('abort:')
    })
    const gap =
      done === undefined ? '没看到中断的 done' : `中断的 done 到回合结束 ${String(Number(ended['at']) - done.at)} 毫秒`
    return gap
  }

  private async unknownUntilReported(): Promise<string> {
    const a = this.need(this.a, '目录甲的会话')
    const key = this.key()
    const commandId = `${key}~1`
    const mitm = this.need(this.mitm, '中间人')
    mitm.hold(commandId)
    try {
      const from = mitm.records.length
      const text = 'Reply with exactly the word: held'
      await this.say(text, a.topic, key)
      await this.wait('中间人扣下 done', () =>
        mitm.records.slice(from).find((entry) => entry.kind === 'held' && entry.commandId === commandId),
      )
      this.side.reload(this.modA)
      const fresh = await this.registered(
        '重载之后的新实例',
        (r) => r.sessionId === a.sessionId && r.instanceId !== a.instanceId,
        from,
      )
      await this.own(fresh)
      this.a = { ...a, instanceId: fresh.instanceId }
      await this.wait(`${key} 转成 unknown`, () =>
        this.events('inbound.state').find((line) => {
          const change = record(line['change'])
          return change['key'] === key && change['state'] === 'unknown'
        }),
      )
      await this.wait('转录里那句话', () => nonEmpty(this.submitted(a.transcriptPath, text)))
      assert.equal(this.inbound(key)?.['state'], 'unknown', '转录里有那句，也不算送达')
      await mitm.release(commandId)
      await this.reached(key, 'delivered')
      return `实例 ${a.instanceId} → ${fresh.instanceId}`
    } finally {
      await mitm.release(commandId)
    }
  }

  private async reloadMidCommand(): Promise<string> {
    const a = this.need(this.a, '目录甲的会话')
    const mitm = this.need(this.mitm, '中间人')
    const file = join(this.place.home, 'slow-r')
    const slowKey = this.key()
    const slowId = `${slowKey}~1`
    mitm.hold(slowId)
    try {
      const from = mitm.records.length
      await this.say(`/e2e-slow ${file} ${String(this.place.slowSeconds)}`, a.topic, slowKey)
      await this.wait('/e2e-slow 开始', () => (lines(file).length === 1 ? true : undefined))
      const held = 'Reply with exactly the word: reloaded'
      const heldKey = await this.say(held, a.topic)
      await this.reached(heldKey, 'sent')
      this.side.reload(this.modA)
      const fresh = await this.registered(
        '重载之后的新实例',
        (r) => r.sessionId === a.sessionId && r.instanceId !== a.instanceId,
        from,
      )
      await this.own(fresh)
      this.a = { ...a, instanceId: fresh.instanceId }
      await this.reached(heldKey, 'delivered', this.place.waitMs + this.place.slowSeconds * 1000)
      await this.wait(
        '/e2e-slow 结束',
        () => (existsSync(`${file}.end`) ? true : undefined),
        this.place.slowSeconds * 2000 + this.place.waitMs,
      )
      await sleep(Math.min(5000, this.place.waitMs / 4))
      assert.equal(lines(file).length, 1, '/e2e-slow 只跑了一次')
      assert.equal(this.submitted(a.transcriptPath, held).length, 1, '扣着的那句转录里只一条')
      assert.equal(this.executed().get(slowId) ?? 0, 1, '/e2e-slow 只确认执行过一次')
      return `实例 ${a.instanceId} → ${fresh.instanceId}`
    } finally {
      await mitm.release(slowId)
    }
  }

  private async clearFollows(): Promise<string> {
    const a = this.need(this.a, '目录甲的会话')
    const from = this.need(this.mitm, '中间人').records.length
    const clear = await this.say('/clear', a.topic)
    const text = 'Reply with exactly the word: fresh'
    const next = await this.say(text, a.topic)
    const moved = await this.wait('session.moved', () =>
      this.events('session.moved').find((line) => line['from'] === a.sessionId),
    )
    assert.equal(moved['followed'], true, '话题跟过去')
    const to = String(moved['to'])
    await this.reached(clear, 'delivered')
    await this.reached(next, 'delivered')
    assert.equal(this.inbound(next)?.['session_id'], to, '那句的行改到新会话')
    const seen = await this.registered('新会话的注册', (r) => r.sessionId === to, from)
    await this.own(seen)
    await this.wait('那句在新会话的转录里', () => nonEmpty(this.submitted(seen.transcriptPath, text)))
    assert.deepEqual(this.submitted(a.transcriptPath, text), [], '不在旧会话的转录里')
    const bound = this.rows('SELECT session_id, thread_id FROM bindings WHERE thread_id = ?', a.topic.threadId)
    assert.deepEqual(bound, [{ session_id: to, thread_id: a.topic.threadId }], '绑定换到新会话')
    this.a = { ...a, sessionId: to, instanceId: seen.instanceId, transcriptPath: seen.transcriptPath }
    return `${a.sessionId} → ${to}`
  }

  private async restart(): Promise<string> {
    const a = this.need(this.a, '目录甲的会话')
    const bridge = this.need(this.bridge, '桥接程序')
    const from = this.need(this.mitm, '中间人').records.length
    await bridge.stop('SIGTERM')
    const down = this.need(this.mitm, '中间人').records.length
    acceptanceM6.actions = undefined
    const upAt = Date.now()
    await this.startBridge()
    const stored = this.rows('SELECT liveness, reported FROM sessions WHERE session_id = ?', a.sessionId)[0]
    const passedOn = this.uncut(down)
    assert.deepEqual(passedOn, [], '读状态库之前中间人已把请求转给了新的桥接程序：判不出是不是 setup() 报的')
    assert.deepEqual(stored, { liveness: 'attached', reported: 1 }, 'setup() 从存储报了 attached')
    const again = await this.registered('同一实例重新注册', (r) => r.instanceId === a.instanceId, from)
    const ms = again.at - upAt
    assert.ok(ms <= REREGISTER_MS, `${String(ms)} 毫秒才重新注册`)
    await this.connected()
    const key = await this.say('Reply with exactly the word: again', a.topic)
    await this.reached(key, 'delivered')
    return `起来后 ${String(ms)} 毫秒重新注册；在那之前状态库里这个会话已是 attached、reported 1`
  }

  private async spawn(): Promise<string> {
    const { b } = this.madeDirs
    const from = this.need(this.mitm, '中间人').records.length
    const text = 'Reply with exactly the word: spawned'
    const form = { cardId: 'om_m6_spawn', messageId: null, path: 'new', agent: 'claude-code', cwd: b, text } as const
    assert.equal((await (await this.actions()).claimSpawn(form)).outcome, 'started')
    const seen = await this.registered('新开的会话注册', (r) => r.cwd === b, from)
    const short = seen.launch.jobId
    assert.ok(short !== undefined, '注册带 jobId')
    this.shorts.add(short)
    await this.own(seen)
    const named = await this.wait(
      '核心里的会话名',
      () => this.rows('SELECT name FROM sessions WHERE session_id = ?', seen.sessionId)[0]?.['name'] ?? undefined,
    )
    const ran = await this.wait('适配插件跑 claude --bg --name 的日志', () =>
      this.ran((argv) => argv.includes('--name')).at(-1),
    )
    const argv = (ran['argv'] ?? []) as string[]
    const code = argv[argv.indexOf('--name') + 1]
    assert.ok(code !== undefined, '日志里有会话名的代码')
    assert.deepEqual(argv.slice(-3), ['--bg', '--name', code], '新开只带 --bg --name')
    const job = JSON.parse(readFileSync(join(this.place.configDir, 'jobs', short, 'state.json'), 'utf8')) as Line
    assert.equal(named, job['name'], '名字从 state.json 认出')
    // The log has the name's code alone: the rest is what the person said.
    assert.ok(typeof named === 'string' && named.endsWith(` ${code}`), '就是 --name 给的那个')
    await this.reached(`spawn:${form.cardId}`, 'delivered')
    await this.wait('第一句话在新会话的转录里', () => nonEmpty(this.submitted(seen.transcriptPath, text)))
    this.spawned = await this.track(seen)
    return `短 ID ${short}，名字 ${named}；注册时核心就有了名字（V24 第一项）`
  }

  private async untrusted(): Promise<string> {
    const { untrusted } = this.madeDirs
    const form = {
      cardId: 'om_m6_untrusted',
      messageId: null,
      path: 'new',
      agent: 'claude-code',
      cwd: untrusted,
      text: 'Reply with exactly the word: never',
    } as const
    await (await this.actions()).claimSpawn(form)
    await this.reached(`spawn:${form.cardId}`, 'failed')
    const reason = this.reasonOf(`spawn:${form.cardId}`)
    assert.equal(reason['code'], 'spawn-failed')
    assert.ok(String(reason['text']).startsWith('这个目录还没被 Claude Code 信任'), String(reason['text']))
    assert.equal(this.trustEntry(untrusted), undefined, '信任文件里没有这个目录')
    return String(reason['text'])
  }

  private async resumeStopped(): Promise<string> {
    const spawned = this.need(this.spawned, '新开的会话')
    const short = this.need(spawned.short, '新开的会话的短 ID')
    await this.side.claude(this.parent, ['stop', short])
    await this.wait('会话 detached', () =>
      this.rows('SELECT liveness FROM sessions WHERE session_id = ?', spawned.sessionId)[0]?.['liveness'] === 'detached'
        ? true
        : undefined,
    )
    const from = this.need(this.mitm, '中间人').records.length
    const ranBefore = this.ran((argv) => argv.includes('--resume')).length
    const text = 'Reply with exactly the word: resumed'
    const key = await this.say(text, spawned.topic)
    const seen = await this.registered('续接的会话注册', (r) => r.sessionId === spawned.sessionId, from)
    await this.own(seen)
    await this.reached(key, 'delivered')
    const ran = await this.wait('适配插件跑 claude --bg --resume 的日志', () =>
      this.ran((argv) => argv.includes('--resume'))
        .slice(ranBefore)
        .at(-1),
    )
    const prefix = this.side.command ?? defaultCommand(loginShell())
    assert.deepEqual(ran['argv'], [...prefix, '--bg', '--resume', spawned.sessionId])
    assert.equal(ran['configDir'], spawned.configDirEnv, 'CLAUDE_CONFIG_DIR 照原值')
    await this.wait('那句在同一份转录里', () => nonEmpty(this.submitted(spawned.transcriptPath, text)))
    return `CLAUDE_CONFIG_DIR ${String(spawned.configDirEnv)}`
  }

  private async resumeFails(): Promise<string> {
    const { b } = this.madeDirs
    const sessionId = randomUUID()
    const short = sessionId.slice(0, 8)
    this.shorts.add(short)
    const transcriptPath = join(this.place.configDir, 'projects', projectFolder(b), `${sessionId}.jsonl`)
    const binding = await (
      await this.actions()
    ).register({ sessionId, cwd: b, configDir: this.place.configDir, transcriptPath })
    const topic = { chatId: binding.chatId, rootMessageId: binding.rootMessageId, threadId: binding.threadId }
    const from = this.need(this.mitm, '中间人').records.length
    const began = Date.now()
    const first = await this.say('Reply with exactly the word: lost', topic)
    await this.reached(first, 'failed', this.place.waitMs + 20_000)
    const ms = Date.now() - began
    const reason = this.reasonOf(first)
    assert.equal(reason['code'], 'resume-failed')
    await this.wait(`适配插件 claude rm ${short} 的日志`, () =>
      nonEmpty(this.ran((argv) => argv.at(-2) === 'rm' && argv.at(-1) === short)),
    )
    const guessed = this.logs('claude-code.config-dir-guessed').filter((line) => line['session'] === sessionId)
    assert.ok(guessed.length > 0, '走到 claude-code.config-dir-guessed')
    const second = await this.say('Reply with exactly the word: lost again', topic)
    await this.reached(second, 'failed', this.place.waitMs + 20_000)
    assert.deepEqual(
      this.registrations(from).filter((seen) => seen.sessionId === sessionId),
      [],
      '没唤醒出空进程',
    )
    return `第一句 ${String(ms)} 毫秒后 failed：${String(reason['text'])}`
  }

  private longestGap(): Promise<string> {
    const gap = this.need(this.mitm, '中间人').longestGap()
    if (gap === undefined) return Promise.resolve('没量到间隔')
    assert.ok(gap.ms <= GAP_LIMIT_MS, `最长 ${String(gap.ms)} 毫秒，超过 5 秒：回到决策票 08 重定 10 秒的门限`)
    return Promise.resolve(`最长 ${String(gap.ms)} 毫秒（会话 ${gap.sessionId}，实例 ${gap.instanceId}）`)
  }

  private otherInstance(): Promise<string> {
    const logged = this.side.loggedIn(this.place.other)
    if (logged === true) return Promise.resolve(`${this.place.other} 已登录；运行器不在它上面新开、续接，这一轮没测`)
    return Promise.resolve(`${this.place.other} ${logged === false ? '没登录' : '查不出登没登录'}，没测，也没登录`)
  }

  private noneTwice(): Promise<string> {
    const twice = [...this.executed()].filter(([, count]) => count > 1)
    assert.deepEqual(twice, [], '有命令确认执行了两遍')
    return Promise.resolve(`${String(this.executed().size)} 条命令各确认执行一次`)
  }

  // --- the clean-up ----------------------------------------------------------------------------------------------------

  private async removeJobs(): Promise<string> {
    const said: string[] = []
    for (const short of this.shorts) {
      for (const verb of ['stop', 'rm']) {
        try {
          await this.side.claude(this.parent, [verb, short])
        } catch (error) {
          said.push(`${verb} ${short}：${firstLine(error)}`)
        }
      }
    }
    const listed = JSON.parse(await this.side.claude(this.parent, ['agents', '--json', '--all'])) as Line[]
    const left = listed.filter((job) => this.shorts.has(String(job['id'])))
    assert.deepEqual(left, [], 'claude agents --json --all 里还有')
    return `${[...this.shorts].join('、')}${said.length === 0 ? '' : `（${said.join('；')}）`}`
  }

  private removeDirs(): Promise<string> {
    const made = this.madeDirs
    const projects = join(this.place.configDir, 'projects')
    const evidence = join(this.place.evidence, 'transcripts')
    for (const dir of [made.a, made.b, made.untrusted]) {
      const folder = projectFolder(dir)
      assert.ok(folder !== '' && folder !== projectFolder(dirname(dir)), `${dir} 算出的文件夹不能是它上一级的`)
      const path = join(projects, folder)
      if (!existsSync(path)) continue
      cpSync(path, join(evidence, folder), { recursive: true })
      rmSync(path, { recursive: true, force: true })
      this.deleted.push(path)
    }
    for (const dir of [made.a, made.b, made.untrusted, join(this.place.home, 'plugins')])
      rmSync(dir, { recursive: true, force: true })
    for (const dir of [made.a, made.b, made.untrusted, ...this.deleted]) assert.ok(!existsSync(dir), `${dir} 还在`)
    return Promise.resolve(
      this.deleted.length === 0 ? 'projects 下没有要删的' : this.deleted.map((path) => basename(path)).join('、'),
    )
  }

  private trustUntouched(): Promise<undefined> {
    assert.deepEqual(this.trusted(), [])
    return Promise.resolve(undefined)
  }

  private async stopAll(): Promise<string> {
    await this.mitm?.close()
    await this.bridge?.stop('SIGTERM')
    this.bridge = undefined
    for (const [from, to] of [
      [join(this.place.home, EVENTS_FILE), join(this.place.evidence, EVENTS_FILE)],
      [join(this.dirs.logs, LOG_FILE), join(this.place.evidence, LOG_FILE)],
      [storeFile(this.dirs.state), join(this.place.evidence, basename(storeFile(this.dirs.state)))],
    ] as const) {
      if (existsSync(from)) cpSync(from, to)
    }
    assert.ok(
      this.exits.every((code) => code === 0),
      `退出码 ${this.exits.join('、')}`,
    )
    return `桥接程序起过 ${String(this.exits.length)} 次`
  }

  private leftAlone(): Promise<undefined> {
    assert.equal(snapshot(userDirs(this.place.ownHome)), this.before.user, '你自己的目录有被创建或改动的')
    assert.equal(this.place.repoStatus(), this.before.repo, 'git status 多出了东西')
    return Promise.resolve(undefined)
  }

  // --- what the steps share --------------------------------------------------------------------------------------------

  /** The bridge started on the run's directories and roots, as `feishu-cc run` starts it, the mod's token from install.json. */
  private async startBridge(): Promise<void> {
    const { ports } = this.place
    const options: BridgeOptions = {
      dirs: this.dirs,
      pluginRoots: claudeRoots(),
      clock: ports.clock,
      tokens: { mod: FROM_INSTALL, admin: newToken },
      events: ports.events,
      exit: (code, line) => {
        this.exits.push(code)
        ports.exit(code, line)
      },
    }
    const bridge = await startBridge(options)
    assert.ok(bridge !== 'already-running', `已经有一个桥接程序在用 ${this.place.home} 下的目录`)
    this.bridge = bridge
  }

  /** Waits until the `feishu` plugin is connected to the local fake Feishu, and then past the offline window. */
  private async connected(): Promise<void> {
    await this.wait('feishu 插件连上本机的假飞书', () => {
      const plugin = this.bridge?.status().plugins.find((each) => each.name === 'feishu')
      return plugin?.report?.['state'] === 'connected' ? true : undefined
    })
    await sleep(LIVE_AFTER_MS)
  }

  /** The fixture's live generation's actions, once it is live. */
  private actions(): Promise<M6Actions> {
    return this.wait('M6 夹具成为现役的那一代', () => acceptanceM6.actions)
  }

  /** The next key of a message the run sends. */
  private key(): string {
    this.sent += 1
    return `om_m6_${String(this.sent)}`
  }

  /**
   * The person sends `text` in `topic`, as Feishu pushes it over the long connection; Feishu's side keeps it. Resolves
   * with its key once the plugin answered the push, which it does once the core took the message in.
   */
  private async say(text: string, topic: Thread, key = this.key()): Promise<string> {
    const feishu = this.need(this.feishu, '本机的假飞书')
    const at = Date.now()
    feishu.http.side.place(key, topic.chatId, topic.threadId)
    feishu.http.side.messages.push({
      message_id: key,
      chat_id: topic.chatId,
      thread_id: topic.threadId,
      msg_type: 'text',
      create_time: String(at),
      body: { content: JSON.stringify({ text }) },
      sender: { id: USER, id_type: 'open_id', sender_type: 'user' },
    })
    const incoming = { id: key, sender: USER, chatId: topic.chatId, threadId: topic.threadId, text, at }
    assert.deepEqual(await feishu.ws.push(messageFrame(incoming, 'p2p')).answer, { code: 200 })
    return key
  }

  /** Waits until the message `key` stands in `state`. */
  private async reached(key: string, state: string, ms = this.place.waitMs): Promise<void> {
    await this.wait(
      `${key} 是 ${state}（现在是 ${String(this.inbound(key)?.['state'])}）`,
      () => (this.inbound(key)?.['state'] === state ? true : undefined),
      ms,
    )
  }

  /** The registrations the man in the middle saw from record `from` on, read by the protocol's reader. */
  private registrations(from = 0): Seen[] {
    return this.requests(from).flatMap((request) => {
      if (request.path !== SESSIONS_PATH) return []
      const read = parse(registration, JSON.stringify(request.body))
      return [{ ...read, at: request.at }]
    })
  }

  /** The first registration from record `from` on that `matches`, once it came. */
  private registered(what: string, matches: (seen: Seen) => boolean, from = 0): Promise<Seen> {
    return this.wait(what, () => this.registrations(from).find(matches))
  }

  /**
   * Whether a registration is of a session the run started (decision ticket 12 item 4): its process is one the run's
   * sessions run in, or its job one the run started; and Claude Code's record of the process names its session, with the
   * start sysctl reads. The start, as the record has it.
   */
  private async own(seen: Seen): Promise<string> {
    const jobId = seen.launch.jobId
    assert.ok(
      this.pids.has(seen.pid) || (jobId !== undefined && this.shorts.has(jobId)),
      `进程 ${String(seen.pid)} 不是运行起的会话的`,
    )
    this.pids.add(seen.pid)
    const recorded = await this.wait(`进程 ${String(seen.pid)} 的记录写着会话 ${seen.sessionId}`, () => {
      const read = readJson(join(this.place.configDir, 'sessions', `${String(seen.pid)}.json`))
      return read?.['sessionId'] === seen.sessionId ? read : undefined
    })
    assert.equal(recorded['procStart'], processStart(seen.pid), '记录里的 procStart 等于 sysctl 读出的')
    return String(recorded['procStart'])
  }

  /** A session the run follows from `seen`, once the fixture bound it to its topic. */
  private async track(seen: Seen): Promise<Tracked> {
    const row = await this.wait(
      `会话 ${seen.sessionId} 绑上话题`,
      () =>
        this.rows('SELECT chat_id, root_message_id, thread_id FROM bindings WHERE session_id = ?', seen.sessionId)[0],
    )
    const topic = {
      chatId: String(row['chat_id']),
      rootMessageId: String(row['root_message_id']),
      threadId: String(row['thread_id']),
    }
    const { sessionId, instanceId, pid, configDirEnv, transcriptPath } = seen
    return { sessionId, instanceId, pid, short: seen.launch.jobId, configDirEnv, transcriptPath, topic }
  }

  /** The requests the man in the middle saw from record `from` on, with when. */
  private requests(
    from = 0,
  ): { readonly at: number; readonly path: string; readonly body: unknown; readonly n: number }[] {
    return this.need(this.mitm, '中间人')
      .records.slice(from)
      .flatMap((entry) =>
        entry.kind === 'request' ? [{ at: entry.at, path: entry.path, body: entry.body, n: entry.n }] : [],
      )
  }

  /**
   * The requests from record `from` on that the man in the middle passed on, or is passing on, to the bridge: every one
   * not cut. Cut are those that found no bridge to reach, as while it was down. From a record made once the bridge
   * stopped, these are what reached the one started after it.
   */
  private uncut(from: number): number[] {
    const records = this.need(this.mitm, '中间人').records.slice(from)
    const cut = new Set(records.flatMap((entry) => (entry.kind === 'cut' ? [entry.n] : [])))
    return records.flatMap((entry) => (entry.kind === 'request' && !cut.has(entry.n) ? [entry.n] : []))
  }

  /** How many times each command was answered `execute` to its `start`, through the man in the middle. */
  private executed(): Map<string, number> {
    const records = this.need(this.mitm, '中间人').records
    const counts = new Map<string, number>()
    for (const request of this.requests()) {
      const route = sessionRoute(request.path)
      if (route?.endpoint !== 'start') continue
      const answer = records.find((entry) => entry.kind === 'answer' && entry.n === request.n)
      if (answer?.kind !== 'answer' || record(answer.body)['decision'] !== 'execute') continue
      counts.set(route.commandId, (counts.get(route.commandId) ?? 0) + 1)
    }
    return counts
  }

  /** The user entries the mod submitted with `text` in the transcript at `path`. */
  private submitted(path: string, text: string): Line[] {
    return readLines(path).filter((entry) => {
      const origin = record(entry['origin'])
      const content = record(entry['message'])['content']
      return entry['type'] === 'user' && origin['name'] === 'feishu-cc' && content === text
    })
  }

  /** The fixture's events of `event`, as written to `<home>/events.jsonl`. */
  private events(event: string): Line[] {
    return readLines(join(this.place.home, EVENTS_FILE)).filter((line) => line['event'] === event)
  }

  /** The neutral updates of `sessionId` the fixture heard. */
  private updates(sessionId: string): Line[] {
    return this.events('session.update')
      .filter((line) => line['sessionId'] === sessionId)
      .map((line) => record(line['update']))
  }

  /** The fixture's `turn.completed` of the turn `promptId` of `sessionId`, if it heard one. */
  private completed(sessionId: string, promptId: string): Line | undefined {
    return this.events('turn.completed').find(
      (line) => line['sessionId'] === sessionId && line['promptId'] === promptId,
    )
  }

  /** The bridge's log lines of `event`. */
  private logs(event: string): Line[] {
    return readLines(join(this.dirs.logs, LOG_FILE)).filter((line) => line['event'] === event)
  }

  /** The details of the adapter's runs of `claude` whose argv `matches`, in order. */
  private ran(matches: (argv: readonly string[]) => boolean): Line[] {
    return this.logs('claude-code.ran')
      .map((line) => record(line['detail']))
      .filter((detail) => matches((detail['argv'] ?? []) as string[]))
  }

  /** The core's row of the message `key`. */
  private inbound(key: string): Line | undefined {
    return this.rows('SELECT * FROM inbound WHERE key = ?', key)[0]
  }

  /** The reason of the message `key`, parsed. */
  private reasonOf(key: string): Line {
    const reason = this.inbound(key)?.['reason']
    return typeof reason === 'string' ? record(JSON.parse(reason)) : {}
  }

  /** The rows `sql` selects from the state store, through a connection of the run's own, read only. */
  private rows(sql: string, ...values: SQLInputValue[]): Line[] {
    const file = storeFile(this.dirs.state)
    if (!existsSync(file)) return []
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return db
        .prepare(sql)
        .all(...values)
        .map((row) => ({ ...row }))
    } finally {
      db.close()
    }
  }

  /** The run's directories whose trust entry says `hasTrustDialogAccepted`: none, ever. */
  private trusted(): string[] {
    const made = this.madeDirs
    return [made.a, made.b, made.untrusted].filter(
      (dir) => this.trustEntry(dir)?.['hasTrustDialogAccepted'] !== undefined,
    )
  }

  /** The trust file's entry for `dir`, read only; undefined when it has none, or there is no file. */
  private trustEntry(dir: string): Line | undefined {
    const projects = record(readJson(this.place.trustFile)?.['projects'])
    const entry = projects[dir]
    return entry === undefined ? undefined : record(entry)
  }

  /** What `find` gives once it gives something, asked every 50 ms; fails saying what did not come, after `ms`. */
  private async wait<T>(what: string, find: () => T | undefined, ms = this.place.waitMs): Promise<T> {
    const end = Date.now() + ms
    for (;;) {
      const found = find()
      if (found !== undefined) return found
      if (Date.now() > end) throw new Error(`等了 ${String(ms / 1000)} 秒还没有：${what}`)
      await sleep(50)
    }
  }

  /** `value`, which an earlier step should have made: a step that needs it fails at once without it. */
  private need<T>(value: T | undefined, what: string): T {
    assert.ok(value !== undefined, `前面的步骤没做出${what}`)
    return value
  }

  /**
   * Directories A and B and the untrusted one as `prepare` made them; before it did, as given: the run refused to start
   * had any of them been there, so whatever is there is the run's.
   */
  private get madeDirs(): { a: string; b: string; untrusted: string } {
    return this.made ?? { a: this.place.a, b: this.place.b, untrusted: join(this.place.home, 'untrusted') }
  }

  /** The trusted directory A and B are in: where the run's own `claude` runs. */
  private get parent(): string {
    return dirname(this.madeDirs.a)
  }

  private get mitmSocket(): string {
    return join(this.place.home, 'm.sock')
  }

  /** The mod's copy the throwaway session loads with --plugin-dir. */
  private get modA(): string {
    return join(this.place.home, 'plugins', 'feishu-cc')
  }

  private get driver(): string {
    return join(this.place.home, 'plugins', 'driver')
  }

  private get exchange(): string {
    return join(this.place.home, 'exchange')
  }
}

/** `value` as a record of fields; an empty one when it is none. */
function record(value: unknown): Line {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Line) : {}
}

/** `list`, or undefined when it is empty: what a wait takes as "not yet". */
function nonEmpty<T>(list: readonly T[]): readonly T[] | undefined {
  return list.length === 0 ? undefined : list
}

/** The non-empty lines of `file`; none when it is not there. */
function lines(file: string): string[] {
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
    : []
}

/** The lines of a JSON-lines file that parse as records; none when it is not there. */
function readLines(file: string): Line[] {
  return existsSync(file) ? logLinesOf(file) : []
}

/** Every line of `file` parsed, skipping one that does not parse (a line being written). */
function logLinesOf(file: string): Line[] {
  try {
    return logLines(file)
  } catch {
    return lines(file).flatMap((line) => {
      try {
        return [record(JSON.parse(line))]
      } catch {
        return []
      }
    })
  }
}

/** The JSON object in `file`; undefined when there is none or it does not parse. */
function readJson(file: string): Line | undefined {
  try {
    return record(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return undefined
  }
}

/** The first line of what `error` says. */
function firstLine(error: unknown): string {
  return String(error instanceof Error ? error.message : error).split('\n')[0] ?? ''
}
