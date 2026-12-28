// The part of Claude Code's mod API this package uses, declared by hand so that the package type-checks on a machine
// without Claude Code. Compared type by type with the declarations Claude Code 2.1.337 writes, it is a subset in two
// ways only: it leaves out the members hooks/, src/, e2e/driver/ and e2e/catcher/ do not use, and the input and option fields they
// do not read or pass. Every union and every value type here is as Claude Code declares it, never wider, so that a value this file
// accepts Claude Code accepts too. `npm run check` compiles those folders against the full declarations of the local
// Claude Code too, when npm run types has written them (tsconfig.claude-code.json); it shows the code agrees with them,
// not this file.

declare module 'claude-code' {
  // --- the hooks module --------------------------------------------------------------------------------------------

  /** `export const register: Register`: `on` registers hooks; it also works while a session.start hook runs. */
  export type Register = (on: On, options: PluginOptions) => unknown

  export type PluginOptions = Readonly<Record<string, unknown>>

  export interface On {
    <N extends keyof Hooks>(event: N, hook: Hooks[N]): Registration<Hooks[N]>
    (event: 'command.run', matcher: { readonly command: string }, hook: CommandRunHook): Registration<CommandRunHook>
    (
      event: 'ui.render',
      matcher: { readonly component: 'StatusLine' },
      hook: Hook<RenderInput<'StatusLine'>, RenderElement>,
    ): Registration<Hook<RenderInput<'StatusLine'>, RenderElement>>
    (event: 'tool.call', matcher: { readonly tool: string }, hook: ToolCallHook): Registration<ToolCallHook>
  }

  /** `.catch(handler)` answers in the hook's place when it throws or runs out of time. */
  export interface Registration<F> {
    readonly catch: (handler: CatchHandler<F>) => void
  }

  /** The hook run afresh in the failed one's place; `next` also says why it failed and whether it had called `next`. */
  export type CatchHandler<F> = F extends ($: infer D, e: infer E, next: infer N) => infer R
    ? [R] extends [AsyncGenerator<unknown, unknown, unknown>]
      ? ($: D, e: E, next: N & Caught) => R
      : ($: D, e: E, next: N & Caught) => R | undefined | Promise<Awaited<R> | undefined>
    : never

  export interface Caught {
    readonly error: HookFailure
    readonly called: boolean
  }

  export interface HookFailure {
    readonly kind: 'throw' | 'timeout'
    readonly message?: string
  }

  /** What a hook passes the event on with; `budget` is the time the hook has left. */
  export interface Next<E, R> {
    (e: E): Promise<R>
    readonly budget: { readonly ms: number; readonly remainingMs: number }
  }

  export type Hook<E, R> = ($: EngineInterface, e: E, next: Next<E, R>) => R | Promise<R>

  export interface HookStream<C, R> extends AsyncGenerator<C, R> {
    readonly result: Promise<R>
  }

  export interface StreamNext<E, C, R> {
    (e: E): HookStream<C, R>
    readonly budget: { readonly ms: number; readonly remainingMs: number }
  }

  export interface Hooks {
    'session.start': Hook<SessionStartInput, SessionStartResult>
    'session.state': Hook<SessionState, SessionStateResult>
    'session.end': Hook<SessionEndInput, SessionEndResult>
    'session.load': Hook<SessionLoadInput, SessionLoadResult>
    'session.measure': Hook<SessionMeasureInput, SessionMeasureResult>
    'prompt.submit': Hook<PromptSubmitInput, PromptSubmitResult>
    'turn.start': Hook<TurnStartInput, TurnStartResult>
    'turn.step': (
      $: EngineInterface,
      e: TurnStepInput,
      next: StreamNext<TurnStepInput, TurnStepChunk, TurnStepResult>,
    ) => AsyncGenerator<TurnStepChunk, TurnStepResult | undefined>
    'turn.complete': Hook<TurnCompleteInput, TurnCompleteResult>
    'command.run': Hook<CommandRunInput, CommandRunResult>
  }

  /** What a drawing is asked for: the person's status line under the prompt, the only one this package draws in. */
  export interface RenderInput<C extends 'StatusLine'> {
    readonly component: C
    readonly props: {
      /** The output of the person's `statusLine` command, colours and all; null without one. */
      readonly text: string | null
      /** The rows an answer is cut at. */
      readonly maxRows: number
    }
  }
  /** What a drawing came to: made by Claude Code, and only handed on here. */
  export interface RenderElement {
    readonly type: unknown
  }

  export type CommandRunHook = ($: EngineInterface, e: CommandRunInput) => CommandRunResult | Promise<CommandRunResult>

  export type ToolCallHook = Hook<ToolCallInput, ToolCallResult>

  /** A tool call: the tool, the call's id, `agentId` in a subagent, and the tool's own arguments beside them. */
  export interface ToolCallInput {
    readonly tool: string
    readonly tool_use_id: string
    readonly agentId?: string
    readonly [argument: string]: unknown
  }
  /** Refused, or the tool's output; `isError` marks one that reports an error, a refusal by the person included. */
  export type ToolCallResult =
    | { readonly deny: string; readonly result?: undefined; readonly isError?: undefined }
    | { readonly result: unknown; readonly deny?: undefined; readonly isError?: boolean }

  // --- events ------------------------------------------------------------------------------------------------------

  export type RenderSurface = 'terminal' | 'desktop' | 'mobile' | 'vscode'

  export interface SessionStartInput {
    readonly cwd: string
    readonly surface: RenderSurface | null
    readonly isInteractive: boolean
  }
  export interface SessionStartResult {
    readonly cwd: string
  }

  export interface SessionState {
    readonly status: 'busy' | 'waiting' | 'idle'
    readonly waitingFor?:
      | 'permission prompt'
      | 'input needed'
      | 'dialog open'
      | 'goal proposal'
      | 'sandbox request'
      | 'worker request'
  }
  export interface SessionStateResult {
    readonly status: SessionState['status']
  }

  export type SessionEndReason = 'clear' | 'resume' | 'logout' | 'prompt_input_exit' | 'other' | 'unload'
  export interface SessionEndInput {
    readonly reason: SessionEndReason
    readonly sessionId: string
  }
  export interface SessionEndResult {
    readonly sessionId: string
  }

  export interface SessionLoadInput {
    readonly id?: string
  }
  export type SessionLoadResult =
    | { readonly id: string; readonly skip?: undefined }
    | { readonly skip: string; readonly id?: undefined }

  export type UsageUnit = 'context' | 'rateLimits' | 'cost' | 'promptCache'
  /** The engine measured the session, and `changed` moved; its figures are `$.session.usage()`'s, left out here. */
  export interface SessionMeasureInput {
    readonly changed: UsageUnit[]
  }
  export interface SessionMeasureResult {
    readonly changed: UsageUnit[]
  }

  /** Where a prompt or a command came from; `composer` is the person's own gesture at the terminal. */
  export type PromptOrigin =
    | {
        readonly kind:
          | 'composer'
          | 'bridge'
          | 'sdk'
          | 'task-notification'
          | 'scheduled-trigger'
          | 'peer'
          | 'peer-send-message'
          | 'projects-relay'
          | 'coordinator'
          | 'observer'
          | 'observer-activity'
          | 'auto-continuation'
          | 'unclassified'
          | 'slack-ping'
      }
    | { readonly kind: 'channel'; readonly server: string }
    | { readonly kind: 'plugin'; readonly name: string; readonly asUser?: true }
  export interface PromptSubmitInput {
    readonly text: string
    readonly origin: PromptOrigin
    /** Set when the prompt is delivered into a running turn. */
    readonly turnId?: string
  }
  export type PromptSubmitResult =
    | { readonly text: string; readonly origin?: PromptOrigin; readonly drop?: undefined }
    | { readonly drop: string; readonly text?: undefined }

  export interface TurnStartInput {
    readonly text: string
    readonly turnId: string
    /** Absent on the main loop; a subagent's turn carries its id. */
    readonly agentId?: string
  }
  export interface TurnStartResult {
    readonly turnId: string
  }

  export interface TurnStepInput {
    readonly turnId: string
    readonly agentId?: string
  }
  /** `text` is the answer; a `thinking` chunk carries text too, the model's reasoning. */
  export type TurnStepChunk =
    | { readonly kind: 'text' | 'thinking'; readonly index: number; readonly text: string; readonly ref?: number }
    | {
        readonly kind: 'tool'
        readonly index: number
        readonly id: string
        readonly name: string
        readonly ref?: number
      }
    | { readonly kind: 'input'; readonly index: number; readonly json: string; readonly ref?: number }
    | {
        readonly kind: 'stop'
        readonly stopReason: TurnStopReason
        readonly usage: TurnUsage | null
        readonly ref?: number
      }
    | { readonly kind: 'engine'; readonly ref: number }
  export type TurnStopReason =
    | 'end_turn'
    | 'max_tokens'
    | 'stop_sequence'
    | 'tool_use'
    | 'pause_turn'
    | 'compaction'
    | 'refusal'
    | 'model_context_window_exceeded'
    | null
  export interface TurnUsage {
    readonly input_tokens: number
    readonly output_tokens: number
    readonly cache_read_input_tokens: number
    readonly cache_creation_input_tokens: number
    readonly ephemeral_5m_input_tokens?: number
    readonly ephemeral_1h_input_tokens?: number
    readonly model: string
  }
  export interface TurnStepResult {
    readonly turnId: string
    readonly index: number
    readonly answer: string
    readonly toolUses: readonly { readonly name: string; readonly input: unknown }[]
    readonly serverToolUses?: readonly {
      readonly id: string
      readonly name: string
      readonly input: unknown
      readonly startedAt: number
    }[]
    readonly stopReason: TurnStopReason
    readonly usage: TurnUsage | null
  }

  export type TurnCompleteReason = 'answer' | 'aborted' | 'refusal' | 'error'
  export interface TurnCompleteInput {
    readonly turnId: string
    readonly agentId?: string
    readonly reason: TurnCompleteReason
  }
  export interface TurnCompleteResult {
    readonly text: string
    readonly usage?: TurnUsage
    readonly by?: readonly string[]
  }

  export interface CommandRunInput {
    readonly command: string
    readonly args: string
    /** `composer` when the person typed the command (measured). */
    readonly origin: PromptOrigin
    readonly presentation: { readonly isFullscreen: boolean; readonly columns: number; readonly isColorless?: true }
  }
  export interface CommandRunResult {
    readonly text?: string
    readonly isTextDisplayOnly?: true
    /** What the model reads after the command, and the person does not see. */
    readonly context?: readonly string[]
  }

  // --- the engine's calls ------------------------------------------------------------------------------------------

  export interface Timer {
    readonly cancel: () => void
  }

  export interface SessionInfo {
    readonly transcriptPath: string
    readonly promptId?: string
    readonly state?: SessionState
  }

  export interface SessionUsage {
    /** When the session was first launched, or last cleared. */
    readonly startedAt: number
    readonly context: { readonly tokens?: number; readonly window: number; readonly percent?: number }
    readonly rateLimits: SessionRateLimit[]
    readonly cost?: { readonly usd: number }
  }
  export interface SessionRateLimit {
    readonly kind: string
    readonly percentUsed: number
    readonly resetsAt?: string
  }

  export interface SessionVersion {
    readonly version: string
  }

  export interface ProcessRunResult {
    readonly exitCode: number
    readonly stdout: string
    readonly stderr: string
  }

  export interface HttpInit {
    readonly method?: string
    readonly headers?: Record<string, string>
    readonly body?: string
    readonly socketPath?: string
    readonly timeoutMs?: number
  }
  export interface HttpResponse {
    readonly status: number
    readonly text: string
  }

  export interface CommandSpec {
    readonly name: string
    readonly description: string
    readonly argumentHint?: string
    readonly immediate?: true
  }

  /** A row of the settings menu; `options`, the values a choice takes. */
  export interface ConfigRow {
    readonly key: string
    readonly options?: readonly string[]
  }

  export interface FsEntry {
    readonly name: string
  }

  /**
   * The named values plugins keep in the session (`$.state`), by plugin name then key, for declaration merging: the
   * mod declares its own in types/contract.d.ts. Claude Code's own values stand under `engine`, which this package
   * never reads.
   */
  export interface PluginState {
    readonly engine: Readonly<Record<string, unknown>>
  }

  export interface StateRead<T> {
    readonly value: T | undefined
    readonly version: number
  }

  export interface StateSetResult {
    readonly isSet: boolean
    readonly version: number
  }

  export interface EngineInterface {
    readonly clock: {
      readonly now: () => Promise<number>
      readonly sleep: (ms: number) => Promise<void>
      readonly after: (ms: number, fn: () => void) => Timer
      readonly every: (ms: number, fn: () => void) => Timer
    }
    readonly ui: {
      readonly status: (text: string | undefined) => void
      readonly log: (text: string, options?: { readonly to?: 'transcript' | 'debug' }) => void
    }
    readonly session: {
      readonly id: () => Promise<string>
      readonly info: () => Promise<SessionInfo>
      readonly model: () => Promise<string>
      readonly usage: () => Promise<SessionUsage>
      readonly version: () => Promise<SessionVersion>
    }
    readonly process: {
      readonly hookEnv: () => Promise<Record<string, string>>
      readonly run: (argv: readonly string[], init?: { readonly timeoutMs?: number }) => Promise<ProcessRunResult>
    }
    readonly prompt: {
      readonly submit: (input: {
        readonly text: string
        readonly asUser?: true
        readonly wait?: boolean
      }) => Promise<PromptSubmitResult>
    }
    readonly command: {
      readonly run: (input: { readonly command: string; readonly args?: string }) => Promise<CommandRunResult>
      readonly register: (spec: CommandSpec) => Promise<{ readonly command: string }>
    }
    /** The settings menu's rows (`/config`). */
    readonly config: {
      readonly list: () => Promise<readonly ConfigRow[]>
    }
    /** This process's environment, which its hook commands inherit. */
    readonly env: {
      readonly set: (name: string, value: string | undefined) => Promise<unknown>
    }
    readonly turn: {
      readonly abort: (input: { readonly turnId: string }) => Promise<void>
    }
    readonly http: {
      readonly fetch: (url: string, init?: HttpInit) => Promise<HttpResponse>
    }
    readonly state: {
      readonly get: <P extends keyof PluginState, K extends keyof PluginState[P]>(ref: {
        readonly plugin: P
        readonly key: K
      }) => Promise<StateRead<PluginState[P][K]>>
      readonly set: <P extends keyof PluginState, K extends keyof PluginState[P]>(
        ref: { readonly plugin: P; readonly key: K },
        value: PluginState[P][K],
      ) => Promise<StateSetResult>
    }
    readonly fs: {
      readonly exists: (path: string) => Promise<boolean>
      readonly read: (path: string) => Promise<string>
      readonly write: (path: string, text: string) => Promise<void>
      readonly remove: (path: string) => Promise<void>
      readonly list: (path?: string) => Promise<FsEntry[]>
    }
  }
}
