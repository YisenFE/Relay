// The hooks module's wiring (src/hooks.ts), driven the way Claude Code drives it: a stand-in `on` records the hooks the
// mod registers, a stand-in `$` answers what the mod asks, and the hooks are called with events as a session raises
// them. The requests reach the test bridge through `$.http.fetch`, as they reach the real one over the socket.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type {
  ConfigRow,
  CommandRunHook,
  EngineInterface,
  HookStream,
  Hooks,
  HttpInit,
  HttpResponse,
  CommandRunInput,
  PromptOrigin,
  Next,
  ProcessRunResult,
  PromptSubmitResult,
  SessionInfo,
  SessionUsage,
  StreamNext,
  ToolCallHook,
  ToolCallInput,
  ToolCallResult,
  TurnStepChunk,
  TurnStepResult,
  RenderElement,
  RenderInput,
  Hook,
} from 'claude-code'
import type { InstallConfig } from '../src/install.ts'
import type { Registration } from '../src/protocol.ts'
import { BRIDGE_ORIGIN, hostOf, SESSION_END_WAIT_MS, wire } from '../src/hooks.ts'
import { COMMAND_NOTE, FEISHU_COMMAND, STATUS } from '../src/status.ts'
import { FakeBridge, FakeClock } from './fakes.ts'

const CONFIG: InstallConfig = { socketPath: '/run/feishu-cc/bridge.sock', token: 'tok', configDir: '/u/.claude' }
const LOAD = { instanceId: 'i-1', loadedAt: 1_700_000_000_000 }
/** Where Claude Code records the process the tests run in. */
const RECORD = '/u/.claude/sessions/4242.json'

/** The hooks the mod registered, one field per event it hooks. */
class FakeOn {
  sessionStart: Hooks['session.start'] | undefined
  sessionState: Hooks['session.state'] | undefined
  sessionEnd: Hooks['session.end'] | undefined
  sessionLoad: Hooks['session.load'] | undefined
  sessionMeasure: Hooks['session.measure'] | undefined
  sessionLoadCatch: Hooks['session.load'] | undefined
  promptSubmitCatch: Hooks['prompt.submit'] | undefined
  promptSubmit: Hooks['prompt.submit'] | undefined
  turnStart: Hooks['turn.start'] | undefined
  turnStep: Hooks['turn.step'] | undefined
  turnComplete: Hooks['turn.complete'] | undefined
  feishu: CommandRunHook | undefined
  statusLine: Hook<RenderInput<'StatusLine'>, RenderElement> | undefined
  /** The `tool.call` hooks, by the tool each is for. */
  readonly toolCalls = new Map<string, ToolCallHook>()
  readonly events: string[] = []

  readonly on = this.register.bind(this)

  register<N extends keyof Hooks>(event: N, hook: Hooks[N]): { catch: (handler: Hooks[N]) => void }
  register(
    event: 'command.run',
    matcher: { readonly command: string },
    hook: CommandRunHook,
  ): { catch: (handler: CommandRunHook) => void }
  register(
    event: 'ui.render',
    matcher: { readonly component: 'StatusLine' },
    hook: Hook<RenderInput<'StatusLine'>, RenderElement>,
  ): { catch: () => void }
  register(
    event: 'tool.call',
    matcher: { readonly tool: string },
    hook: ToolCallHook,
  ): { catch: (handler: ToolCallHook) => void }
  register(event: string, second: unknown, third?: unknown): { catch: (handler: never) => void } {
    this.events.push(event)
    if (event === 'tool.call') this.toolCalls.set((second as { tool: string }).tool, third as ToolCallHook)
    else if (event === 'ui.render') this.statusLine = third as Hook<RenderInput<'StatusLine'>, RenderElement>
    else if (event === 'session.measure') this.sessionMeasure = second as Hooks['session.measure']
    else this.keep(event, third ?? second)
    return {
      catch: (handler: unknown) => {
        this.keepCatch(event, handler)
      },
    }
  }

  private keepCatch(event: string, handler: unknown): void {
    if (event === 'session.load') this.sessionLoadCatch = handler as Hooks['session.load']
    if (event === 'prompt.submit') this.promptSubmitCatch = handler as Hooks['prompt.submit']
  }

  private keep(event: string, hook: unknown): void {
    switch (event) {
      case 'session.start':
        this.sessionStart = hook as Hooks['session.start']
        break
      case 'session.state':
        this.sessionState = hook as Hooks['session.state']
        break
      case 'session.end':
        this.sessionEnd = hook as Hooks['session.end']
        break
      case 'session.load':
        this.sessionLoad = hook as Hooks['session.load']
        break
      case 'prompt.submit':
        this.promptSubmit = hook as Hooks['prompt.submit']
        break
      case 'turn.start':
        this.turnStart = hook as Hooks['turn.start']
        break
      case 'turn.step':
        this.turnStep = hook as Hooks['turn.step']
        break
      case 'turn.complete':
        this.turnComplete = hook as Hooks['turn.complete']
        break
      default:
        this.feishu = hook as CommandRunHook
    }
  }
}

/** What `$` answers, and what the mod asked of it. */
class FakeEngine {
  readonly clock = new FakeClock()
  readonly bridge = new FakeBridge()
  info: SessionInfo = { transcriptPath: '/u/.claude/projects/-w/s-1.jsonl', state: { status: 'idle' } }
  env: Record<string, string> = { CLAUDE_JOB_DIR: '/u/.claude/jobs/abcd1234' }
  hookEnv: Record<string, string> = { CLAUDE_PID: '4242' }
  failFacts: Error | undefined
  failRegister: Error | undefined
  /** Event reports get no answer, as from a bridge that hangs. */
  hangEvents = false
  readonly statuses: (string | undefined)[] = []
  readonly logs: string[] = []
  readonly commands: unknown[] = []
  readonly submitted: unknown[] = []
  readonly ran: unknown[] = []
  readonly aborted: unknown[] = []
  readonly fetched: { url: string; socketPath: string | undefined }[] = []
  /** What `$.state` holds under the mod's one key, the writes to it, and the refs read and written. */
  kept: unknown
  /** What `$.state` holds of what the status line shows. */
  mark: unknown
  readonly keptWrites: unknown[] = []
  readonly stateRefs: unknown[] = []
  /** Claude Code's record of the process (`<config dir>/sessions/<pid>.json`); undefined: there is none. */
  record: string | undefined = JSON.stringify({ pid: 4242, startedAt: LOAD.loadedAt - 3_600_000 })
  /** The permission mode, which Claude Code keeps under its own name. */
  mode: string | undefined
  /** What a file but the record holds, by its path. */
  readonly files = new Map<string, string>()
  /** What `ps -o etime=` prints for the process. */
  etime = ''

  /** What `/config` lists; undefined: it cannot say. */
  config: readonly ConfigRow[] | undefined = []
  /** Each write of the environment, and each command run between them. */
  readonly envWrites: unknown[] = []

  /** What `$.session.usage()` answers; undefined: it throws. */
  usage: SessionUsage | undefined

  readonly $: EngineInterface = {
    clock: {
      now: () => Promise.resolve(this.clock.now),
      sleep: (ms) =>
        new Promise((resolve) => {
          this.clock.after(ms, resolve)
        }),
      after: (ms, fn) => ({ cancel: this.clock.after(ms, fn) }),
      every: () => ({ cancel: () => undefined }),
    },
    ui: {
      status: (text) => {
        this.statuses.push(text)
      },
      log: (text) => {
        this.logs.push(text)
      },
    },
    session: {
      id: () => this.sessionId(),
      info: () => Promise.resolve(this.info),
      model: () => Promise.resolve('claude-opus-5-6'),
      usage: () => (this.usage === undefined ? Promise.reject(new Error('no session')) : Promise.resolve(this.usage)),
      version: () => Promise.resolve({ version: '2.1.337' }),
    },
    process: {
      hookEnv: () => Promise.resolve(this.hookEnv),
      run: (argv) => Promise.resolve(argv[0] === 'ps' ? this.ps() : this.printenv(String(argv[1]))),
    },
    prompt: {
      submit: (input) => this.submit(input),
    },
    command: {
      run: (input) => {
        this.ran.push(input)
        this.envWrites.push(input.command)
        return input.command === 'model' && input.args === 'nope'
          ? Promise.reject(new Error('no such model'))
          : Promise.resolve({ text: 'ran' })
      },
      register: (spec) => {
        if (this.failRegister !== undefined) return Promise.reject(this.failRegister)
        this.commands.push(spec)
        return Promise.resolve({ command: spec.name })
      },
    },
    config: {
      list: () => (this.config === undefined ? Promise.reject(new Error('no menu')) : Promise.resolve(this.config)),
    },
    env: {
      set: (name, value) => {
        this.envWrites.push([name, value])
        return Promise.resolve({})
      },
    },
    turn: {
      abort: (input) => {
        this.aborted.push(input)
        return Promise.resolve()
      },
    },
    http: {
      fetch: (url, init) => this.fetch(url, init),
    },
    state: {
      get: (ref) => {
        if (ref.plugin === 'engine') return Promise.resolve({ value: this.mode as never, version: 1 })
        if (ref.key === 'mark') return Promise.resolve({ value: this.mark as never, version: 1 })
        this.stateRefs.push(ref)
        return Promise.resolve({ value: this.kept as never, version: this.keptWrites.length })
      },
      set: (ref, value) => {
        if ('key' in ref && ref.key === 'mark') {
          this.mark = value
          return Promise.resolve({ isSet: true, version: 1 })
        }
        this.stateRefs.push(ref)
        this.kept = value
        this.keptWrites.push(value)
        return Promise.resolve({ isSet: true, version: this.keptWrites.length })
      },
    },
    fs: {
      exists: (path) => Promise.resolve(path === RECORD && this.record !== undefined),
      read: (path) => {
        if (path === RECORD) return Promise.resolve(this.record ?? '')
        const text = this.files.get(path)
        return text === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(text)
      },
      write: () => Promise.resolve(),
      remove: () => Promise.resolve(),
      list: () => Promise.resolve([]),
    },
  }

  private async fetch(url: string, init: HttpInit | undefined): Promise<HttpResponse> {
    this.fetched.push({ url, socketPath: init?.socketPath })
    const path = url.slice(BRIDGE_ORIGIN.length)
    if (this.hangEvents && path.endsWith('/events')) await new Promise(() => undefined)
    const { body = '', headers = {}, timeoutMs = 0 } = init ?? {}
    return this.bridge.transport({ path, body, headers, timeoutMs })
  }

  /** A prompt reading 'refused' is dropped, as a Stop hook would. */
  private submit(input: Parameters<EngineInterface['prompt']['submit']>[0]): Promise<PromptSubmitResult> {
    this.submitted.push(input)
    return Promise.resolve(input.text === 'refused' ? { drop: 'a Stop stands' } : { text: input.text })
  }

  private sessionId(): Promise<string> {
    return this.failFacts === undefined ? Promise.resolve('s-1') : Promise.reject(this.failFacts)
  }

  private ps(): ProcessRunResult {
    return { exitCode: this.etime === '' ? 1 : 0, stdout: this.etime, stderr: '' }
  }

  private printenv(name: string): ProcessRunResult {
    const value = this.env[name]
    return value === undefined
      ? { exitCode: 1, stdout: '', stderr: '' }
      : { exitCode: 0, stdout: `${value}\n`, stderr: '' }
  }
}

function next<E, R>(answer: (e: E) => R, remainingMs = 1000): Next<E, R> {
  return Object.assign((e: E) => Promise.resolve(answer(e)), { budget: { ms: remainingMs, remainingMs } })
}

const STEP_RESULT: TurnStepResult = {
  turnId: 't-1',
  index: 0,
  answer: '你好世界',
  toolUses: [],
  stopReason: 'end_turn',
  usage: null,
}

function streamNext(chunks: readonly TurnStepChunk[]): StreamNext<unknown, TurnStepChunk, TurnStepResult> {
  return Object.assign(
    (): HookStream<TurnStepChunk, TurnStepResult> => {
      async function* stream(): AsyncGenerator<TurnStepChunk, TurnStepResult> {
        await Promise.resolve()
        for (const chunk of chunks) yield chunk
        return STEP_RESULT
      }
      return Object.assign(stream(), { result: Promise.resolve(STEP_RESULT) })
    },
    { budget: { ms: 0, remainingMs: Infinity } },
  )
}

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const

/** The mod wired up and its session.start run, the first round on the clock run too. */
async function wired(config: InstallConfig | undefined, prepare?: (engine: FakeEngine) => void) {
  const engine = new FakeEngine()
  prepare?.(engine)
  const on = new FakeOn()
  wire(on.on, config, LOAD)
  await on.sessionStart?.(
    engine.$,
    START,
    next((e) => ({ cwd: e.cwd })),
  )
  await engine.clock.advance(0)
  return { engine, on }
}

function registrationOf(engine: FakeEngine): Registration | undefined {
  return engine.bridge.of('register')[0]?.body
}

test('only an interactive terminal session is hooked; anywhere else the mod hooks nothing and shows nothing', async () => {
  for (const surface of [
    { cwd: '/w', surface: null, isInteractive: false },
    { cwd: '/w', surface: 'terminal', isInteractive: false },
    { cwd: '/w', surface: 'vscode', isInteractive: true },
  ] as const) {
    const engine = new FakeEngine()
    const on = new FakeOn()
    wire(on.on, CONFIG, LOAD)
    const answer = await on.sessionStart?.(
      engine.$,
      surface,
      next((e) => ({ cwd: e.cwd })),
    )
    assert.deepEqual(answer, { cwd: '/w' }, 'the event goes on untouched')
    assert.deepEqual(on.events, ['session.start'])
    assert.deepEqual(engine.statuses, [])
  }
})

test('a mod that is not installed says so and hooks nothing more', async () => {
  const { engine, on } = await wired(undefined)
  assert.deepEqual(engine.statuses, [STATUS.notInstalled])
  assert.deepEqual(on.events, ['session.start'])
  assert.deepEqual(engine.commands, [])
})

test('an installed mod registers the session through $.http.fetch on the socket, and hooks the session', async () => {
  const { engine, on } = await wired(CONFIG, (e) => {
    e.env = { CLAUDE_JOB_DIR: '/u/.claude/jobs/abcd1234', CLAUDE_CONFIG_DIR: '' }
    // Turned on by /reload-plugins in a process on the session for an hour: no use (uses.ts).
    e.info = { ...e.info, promptId: 'p-reload' }
  })
  assert.deepEqual(registrationOf(engine), {
    sessionId: 's-1',
    instanceId: 'i-1',
    usedAt: LOAD.loadedAt - 3_600_000,
    useSeq: 0,
    fresh: false,
    loadSeq: LOAD.loadedAt,
    transcriptPath: '/u/.claude/projects/-w/s-1.jsonl',
    cwd: '/w',
    pid: 4242,
    launch: { kind: 'background', jobId: 'abcd1234' },
    configDir: '/u/.claude',
    configDirEnv: '',
    claudeVersion: '2.1.337',
    modVersion: '0.0.0',
    activity: { status: 'idle' },
    seq: 0,
    unfinished: [],
  })
  assert.ok(engine.fetched.every((call) => call.url.startsWith('http://feishu-cc.invalid/')))
  assert.ok(engine.fetched.every((call) => call.socketPath === CONFIG.socketPath))
  assert.deepEqual(engine.commands, [
    {
      name: FEISHU_COMMAND.name,
      description: FEISHU_COMMAND.description,
      argumentHint: FEISHU_COMMAND.argumentHint,
      immediate: true,
    },
  ])
  assert.deepEqual(on.events.slice(1), [
    'session.state',
    'prompt.submit',
    'turn.start',
    'turn.step',
    'turn.complete',
    'session.measure',
    'session.end',
    'session.load',
    'tool.call',
    'tool.call',
    'ui.render',
    'command.run',
  ])
  assert.deepEqual(engine.statuses, [undefined], 'nothing is wrong')
  assert.deepEqual(engine.mark, { text: STATUS.notTakenOver, takenOver: false })
})

test('a session.start that cannot read what it needs says the mod did not start, in the line and the debug log', async () => {
  const { engine, on } = await wired(CONFIG, (e) => {
    e.failFacts = new Error('the session is gone')
  })
  assert.deepEqual(engine.statuses, [`${STATUS.startFailed}：the session is gone`])
  assert.ok(engine.logs.some((line) => line.includes('the session is gone')))
  assert.deepEqual(on.events, ['session.start'])
})

test('the hooks hand each event to the instance and pass it on untouched', async () => {
  const { engine, on } = await wired(CONFIG, (e) => {
    e.bridge.takeover = true
  })
  const turn = { turnId: 't-1', text: 'hi' }
  engine.info = { ...engine.info, promptId: 'p-1' }
  assert.deepEqual(
    await on.turnStart?.(
      engine.$,
      turn,
      next(() => ({ turnId: 't-1' })),
    ),
    { turnId: 't-1' },
  )
  await on.turnStart?.(
    engine.$,
    { turnId: 't-sub', text: '', agentId: 'a-1' },
    next(() => ({ turnId: 't-sub' })),
  )

  const chunks: TurnStepChunk[] = [
    { kind: 'text', index: 0, text: '你好' },
    { kind: 'thinking', index: 1, text: 'the model thinks this, and it never leaves the session' },
    { kind: 'text', index: 0, text: '世界' },
  ]
  const stream = on.turnStep?.(engine.$, { turnId: 't-1' }, streamNext(chunks))
  const passed: TurnStepChunk[] = []
  let result: IteratorResult<TurnStepChunk, TurnStepResult | undefined> | undefined
  while (stream !== undefined && !(result = await stream.next()).done) passed.push(result.value)
  assert.deepEqual(passed, chunks)
  assert.deepEqual(result?.value, STEP_RESULT)

  await on.sessionState?.(
    engine.$,
    { status: 'busy' },
    next((e) => ({ status: e.status })),
  )
  await on.turnComplete?.(
    engine.$,
    { turnId: 't-1', reason: 'answer' },
    next(() => ({ text: '你好世界' })),
  )
  await engine.clock.advance(0)
  assert.deepEqual(engine.bridge.events(), [
    { seq: 1, kind: 'turn.start', turnId: 't-1', promptId: 'p-1' },
    { seq: 2, kind: 'text', turnId: 't-1', text: '你好世界' },
    { seq: 3, kind: 'activity', activity: { status: 'busy' } },
    { seq: 4, kind: 'turn.complete', turnId: 't-1', reason: 'answer' },
  ])
})

/** What Claude Code counts of a session that answered once, as `$.session.usage()` gives it. */
function usageOf(tokens: number): SessionUsage {
  return {
    startedAt: LOAD.loadedAt,
    context: { tokens, window: 200_000, percent: 23 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-12-24T06:00:00.000Z' }],
    cost: { usd: 1.234 },
  }
}

test('what Claude Code counts of the session is reported at the registration, after a turn and as a limit moves, each once; one it cannot say is not', async () => {
  const { engine, on } = await wired(CONFIG, (e) => {
    e.usage = usageOf(45_000)
    e.mode = 'plan'
  })
  const measure = async (): Promise<void> => {
    const measured = await on.sessionMeasure?.(
      engine.$,
      { changed: ['rateLimits'] },
      next((e) => ({ changed: e.changed })),
    )
    assert.deepEqual(measured, { changed: ['rateLimits'] })
    await engine.clock.advance(0)
  }
  await measure()
  const { startedAt, context, rateLimits } = usageOf(45_000)
  const told = { startedAt, context, rateLimits, costUsd: 1.234, model: 'claude-opus-5-6', mode: 'plan' }
  // Each without when it was read, which is the machine's clock here.
  const reported = () =>
    engine.bridge.events().map((event) => (event.kind === 'figures' ? { ...event.figures, at: 0 } : event.kind))
  assert.deepEqual(reported(), [{ ...told, version: '2.1.337', at: 0 }], 'once: nothing changed since')
  engine.usage = { startedAt: 5, context: { window: 1_000_000 }, rateLimits: [] }
  engine.mode = undefined
  await on.turnComplete?.(
    engine.$,
    { turnId: 't-1', reason: 'answer' },
    next(() => ({ text: '' })),
  )
  await engine.clock.advance(0)
  const bare = { startedAt: 5, context: { window: 1_000_000 }, rateLimits: [], model: 'claude-opus-5-6' }
  assert.deepEqual(reported().slice(1), ['turn.complete', { ...bare, version: '2.1.337', at: 0 }])
  engine.usage = undefined
  await measure()
  assert.equal(reported().length, 3)
  assert.ok(engine.logs.some((line) => line.includes('figures cannot be read: no session')))
})

test('session.end waits for its report, but no longer than its bound', async () => {
  const { engine, on } = await wired(CONFIG)
  const ended = await on.sessionEnd?.(
    engine.$,
    { reason: 'prompt_input_exit', sessionId: 's-1' },
    next(() => ({ sessionId: 's-1' })),
  )
  assert.deepEqual(ended, { sessionId: 's-1' })
  assert.deepEqual(engine.bridge.events().at(-1), { seq: 1, kind: 'session.end', reason: 'prompt_input_exit' })

  engine.hangEvents = true
  let returned = false
  const ending = Promise.resolve(
    on.sessionEnd?.(
      engine.$,
      { reason: 'other', sessionId: 's-1' },
      next(() => ({ sessionId: 's-1' }), 200),
    ),
  ).then(() => {
    returned = true
  })
  await engine.clock.advance(99)
  assert.equal(returned, false)
  await engine.clock.advance(1)
  await ending
  assert.equal(returned, true, `half of the 200 ms left, under the ${String(SESSION_END_WAIT_MS)} ms cap`)
})

test('session.load hands the id it resolved to the instance; should the hook fail, the swap goes on', async () => {
  const { engine, on } = await wired(CONFIG)
  const result = await on.sessionLoad?.(
    engine.$,
    {},
    next(() => ({ id: 's-2' })),
  )
  assert.deepEqual(result, { id: 's-2' })
  await engine.clock.advance(0)
  assert.equal(engine.bridge.of('register').at(-1)?.body.sessionId, 's-2')
  assert.deepEqual(
    await on.sessionLoadCatch?.(
      engine.$,
      { id: 's-9' },
      next(() => ({ id: 's-9' })),
    ),
    { id: 's-9' },
  )
})

const PRESENTATION = { isFullscreen: false, columns: 120 } as const

function feishuTyped(args: string, origin: PromptOrigin = { kind: 'composer' }): CommandRunInput {
  return { command: 'feishu', args, origin, presentation: PRESENTATION }
}

test('/feishu shows the line the bridge answers', async () => {
  const { engine, on } = await wired(CONFIG)
  assert.deepEqual(await on.feishu?.(engine.$, feishuTyped('status')), {
    text: 'bridge says: status',
    isTextDisplayOnly: true,
    context: [COMMAND_NOTE],
  })
})

test("the person's status line carries whether the session is taken over, and is left alone while something is wrong", async () => {
  const { engine, on } = await wired(CONFIG)
  const drawn: (string | null)[] = []
  const drawing = next(({ props }: RenderInput<'StatusLine'>) => {
    drawn.push(props.text)
    return { type: 'Text' }
  })
  const line = { component: 'StatusLine', props: { text: '74k', maxRows: 5 } } as const
  await on.statusLine?.(engine.$, line, drawing)
  engine.bridge.answer({ kind: 'standby', holderPid: 1, takeover: false })
  await engine.clock.advance(0)
  await on.statusLine?.(engine.$, line, drawing)
  assert.deepEqual(drawn, [`○ ${STATUS.notTakenOver}\n74k`, '74k'])
  assert.equal(engine.statuses.at(-1), STATUS.standby)
})

test('a status line Claude Code does not keep is a line in the debug log', async () => {
  const engine = new FakeEngine()
  const state = { ...engine.$.state, set: () => Promise.reject(new Error('full')) }
  hostOf({ ...engine.$, state }).status('x', true)
  await engine.clock.advance(0)
  assert.deepEqual(engine.logs, ['feishu-cc: the status line stays as it was: full'])
})

test('/feishu typed in a terminal another process took over takes the session back before it asks the bridge', async () => {
  const { engine, on } = await wired(CONFIG)
  engine.bridge.answer({ kind: 'standby', holderPid: 1, takeover: false })
  await engine.clock.advance(0)
  assert.deepEqual(await on.feishu?.(engine.$, feishuTyped('status', { kind: 'plugin', name: 'other' })), {
    text: 'bridge says: status',
    isTextDisplayOnly: true,
    context: [COMMAND_NOTE],
  })
  assert.equal(engine.bridge.of('register').length, 1, 'run by a plugin, it is no use of the terminal')
  await on.feishu?.(engine.$, feishuTyped('status'))
  assert.deepEqual(
    engine.bridge.seen.slice(-3).map((seen) => seen.path),
    ['hello', 'register', 'terminal'],
    'registered first, then asked',
  )
})

test('a prompt the person typed takes the session back after another process took it; a refused one does not', async () => {
  const { engine, on } = await wired(CONFIG)
  engine.bridge.answer({ kind: 'standby', holderPid: 1, takeover: false })
  await engine.clock.advance(0)
  assert.equal(engine.statuses.at(-1), STATUS.standby)
  const typed = (text: string) => ({ text, origin: { kind: 'composer' } as const })
  await on.promptSubmit?.(
    engine.$,
    typed('no'),
    next(() => ({ drop: 'a Stop stands' })),
  )
  await engine.clock.advance(0)
  assert.equal(engine.bridge.of('register').length, 1)
  const entered = await on.promptSubmit?.(
    engine.$,
    typed('go on'),
    next((e) => ({ text: e.text })),
  )
  assert.deepEqual(entered, { text: 'go on' })
  await engine.clock.advance(0)
  assert.equal(engine.bridge.of('register').length, 2)
  const stood = await on.promptSubmitCatch?.(
    engine.$,
    typed('x'),
    next(() => ({ text: 'what entered' })),
  )
  assert.deepEqual(stood, { text: 'what entered' }, 'a failing hook leaves what entered')
})

test('the host built from $ submits, runs and aborts through it, and reads the session fresh each time', async () => {
  const engine = new FakeEngine()
  const host = hostOf(engine.$)
  assert.deepEqual(await host.submit('hello'), { entered: true })
  assert.deepEqual(await host.submit('refused'), { entered: false, reason: 'a Stop stands' })
  assert.deepEqual(engine.submitted, [
    { text: 'hello', asUser: true, wait: false },
    { text: 'refused', asUser: true, wait: false },
  ])
  await host.submit('/Users/a/b.txt 帮我看看')
  assert.deepEqual(
    engine.submitted.at(-1),
    { text: '`/Users/a/b.txt` 帮我看看', asUser: true, wait: false },
    'no text begins with /',
  )
  assert.equal(await host.runCommand('cost', ''), 'ran')
  assert.deepEqual(engine.envWrites, ['cost'], 'only a switch of the model says that Feishu asked for it')
  assert.deepEqual(engine.ran, [{ command: 'cost', args: '' }])
  await host.abortTurn('t-1')
  assert.deepEqual(engine.aborted, [{ turnId: 't-1' }])
  engine.info = { transcriptPath: '/t', state: { status: 'waiting', waitingFor: 'dialog open' } }
  assert.deepEqual(await host.activity(), { status: 'waiting', waitingFor: 'dialog open' })
  assert.equal(await host.transcriptPath(), '/t')
  assert.equal(await host.sessionId(), 's-1')
  engine.failFacts = new Error('no session yet')
  assert.equal(await host.sessionId(), undefined, 'an id it cannot read is none')
  host.debug('a line')
  assert.deepEqual(engine.logs, ['feishu-cc: a line'])
  host.status('飞书：桥接程序异常')
  assert.deepEqual([engine.statuses, engine.mark], [['飞书：桥接程序异常'], null])
  host.status('飞书已接管', true)
  assert.deepEqual(engine.statuses, ['飞书：桥接程序异常', undefined], 'the warning goes')
  assert.deepEqual(engine.mark, { text: '飞书已接管', takenOver: true })
  let fired = false
  host.after(5, () => {
    fired = true
  })
  await engine.clock.advance(5)
  assert.equal(fired, true)
  assert.ok(Math.abs(host.now() - Date.now()) < 1000)
})

test("the host keeps what it is given in $.state, under the mod's own key, and reads it back", async () => {
  const engine = new FakeEngine()
  const host = hostOf(engine.$)
  assert.equal(await host.kept(), undefined)
  const kept = { sessionId: 's-1', pid: 4242, usedAt: 1_700_000_000_000, useSeq: 3, loadSeq: 1_700_000_000_000 }
  await host.keep(kept)
  assert.deepEqual(await host.kept(), kept)
  assert.deepEqual(engine.keptWrites, [kept])
  const ref = { plugin: 'feishu-cc', key: 'kept' }
  assert.deepEqual(engine.stateRefs, [ref, ref, ref])
})

test('the process start comes from Claude Code’s record of it, or else from ps; a load with no prompt id is a use', async () => {
  const near = await wired(CONFIG, (e) => {
    e.record = JSON.stringify({ startedAt: LOAD.loadedAt - 20 })
  })
  const opened = registrationOf(near.engine)
  assert.deepEqual([opened?.fresh, opened?.useSeq], [true, 1], 'no prompt yet on the session: it entered it')
  const turnedOn = await wired(CONFIG, (e) => {
    e.record = JSON.stringify({ startedAt: LOAD.loadedAt - 20 })
    e.info = { ...e.info, promptId: 'p-reload' }
  })
  assert.equal(registrationOf(turnedOn.engine)?.fresh, false, 'loaded by a command, however soon after the start')
  const fromPs = await wired(CONFIG, (e) => {
    e.record = undefined
    e.etime = '  01:00:00\n'
    e.info = { ...e.info, promptId: 'p-reload' }
  })
  const late = registrationOf(fromPs.engine)
  const hourAgo = Date.now() - 3_600_000
  assert.equal(late?.fresh, false)
  assert.ok(Math.abs(late.usedAt - hourAgo) < 5000, 'ps says it started an hour ago')
  const unreadable = await wired(CONFIG, (e) => {
    e.record = '{not json'
    e.info = { ...e.info, promptId: 'p-reload' }
  })
  assert.deepEqual(
    [registrationOf(unreadable.engine)?.usedAt, registrationOf(unreadable.engine)?.fresh],
    [0, false],
    'with no start, a load is no use, and the process counts as opened at no time at all',
  )
})

test('a /feishu that cannot be added leaves no instance running: nothing registers, polls or runs', async () => {
  const { engine, on } = await wired(CONFIG, (e) => {
    e.failRegister = new Error('the name "feishu" is taken')
  })
  await engine.clock.advance(60_000)
  assert.deepEqual(engine.statuses, [`${STATUS.startFailed}：the name "feishu" is taken`])
  assert.deepEqual(on.events, ['session.start'])
  assert.deepEqual(engine.bridge.seen, [])
})

test('a subagent’s step streams through untouched, and none of its text is sent', async () => {
  const { engine, on } = await wired(CONFIG, (e) => {
    e.bridge.takeover = true
  })
  const chunks: TurnStepChunk[] = [{ kind: 'text', index: 0, text: 'a subagent works on it' }]
  const passed: TurnStepChunk[] = []
  for await (const chunk of on.turnStep?.(engine.$, { turnId: 't-1', agentId: 'a-1' }, streamNext(chunks)) ?? []) {
    passed.push(chunk)
  }
  await engine.clock.advance(1000)
  assert.deepEqual(passed, chunks)
  assert.deepEqual(engine.bridge.events(), [])
})

test('session.start wires the mod once, however often it comes', async () => {
  const { engine, on } = await wired(CONFIG)
  const hooked = on.events.length
  await on.sessionStart?.(
    engine.$,
    START,
    next((e) => ({ cwd: e.cwd })),
  )
  await engine.clock.advance(0)
  assert.equal(on.events.length, hooked)
  assert.equal(engine.bridge.of('register').length, 1)
})

const QUESTIONS = [
  {
    question: '用哪个颜色？',
    header: '颜色',
    multiSelect: false,
    options: [{ label: '红', description: '暖' }, { label: '蓝' }],
  },
]
const ASKED = {
  kind: 'choice',
  questions: [
    {
      question: '用哪个颜色？',
      header: '颜色',
      multiSelect: false,
      options: [
        { label: '红', description: '暖' },
        { label: '蓝', description: '' },
      ],
    },
  ],
}
const REFUSED: ToolCallResult = { result: 'The user does not want to proceed', isError: true }

/** The tool's call as Claude Code raises it: what the hook answers, and `terminal`, which settles the dialog there. */
async function calls(world: Awaited<ReturnType<typeof wired>>, tool: string, input: Record<string, unknown>) {
  const dialog = Promise.withResolvers<ToolCallResult>()
  const passedOn: ToolCallInput[] = []
  const passOn = Object.assign(
    (e: ToolCallInput) => {
      passedOn.push(e)
      return dialog.promise
    },
    { budget: { ms: 1000, remainingMs: 1000 } },
  )
  const call = { tool, tool_use_id: 'toolu_1', ...input }
  const answer = Promise.resolve(world.on.toolCalls.get(tool)?.(world.engine.$, call, passOn))
  await world.engine.clock.advance(0)
  assert.deepEqual(passedOn, [call], 'the terminal shows its dialog at once')
  return { answer, terminal: dialog }
}

test('a choice answered in Feishu is the tool’s result, while the terminal’s dialog is still open', async () => {
  const world = await wired(CONFIG)
  const { bridge, clock } = world.engine
  const { answer } = await calls(world, 'AskUserQuestion', { questions: QUESTIONS })
  assert.deepEqual(bridge.of('ask'), [{ path: 'ask', sessionId: 's-1', questionId: 'toolu_1', body: { asked: ASKED } }])
  bridge.answerAsk({ kind: 'waiting' })
  await clock.advance(1000)
  assert.equal(bridge.of('ask').length, 2, 'asked again, no sooner than a second after')
  bridge.answerAsk({ kind: 'answers', answers: { '用哪个颜色？': '蓝' } })
  assert.deepEqual(await answer, { result: { questions: QUESTIONS, answers: { '用哪个颜色？': '蓝' } } })
  await clock.advance(60_000)
  assert.deepEqual([bridge.of('ask').length, bridge.of('settled').length], [2, 0])
})

test('a choice answered in the terminal stands, and the bridge is told what; one dismissed there is told as cancelled', async () => {
  const world = await wired(CONFIG)
  const { bridge, clock } = world.engine
  const first = await calls(world, 'AskUserQuestion', { questions: QUESTIONS })
  const picked = { result: { questions: QUESTIONS, answers: { '用哪个颜色？': '红' } } }
  first.terminal.resolve(picked)
  assert.deepEqual(await first.answer, picked)
  await clock.advance(0)
  assert.deepEqual(bridge.of('settled').at(-1)?.body, {
    outcome: { kind: 'answered', answers: { '用哪个颜色？': '红' } },
  })
  bridge.answerAsk({ kind: 'answers', answers: { '用哪个颜色？': '蓝' } })
  const second = await calls(world, 'AskUserQuestion', { questions: QUESTIONS })
  second.terminal.resolve(REFUSED)
  assert.deepEqual(await second.answer, REFUSED)
  await clock.advance(0)
  assert.deepEqual(bridge.of('settled').at(-1)?.body, { outcome: { kind: 'cancelled' } })
})

test('with no bridge the terminal’s dialog stands; the question is asked, and its end told, once the bridge is back', async () => {
  const world = await wired(CONFIG)
  const { bridge, clock } = world.engine
  bridge.down = true
  const { answer, terminal } = await calls(world, 'AskUserQuestion', { questions: QUESTIONS })
  await clock.advance(40_000)
  bridge.down = false
  await clock.advance(5000)
  assert.equal(bridge.of('ask').length, 1)
  bridge.down = true
  terminal.resolve(REFUSED)
  assert.deepEqual(await answer, REFUSED)
  await clock.advance(20_000)
  bridge.down = false
  await clock.advance(5000)
  assert.equal(bridge.of('settled').length, 1)
})

test('a question the bridge passes on is left to the terminal; one that cannot be read, or a subagent’s, is never asked', async () => {
  const world = await wired(CONFIG)
  const { bridge, clock } = world.engine
  const passed = await calls(world, 'AskUserQuestion', { questions: QUESTIONS })
  bridge.answerAsk({ kind: 'pass' })
  await clock.advance(60_000)
  assert.equal(bridge.of('ask').length, 1)
  passed.terminal.resolve(REFUSED)
  assert.deepEqual(await passed.answer, REFUSED)
  for (const input of [{}, { questions: [{ options: [] }] }, { questions: QUESTIONS, agentId: 'a-1' }]) {
    const { answer, terminal } = await calls(world, 'AskUserQuestion', input)
    terminal.resolve(REFUSED)
    assert.deepEqual(await answer, REFUSED)
  }
  assert.equal(bridge.of('ask').length, 1)
})

test('a plan approved in Feishu is the tool’s result, and what to change of it refuses it; the plan is read from the call or its file', async () => {
  const world = await wired(CONFIG)
  const { bridge } = world.engine
  const approved = await calls(world, 'ExitPlanMode', { plan: '# 计划' })
  assert.deepEqual(bridge.of('ask').at(-1)?.body, { asked: { kind: 'plan', plan: '# 计划' } })
  bridge.answerAsk({ kind: 'approve' })
  assert.deepEqual(await approved.answer, { result: { plan: '# 计划', isAgent: false } })
  world.engine.files.set('/plans/a.md', '# 文件里的计划')
  const revised = await calls(world, 'ExitPlanMode', { planFilePath: '/plans/a.md' })
  assert.deepEqual(bridge.of('ask').at(-1)?.body, { asked: { kind: 'plan', plan: '# 文件里的计划' } })
  bridge.answerAsk({ kind: 'revise', text: '先写测试' })
  assert.deepEqual(await revised.answer, { deny: '先写测试' })
  for (const input of [{ planFilePath: '/plans/gone.md' }, {}]) {
    const unread = await calls(world, 'ExitPlanMode', input)
    assert.deepEqual(bridge.of('ask').at(-1)?.body, { asked: { kind: 'plan' } })
    bridge.answerAsk({ kind: 'approve' })
    assert.deepEqual(await unread.answer, { result: { plan: null, isAgent: false } })
  }
})

test('a plan approved in the terminal is told with the mode it went on in; a dialog that failed is told as cancelled', async () => {
  const world = await wired(CONFIG)
  const { bridge, clock } = world.engine
  for (const mode of ['auto', undefined]) {
    world.engine.mode = mode
    const { answer, terminal } = await calls(world, 'ExitPlanMode', { plan: 'p' })
    terminal.resolve({ result: { plan: 'p', isAgent: false } })
    await answer
    await clock.advance(0)
    assert.deepEqual(bridge.of('settled').at(-1)?.body.outcome, {
      kind: 'approved',
      ...(mode === undefined ? {} : { mode }),
    })
  }
  const failed = await calls(world, 'ExitPlanMode', { plan: 'p' })
  failed.terminal.reject(new Error('aborted'))
  await assert.rejects(failed.answer, /aborted/)
  await clock.advance(0)
  assert.deepEqual(bridge.of('settled').at(-1)?.body.outcome, { kind: 'cancelled' })
})

test('a switch of the model sent from Feishu says so while it runs, and no longer, even when it fails', async () => {
  const engine = new FakeEngine()
  const host = hostOf(engine.$)
  await host.runCommand('model', 'opus')
  const during = [['FEISHU_CC_MODEL_SWITCH', '1'], 'model', ['FEISHU_CC_MODEL_SWITCH', undefined]]
  assert.deepEqual(engine.envWrites, during)
  await assert.rejects(host.runCommand('model', 'nope'), /no such model/)
  assert.deepEqual(engine.envWrites, [...during, ...during])
})

test('an environment that cannot be set stops neither the command nor the mod', async () => {
  const engine = new FakeEngine()
  const env = { set: () => Promise.reject(new Error('not here')) }
  assert.equal(await hostOf({ ...engine.$, env }).runCommand('model', 'opus'), 'ran')
  assert.match(engine.logs.join(), /FEISHU_CC_MODEL_SWITCH was not set/)
  const started = await wired(CONFIG, (own) => Object.assign(own.$, { env }))
  assert.notEqual(registrationOf(started.engine), undefined, 'the mod takes part in the session')
})

test('the command of hooks.json allows a switch of the model only while Feishu asked for it', () => {
  const file = readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8')
  const { hooks } = JSON.parse(file) as { hooks: { PreModelSwitch: [{ hooks: [{ command: string }] }] } }
  const [{ command }] = hooks.PreModelSwitch[0].hooks
  const said = (value: string | undefined): string =>
    execFileSync('/bin/sh', ['-c', command], {
      env: value === undefined ? {} : { FEISHU_CC_MODEL_SWITCH: value },
      encoding: 'utf8',
    }).trim()
  assert.deepEqual(JSON.parse(said('1')), {
    hookSpecificOutput: { hookEventName: 'PreModelSwitch', permissionDecision: 'allow' },
  })
  assert.equal(said(undefined), '', 'one typed in the terminal is asked about')
  assert.equal(said(''), '')
})

test('the figures name the models of the settings menu, and go without them when it cannot say', async () => {
  const engine = new FakeEngine()
  engine.usage = { context: { window: 200_000 }, rateLimits: [], startedAt: 1 }
  engine.config = [{ key: 'theme' }, { key: 'model', options: ['default', 'opus'] }]
  assert.deepEqual((await hostOf(engine.$).measured())?.models, ['default', 'opus'])
  engine.config = undefined
  const without = await hostOf(engine.$).measured()
  assert.equal(without?.model, 'claude-opus-5-6')
  assert.equal(without.models, undefined)
})
