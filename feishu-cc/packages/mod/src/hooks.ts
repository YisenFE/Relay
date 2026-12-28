// The hooks Claude Code calls, adapted to the instance: `$` becomes the Host and Transport src/ is written against, and
// each hook hands its event on to the instance and passes the event on untouched. hooks/register.ts is this module
// with the install configuration and this load's identity filled in. Two hooks wait on the bridge: session.end, for
// the report of the end within SESSION_END_WAIT_MS, and the /feishu command, for the bridge's line (one call of at most
// CALL_TIMEOUT_MS, after a hello and a registration of as long each when it takes the session back). session.start and
// turn.start wait only on Claude Code, for what they read of the session. The two tools that ask the person something
// wait for the person, in the terminal or in Feishu, whichever answers first (questions.ts).

import type {
  CommandRunInput,
  CommandRunResult,
  EngineInterface,
  On,
  PromptSubmitInput,
  PromptSubmitResult,
  RenderElement,
  RenderInput,
  SessionEndInput,
  SessionEndResult,
  SessionLoadInput,
  SessionLoadResult,
  SessionMeasureInput,
  SessionMeasureResult,
  SessionStartInput,
  SessionState,
  SessionStateResult,
  TurnCompleteInput,
  TurnCompleteResult,
  TurnStartInput,
  TurnStartResult,
  TurnStepChunk,
  TurnStepInput,
} from 'claude-code'
import { boot, type Facts, shouldActivate } from './boot.ts'
import type { Transport } from './client.ts'
import { activityOf, elapsedStart, printenvValue, recordedStart } from './environment.ts'
import type { InstallConfig } from './install.ts'
import type { Host, Measured, SubmitOutcome } from './host.ts'
import type { Instance } from './instance.ts'
import { messageOf } from './message.ts'
import type { Asked, ChoiceQuestion, Settled } from './protocol.ts'
import type { Answer } from './questions.ts'
import { COMMAND_NOTE, FEISHU_COMMAND, markedLine, STATUS } from './status.ts'

type StatusLineInput = RenderInput<'StatusLine'>

/** This load of the mod: module scope lives as long as it, and a reload or a new process makes a new one. */
export interface Load {
  readonly instanceId: string
  readonly loadedAt: number
}

/** How long session.end waits for its report at most; the bridge answers in milliseconds (measured). */
export const SESSION_END_WAIT_MS = 500

/**
 * What a hook passes its event on with, as far as the mod uses it: Claude Code's own `next` is more, and fits this.
 * Written out here so that the code reads the same against the full declarations (tsconfig.claude-code.json).
 */
interface PassOn<E, R> {
  (e: E): Promise<R>
  readonly budget: { readonly remainingMs: number }
}

/** The URL's host is never looked up: the request goes over the socket, and `.invalid` never resolves anywhere. */
export const BRIDGE_ORIGIN = 'http://feishu-cc.invalid'

/**
 * Registers the session.start hook. In an interactive terminal session it reads what the instance needs, decides
 * whether the mod takes part, and only then hooks the rest; the session waits for the hook, so no event comes before.
 * `on` is only ever called, or handed to a function of this module whose value is not kept: Claude Code's check of a
 * hooks module asks that.
 */
export function wire(on: On, config: InstallConfig | undefined, load: Load): void {
  const wiring: Wiring = { config, load, started: false }
  on('session.start', async ($, e, next) => {
    listen(on, await instanceFor(wiring, $, e))
    return next(e)
  })
}

/** This load of the mod: the first interactive terminal session it sees is the one it takes part in. */
interface Wiring {
  readonly config: InstallConfig | undefined
  readonly load: Load
  started: boolean
}

/** The instance for this session, if the mod takes part in it; a start that fails says so, and takes no part. */
async function instanceFor(wiring: Wiring, $: EngineInterface, e: SessionStartInput): Promise<Instance | undefined> {
  if (wiring.started || !shouldActivate(e)) return undefined
  wiring.started = true
  try {
    return await start(wiring, $, e.cwd)
  } catch (error) {
    $.ui.status(`${STATUS.startFailed}：${messageOf(error)}`)
    $.ui.log(`feishu-cc did not start: ${messageOf(error)}`, { to: 'debug' })
    return undefined
  }
}

/** The instance, not yet started: it starts only once the command is added and every hook is in place (listen). */
async function start({ config, load }: Wiring, $: EngineInterface, cwd: string): Promise<Instance | undefined> {
  const transport = (socketPath: string): Transport => transportOf($, socketPath)
  const instance = boot(hostOf($), config, transport, await factsOf($, cwd, load, config))
  if (instance === undefined) return undefined
  const { name, description, argumentHint } = FEISHU_COMMAND
  await $.command.register({ name, description, argumentHint, immediate: true })
  // A load that ended as it switched the model left it set.
  await switchAsked($, false)
  return instance
}

/**
 * Hooks the rest of the session, when the mod takes part in it. Each hook hands the event to the instance and passes it
 * on untouched. Claude Code's check of a hooks module wants `$` spelled out at each call, so the hooks that read the
 * session hand `$` to functions of this module, not to methods.
 */
function listen(on: On, instance: Instance | undefined): void {
  if (instance === undefined) return
  on('session.state', (_$, e, next) => sessionState(instance, e, next))
  // Should this hook fail after the prompt entered, what entered stands.
  on('prompt.submit', (_$, e, next) => promptSubmit(instance, e, next)).catch((_$, e, next) => next(e))
  on('turn.start', ($, e, next) => turnStart(instance, $, e, next))
  on('turn.step', async function* (_$, e, next) {
    const stream = next(e)
    for await (const chunk of stream) {
      chunkArrived(instance, e, chunk)
      yield chunk
    }
    return await stream.result
  })
  on('turn.complete', (_$, e, next) => turnComplete(instance, e, next))
  on('session.measure', (_$, e, next) => sessionMeasure(instance, e, next))
  on('session.end', ($, e, next) => sessionEnd(instance, $, e, next))
  // The swap goes on whatever this hook does: should it fail, the swap's own result stands.
  on('session.load', (_$, e, next) => sessionLoad(instance, e, next)).catch((_$, e, next) => next(e))
  // Only these two: a hook on every tool, even one that passes each call on, changes how Claude Code runs some of them.
  on('tool.call', { tool: 'AskUserQuestion' }, ($, e, next) => putToPerson(instance, $, e, () => next(e)))
  on('tool.call', { tool: 'ExitPlanMode' }, ($, e, next) => putToPerson(instance, $, e, () => next(e)))
  on('ui.render', { component: 'StatusLine' }, ($, e, next) => statusLineDrawn($, e, next))
  on('command.run', { command: FEISHU_COMMAND.name }, (_$, e) => feishu(instance, e))
  instance.start()
}

function sessionState(
  instance: Instance,
  e: SessionState,
  next: PassOn<SessionState, SessionStateResult>,
): Promise<SessionStateResult> {
  instance.activityChanged(activityOf(e))
  return next(e)
}

/** After the prompt entered: a refused one starts no turn. */
async function promptSubmit(
  instance: Instance,
  e: PromptSubmitInput,
  next: PassOn<PromptSubmitInput, PromptSubmitResult>,
): Promise<PromptSubmitResult> {
  const result = await next(e)
  // Awaited: in an old load whose reload began meanwhile, only what the hook awaits gets done (measured), and the use
  // must be kept for the new load to find.
  if (result.drop === undefined) await instance.promptSubmitted(e.origin)
  return result
}

/** The prompt the turn is on is read before the turn's first request, which waits for this hook. */
async function turnStart(
  instance: Instance,
  $: EngineInterface,
  e: TurnStartInput,
  next: PassOn<TurnStartInput, TurnStartResult>,
): Promise<TurnStartResult> {
  const promptId = e.agentId === undefined ? (await $.session.info()).promptId : undefined
  instance.turnStarted(e.turnId, e.agentId, promptId)
  return next(e)
}

/** Only answer text is the turn's text: a thinking chunk carries text too, and never leaves the session. */
function chunkArrived(instance: Instance, e: TurnStepInput, chunk: TurnStepChunk): void {
  if (chunk.kind === 'text') instance.textArrived(e.turnId, e.agentId, chunk.text)
}

function turnComplete(
  instance: Instance,
  e: TurnCompleteInput,
  next: PassOn<TurnCompleteInput, TurnCompleteResult>,
): Promise<TurnCompleteResult> {
  instance.turnCompleted(e.turnId, e.agentId, e.reason)
  return next(e)
}

function sessionMeasure(
  instance: Instance,
  e: SessionMeasureInput,
  next: PassOn<SessionMeasureInput, SessionMeasureResult>,
): Promise<SessionMeasureResult> {
  instance.measure()
  return next(e)
}

/** The one wait on the bridge, within the end's bound: on an exit the process is gone right after. */
async function sessionEnd(
  instance: Instance,
  $: EngineInterface,
  e: SessionEndInput,
  next: PassOn<SessionEndInput, SessionEndResult>,
): Promise<SessionEndResult> {
  const wait = Math.min(SESSION_END_WAIT_MS, next.budget.remainingMs / 2)
  await Promise.race([instance.sessionEnded(e.reason, e.sessionId), $.clock.sleep(wait)])
  return next(e)
}

async function sessionLoad(
  instance: Instance,
  e: SessionLoadInput,
  next: PassOn<SessionLoadInput, SessionLoadResult>,
): Promise<SessionLoadResult> {
  const result = await next(e)
  instance.sessionBound(result)
  return result
}

/** A call of a tool that asks the person something, as far as it is the same for each; the rest is read with `fieldOf`. */
interface AskingCall {
  readonly tool: string
  readonly tool_use_id: string
  readonly agentId?: string
}

/** What came of a call, as the mod reads it; what a hook answers in the tool's place is `Replaced`. */
interface CallResult {
  readonly deny?: string | undefined
  readonly isError?: boolean | undefined
  readonly result?: unknown
}

/** `never`: Claude Code checks the result against the tool's own schema as it takes it. */
type Replaced = { readonly deny: string } | { readonly result: never }

/**
 * A tool that asks the person something: the terminal shows its dialog at once, as ever, and the bridge is asked beside
 * it. An answer from Feishu is returned in the tool's place, which closes the dialog (measured). Failing, the hook is
 * skipped, and what `next` came to stands.
 */
async function putToPerson<R extends CallResult>(
  instance: Instance,
  $: EngineInterface,
  e: AskingCall,
  next: () => Promise<R>,
): Promise<R | Replaced> {
  const asked = e.agentId === undefined ? await askedBy($, e) : undefined
  if (asked === undefined) return next()
  const question = instance.ask(e.tool_use_id, asked)
  const terminal = next().then((result) => ({ result }))
  try {
    const first = await Promise.race([terminal, question.answer])
    if (!('kind' in first)) {
      question.settled(await settledBy($, asked, first.result))
      return first.result
    }
    return answeredWith(e, asked, first)
  } catch (error) {
    question.settled({ kind: 'cancelled' })
    throw error
  }
}

/** What the call asks the person; undefined when it cannot be read, which leaves it to the terminal. */
async function askedBy($: EngineInterface, e: AskingCall): Promise<Asked | undefined> {
  if (e.tool === 'ExitPlanMode') {
    const plan = await planOf($, e)
    return plan === undefined ? { kind: 'plan' } : { kind: 'plan', plan }
  }
  const questions = listOf(fieldOf(e, 'questions')).map(choiceOf)
  return questions.length === 0 || questions.some(({ question }) => question === '')
    ? undefined
    : { kind: 'choice', questions }
}

/** The plan in the call, or else in the file the call names. */
async function planOf($: EngineInterface, e: AskingCall): Promise<string | undefined> {
  const plan = fieldOf(e, 'plan')
  const planFilePath = fieldOf(e, 'planFilePath')
  if (typeof plan === 'string') return plan
  if (typeof planFilePath !== 'string') return undefined
  try {
    return await $.fs.read(planFilePath)
  } catch {
    return undefined
  }
}

function choiceOf(value: unknown): ChoiceQuestion {
  const options = listOf(fieldOf(value, 'options')).map((option) => ({
    label: textOf(fieldOf(option, 'label')),
    description: textOf(fieldOf(option, 'description')),
  }))
  return {
    question: textOf(fieldOf(value, 'question')),
    header: textOf(fieldOf(value, 'header')),
    multiSelect: fieldOf(value, 'multiSelect') === true,
    options: options.filter(({ label }) => label !== ''),
  }
}

/** What the tool answers in the terminal's place, for the person's answer in Feishu (measured, research §9.4). */
function answeredWith(e: AskingCall, asked: Asked, answer: Answer): Replaced {
  if (answer.kind === 'answers') return replaced({ questions: fieldOf(e, 'questions'), answers: answer.answers })
  if (answer.kind === 'revise') return { deny: answer.text }
  if (answer.kind === 'approve' && asked.kind === 'plan') return replaced({ plan: asked.plan ?? null, isAgent: false })
  throw new Error(`the bridge answered a ${asked.kind} with ${answer.kind}`)
}

function replaced(result: object): Replaced {
  return { result: result as never }
}

/** What the terminal made of it: the tool's own result, or an error for one the person refused or dismissed. */
async function settledBy($: EngineInterface, asked: Asked, result: CallResult): Promise<Settled> {
  if (result.deny !== undefined || result.isError === true) return { kind: 'cancelled' }
  if (asked.kind !== 'plan') return { kind: 'answered', answers: answersIn(result.result) }
  const mode = await modeOf($)
  return mode === undefined ? { kind: 'approved' } : { kind: 'approved', mode }
}

/** The permission mode, in Claude Code's own word; undefined when it does not say. */
async function modeOf($: EngineInterface): Promise<string | undefined> {
  const { value } = await $.state.get({ plugin: 'engine', key: 'mode' })
  return typeof value === 'string' ? value : undefined
}

function answersIn(result: unknown): Readonly<Record<string, string>> {
  const answers = fieldOf(result, 'answers')
  if (typeof answers !== 'object' || answers === null) return {}
  return Object.fromEntries(Object.entries(answers).map(([question, answer]) => [question, String(answer)]))
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function fieldOf(value: unknown, field: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, field) : undefined
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Typed by the person (origin `composer`, measured), it takes a session another process holds back first. */
async function feishu(instance: Instance, e: CommandRunInput): Promise<CommandRunResult> {
  const text = await instance.terminalCommand(e.args, e.origin.kind === 'composer')
  return { text, isTextDisplayOnly: true, context: [COMMAND_NOTE] }
}

/** The person's status line, with whether the session is taken over. */
async function statusLineDrawn(
  $: EngineInterface,
  e: StatusLineInput,
  next: PassOn<StatusLineInput, RenderElement>,
): Promise<RenderElement> {
  const { value } = await $.state.get(MARK)
  if (value === undefined || value === null) return next(e)
  const { text, maxRows } = e.props
  return next({ ...e, props: { ...e.props, text: markedLine(value, text, maxRows) } })
}

async function factsOf($: EngineInterface, cwd: string, load: Load, config: InstallConfig | undefined): Promise<Facts> {
  const [sessionId, info, hookEnv, version, jobDir, configDirEnv] = await Promise.all([
    $.session.id(),
    $.session.info(),
    $.process.hookEnv(),
    $.session.version(),
    printenv($, 'CLAUDE_JOB_DIR'),
    printenv($, 'CLAUDE_CONFIG_DIR'),
  ])
  return {
    ...load,
    sessionId,
    transcriptPath: info.transcriptPath,
    cwd,
    pid: hookEnv['CLAUDE_PID'],
    startedAt: config === undefined ? undefined : await startOf($, config.configDir, hookEnv['CLAUDE_PID']),
    // No prompt or command yet on the session in this process: this load came as the process entered it (measured:
    // after a start, --resume, the picker, a background start; a load by /reload-plugins finds that command's id).
    enteredNow: info.promptId === undefined,
    jobDir,
    configDirEnv,
    claudeVersion: version.version,
  }
}

/** The session the process is on now; undefined when Claude Code cannot say. */
async function sessionIdOf($: EngineInterface): Promise<string | undefined> {
  try {
    return await $.session.id()
  } catch {
    return undefined
  }
}

/**
 * Runs `/name args` sent from Feishu. Claude Code asks in the terminal whether to switch the model while the
 * conversation is cached, where nobody sent from Feishu can answer: this switch the person asked for by name, so the
 * mod's `PreModelSwitch` command (hooks/hooks.json) allows it, which it knows by FEISHU_CC_MODEL_SWITCH. One typed in
 * the terminal is asked about as ever (measured, 2.1.358).
 */
async function ranFromFeishu($: EngineInterface, name: string, args: string): Promise<string | undefined> {
  if (name !== 'model') return (await $.command.run({ command: name, args })).text
  await switchAsked($, true)
  try {
    return (await $.command.run({ command: name, args })).text
  } finally {
    await switchAsked($, false)
  }
}

/** Says to the `PreModelSwitch` command whether Feishu asked for the switch; one that cannot be said stops nothing. */
async function switchAsked($: EngineInterface, isAsked: boolean): Promise<void> {
  try {
    await $.env.set('FEISHU_CC_MODEL_SWITCH', isAsked ? '1' : undefined)
  } catch (error) {
    $.ui.log(`feishu-cc: FEISHU_CC_MODEL_SWITCH was not set: ${messageOf(error)}`, { to: 'debug' })
  }
}

/** The names `/model` takes, as Claude Code's settings menu lists them; undefined when it cannot say. */
async function modelsOf($: EngineInterface): Promise<readonly string[] | undefined> {
  try {
    return (await $.config.list()).find(({ key }) => key === 'model')?.options
  } catch {
    return undefined
  }
}

/** What Claude Code counts of the session (`$.session.usage()`, which asks nobody); undefined when it cannot say. */
async function measuredOf($: EngineInterface): Promise<Measured | undefined> {
  try {
    const [usage, model, mode, models] = await Promise.all([
      $.session.usage(),
      $.session.model(),
      modeOf($),
      modelsOf($),
    ])
    const { window, tokens, percent } = usage.context
    return {
      model,
      ...(mode === undefined ? {} : { mode }),
      context: { window, ...(tokens === undefined ? {} : { tokens }), ...(percent === undefined ? {} : { percent }) },
      rateLimits: usage.rateLimits,
      ...(usage.cost === undefined ? {} : { costUsd: usage.cost.usd }),
      startedAt: usage.startedAt,
      ...(models === undefined ? {} : { models: [...models] }),
    }
  } catch (error) {
    $.ui.log(`feishu-cc: the session's figures cannot be read: ${messageOf(error)}`, { to: 'debug' })
    return undefined
  }
}

/**
 * When the process started: Claude Code's record of it (`<config dir>/sessions/<pid>.json`, measured to be written as
 * the process starts and removed when it exits), or else what `ps` says, to the second.
 */
async function startOf($: EngineInterface, configDir: string, pid: string | undefined) {
  if (pid === undefined) return undefined
  const record = `${configDir}/sessions/${pid}.json`
  const recorded = (await $.fs.exists(record)) ? recordedStart(await $.fs.read(record)) : undefined
  if (recorded !== undefined) return recorded
  return elapsedStart((await $.process.run(['ps', '-o', 'etime=', '-p', pid])).stdout, Date.now())
}

/** The process environment, which `$.process.run` passes to its child (measured). */
async function printenv($: EngineInterface, name: string): Promise<string | undefined> {
  return printenvValue(await $.process.run(['printenv', name]))
}

export function hostOf($: EngineInterface): Host {
  return {
    after: (ms, fn) => {
      $.clock.after(ms, fn)
    },
    now: () => Date.now(),
    // Claude Code draws `$.ui.status` as a warning whatever it says: only what went wrong goes there.
    status: (text, takenOver, topicUrl) => {
      $.ui.status(takenOver === undefined ? text : undefined)
      const link = topicUrl === undefined ? {} : { topicUrl }
      const mark = takenOver === undefined ? null : { text, takenOver, ...link }
      $.state.set(MARK, mark).catch((error: unknown) => {
        $.ui.log(`feishu-cc: the status line stays as it was: ${messageOf(error)}`, { to: 'debug' })
      })
    },
    debug: (text) => {
      $.ui.log(`feishu-cc: ${text}`, { to: 'debug' })
    },
    activity: async () => activityOf((await $.session.info()).state),
    sessionId: () => sessionIdOf($),
    transcriptPath: async () => (await $.session.info()).transcriptPath,
    measured: () => measuredOf($),
    // `wait: false`, as the person's own Enter: in the running turn once the tool calls under way end, else at once.
    submit: async (text) => submitOutcome(await $.prompt.submit({ text: promptText(text), asUser: true, wait: false })),
    runCommand: (name, args) => ranFromFeishu($, name, args),
    abortTurn: (turnId) => $.turn.abort({ turnId }),
    kept: async () => (await $.state.get(KEPT)).value,
    keep: async (value) => {
      await $.state.set(KEPT, value)
    },
  }
}

/** Where the mod keeps its Kept; Claude Code wants the plugin and the key spelled out (types/contract.d.ts). */
const KEPT = { plugin: 'feishu-cc', key: 'kept' } as const

/** What the status line shows (status.ts `Mark`); drawn again by each write, as the drawing reads it. */
const MARK = { plugin: 'feishu-cc', key: 'mark' } as const

export function transportOf($: EngineInterface, socketPath: string): Transport {
  return async ({ path, body, headers, timeoutMs }) => {
    const answer = await $.http.fetch(`${BRIDGE_ORIGIN}${path}`, {
      method: 'POST',
      socketPath,
      headers,
      body,
      timeoutMs,
    })
    return { status: answer.status, text: answer.text }
  }
}

/**
 * `text` as Claude Code takes it for a prompt: it refuses one beginning with `/`, whatever follows (measured on 2.1.354
 * with a path), so the first word of such a text goes in backquotes.
 */
export function promptText(text: string): string {
  return text.replace(/^\s*(\/\S*)/, '`$1`')
}

function submitOutcome(result: PromptSubmitResult): SubmitOutcome {
  return result.drop === undefined ? { entered: true } : { entered: false, reason: result.drop }
}
