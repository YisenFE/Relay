// Public vocabulary of the kernel: typed handles (hooks, services, scope kinds), the plain-object
// plugin shape, the two handler contexts, and the one error type. No runtime state lives here but the set of errors that
// type has made.

// ---------------------------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------------------------

/** How a hook combines its handlers. Declared by the hook's owner, on the handle, once. */
export type Kind = 'notify' | 'parallel' | 'waterfall' | 'first' | 'collect'
/** What a handler error does to the call: 'throw' rejects the call, 'report' isolates and reports it. */
export type ErrorPolicy = 'report' | 'throw'
export interface CallOptions {
  readonly timeout?: number
  readonly signal?: AbortSignal
}

declare const phantom: unique symbol

/** A typed hook handle. Identity is `id` (a string), so handles from two module instances are equal. */
export interface Hook<K extends Kind = Kind, A extends unknown[] = any[], R = any, Keyed extends boolean = boolean> {
  readonly type: 'hook'
  readonly id: string
  readonly kind: K
  readonly keyed: Keyed
  readonly errors: ErrorPolicy
  /** Per-call options carried by a derived handle, see `with`. */
  readonly options?: CallOptions | undefined
  /** Same hook, with per-call options (timeout, AbortSignal): `ctx.call(h.with({ timeout: 50 }), ...)`. */
  with(options: CallOptions): Hook<K, A, R, Keyed>
  readonly [phantom]?: { args: A; result: R }
}
/** Any hook: every type parameter at its default (any kind, arguments and result, keyed or not). */
export type AnyHook = Hook

export type Awaitable<T> = T | Promise<T>
type Returned<K, R> = K extends 'waterfall'
  ? R | null | void
  : K extends 'first'
    ? R | null | void
    : K extends 'collect'
      ? R | void
      : void

/** The function a plugin supplies for a hook; the kernel appends the context as the last argument. */
export type Handler<H, C> =
  H extends Hook<infer K, infer A, infer R, any> ? (...args: [...A, ctx: C]) => Awaitable<Returned<K, R>> : never
/** Object form of a tap (Rollup's `{ order, handler }`). */
export interface TapObject<H, C> {
  readonly order?: 'pre' | 'post'
  readonly handler: Handler<H, C>
}
/** What a plugin writes for one hook: a handler, a tap object, or (keyed hooks) a record key -> either. */
/** A keyed hook is tapped with a record: `{ [key]: handler }`. */
export interface KeyedTaps<H, C> {
  readonly [key: string]: Handler<H, C> | TapObject<H, C>
}
export type TapValue<H, C> = H extends Hook<any, any, any, true> ? KeyedTaps<H, C> : Handler<H, C> | TapObject<H, C>
export type CallArgs<H> =
  H extends Hook<any, infer A, any, infer Keyed> ? (Keyed extends true ? [key: string, ...A] : A) : never
export type CallResult<H> =
  H extends Hook<infer K, any, infer R, any>
    ? K extends 'waterfall'
      ? R
      : K extends 'first'
        ? R | undefined
        : K extends 'collect'
          ? R[]
          : void
    : never

interface HookOptions {
  readonly errors?: ErrorPolicy
}
interface Keyed {
  readonly keyed: true
}
interface Unkeyed {
  readonly keyed?: false
}

const defaultPolicy = (kind: Kind): ErrorPolicy => (kind === 'waterfall' || kind === 'first' ? 'throw' : 'report')

function makeHook(kind: Kind, id: string, o: HookOptions & { keyed?: boolean } = {}): AnyHook {
  if (typeof id !== 'string' || id === '') throw new TypeError(`a ${kind} hook needs a non-empty string id`)
  const base = { type: 'hook' as const, id, kind, keyed: o.keyed === true, errors: o.errors ?? defaultPolicy(kind) }
  const derive = (options: CallOptions | undefined): AnyHook => ({
    ...base,
    options,
    with: (more) => derive({ ...options, ...more }),
  })
  return derive(undefined)
}

/**
 * Hook factories. The kind is fixed here, by the owner, and travels with the handle.
 * - notify:    handlers run in order; return ignored; errors reported (isolated).
 * - parallel:  handlers run concurrently; return ignored; errors reported (isolated).
 * - waterfall: each handler receives the previous value and may return a replacement; errors throw.
 * - first:     handlers run in order until one returns a value (not null/undefined); errors throw.
 * - collect:   handlers run concurrently; non-undefined returns are collected in order; errors reported.
 */
export const hook = {
  notify: ((id: string, o?: HookOptions & { keyed?: boolean }) => makeHook('notify', id, o)) as {
    <A extends unknown[] = []>(id: string, o: HookOptions & Keyed): Hook<'notify', A, void, true>
    <A extends unknown[] = []>(id: string, o?: HookOptions & Unkeyed): Hook<'notify', A, void, false>
  },
  parallel: ((id: string, o?: HookOptions & { keyed?: boolean }) => makeHook('parallel', id, o)) as {
    <A extends unknown[] = []>(id: string, o: HookOptions & Keyed): Hook<'parallel', A, void, true>
    <A extends unknown[] = []>(id: string, o?: HookOptions & Unkeyed): Hook<'parallel', A, void, false>
  },
  waterfall: ((id: string, o?: HookOptions & { keyed?: boolean }) => makeHook('waterfall', id, o)) as {
    <T, E extends unknown[] = []>(
      id: string,
      o: HookOptions & Keyed,
    ): Hook<'waterfall', [value: T, ...extra: E], T, true>
    <T, E extends unknown[] = []>(
      id: string,
      o?: HookOptions & Unkeyed,
    ): Hook<'waterfall', [value: T, ...extra: E], T, false>
  },
  first: ((id: string, o?: HookOptions & { keyed?: boolean }) => makeHook('first', id, o)) as {
    <A extends unknown[], R>(id: string, o: HookOptions & Keyed): Hook<'first', A, R, true>
    <A extends unknown[], R>(id: string, o?: HookOptions & Unkeyed): Hook<'first', A, R, false>
  },
  collect: ((id: string, o?: HookOptions & { keyed?: boolean }) => makeHook('collect', id, o)) as {
    <A extends unknown[], R>(id: string, o: HookOptions & Keyed): Hook<'collect', A, R, true>
    <A extends unknown[], R>(id: string, o?: HookOptions & Unkeyed): Hook<'collect', A, R, false>
  },
}

// ---------------------------------------------------------------------------------------------
// Services, scope kinds, taps on published hooks
// ---------------------------------------------------------------------------------------------

type Methods<T> = { [K in keyof T]: (...args: any[]) => unknown }

/**
 * A service contract: an id plus the complete method list. Consumers get a facade with exactly these
 * methods, each forwarding to whichever provider is live at the moment of the call.
 */
export interface Service<T = any> {
  readonly type: 'service'
  readonly id: string
  readonly methods: readonly string[]
  readonly [phantom]?: { value: T }
}
/** `service<KV>('kv', { get: true, set: true })`: the method map must name every method of T. */
export const service = <T extends Methods<T>>(id: string, methods: { readonly [K in keyof T]-?: true }): Service<T> => {
  if (typeof id !== 'string' || id === '') throw new TypeError('a service needs a non-empty string id')
  return Object.freeze({ type: 'service' as const, id, methods: Object.freeze(Object.keys(methods).sort()) })
}

/** An implementation of a service, placed in a fragment: `provides: [provide(kv, impl)]`. */
export interface Binding<T = any> {
  readonly type: 'binding'
  readonly service: Service<T>
  readonly impl: T
}
export const provide = <T>(s: Service<T>, impl: T): Binding<T> => ({ type: 'binding', service: s, impl })

export interface ScopeKind<D = any> {
  readonly type: 'scope'
  readonly id: string
  readonly parent?: ScopeKind | undefined
  readonly [phantom]?: { data: D }
}
export const scope = <D>(id: string, o: { parent?: ScopeKind } = {}): ScopeKind<D> => ({
  type: 'scope',
  id,
  parent: o.parent,
})

/**
 * A tap on a plugin-published hook, addressed by handle (host hooks are tapped by key). Written only as
 * `taps: (tap) => [tap(h, fn)]`: the kernel passes `tap` in, typed with the plugin's own strict ctx, so
 * `ctx.call`/`ctx.use` in these handlers are checked like everywhere else. The kernel calls a plugin
 * object's callback once per use(), and a fragment's each time a handler returns it, so it must be pure:
 * it only returns taps.
 */
export interface TapSpec {
  readonly type: 'tap'
  readonly hook: AnyHook
  readonly value: unknown
}
/** The `tap` a `taps` callback receives. */
export type TapFn<C> = <H extends AnyHook>(h: H, value: TapValue<H, C>) => TapSpec
/** Kernel-internal: the value passed to `taps` callbacks. Not exported from index.ts; no free form exists. */
export const tap = <H extends AnyHook>(h: H, value: TapValue<H, Ctx>): TapSpec => ({ type: 'tap', hook: h, value })

// ---------------------------------------------------------------------------------------------
// Handler context
// ---------------------------------------------------------------------------------------------

// tsc quotes these keys as they are written, so their quotes are part of the message an author reads (T5 in
// test/types.test.ts): the format keeps them as they were.
/** What tsc names when a handler calls a hook that is not in its plugin's `publishes`. */
export interface NotInPublishes {
  // oxfmt-ignore
  readonly 'ctx.call accepts only the hooks listed in this plugin\'s publishes': never
}
/** What tsc names when a handler uses a service that is not in its plugin's `deps` or `optional`. */
export interface NotInDeps {
  // oxfmt-ignore
  readonly 'ctx.use accepts only the services listed in this plugin\'s deps or optional': never
}

export interface ScopeInfo {
  readonly kind: string
  readonly name: string
  readonly path: string
}

/**
 * The last argument of a hook handler: a host-hook key, a `taps` handler, a hook key of a fragment. `P` = hooks this
 * plugin publishes (the only ones it may call), `S` / `O` = services it declared in `deps` / `optional` (the only ones
 * it may use). `setup()` and scope handlers get a `SetupCtx`, which adds `resource`.
 */
export interface Ctx<P extends AnyHook = AnyHook, S extends Service = Service, O extends Service = never> {
  /** In a hook handler: aborted on call timeout, caller abort, scope close, or drain timeout.
   *  In setup/scope handlers: aborted on setup timeout and when this fragment is disposed. */
  readonly signal: AbortSignal
  call<H extends P | NotInPublishes>(hook: H, ...args: CallArgs<H>): Promise<CallResult<H>>
  /** A facade over the service: each method call reaches the provider that is live at that moment. */
  use<X extends S | O | NotInDeps>(
    service: X,
  ): X extends Service<infer V> ? ([X] extends [S] ? V : V | undefined) : never
  /** Data of the nearest enclosing scope of `kind` (undefined if none encloses the call). `kind` must be a host scope kind. */
  data<D>(kind: ScopeKind<D>): D | undefined
  /** Keys tapped on a keyed hook (INVALID for an unkeyed one), visible at the current scope, in call order. */
  keys(hook: AnyHook): string[]
}

/**
 * The argument of `setup()` and of a scope handler: a `Ctx`, and `resource`, which only a fragment being built may
 * call. A hook handler's `Ctx` has no `resource`, so calling it there is a type error; at run time (plain JavaScript,
 * a cast, a `SetupCtx` kept past its build) it is `INVALID`.
 */
export interface SetupCtx<
  P extends AnyHook = AnyHook,
  S extends Service = Service,
  O extends Service = never,
> extends Ctx<P, S, O> {
  /**
   * A keyed value owned by this fragment. On upgrade/reconfigure, the new version's `open` receives the old version's
   * value; returning it adopts it (the old version will not close it), returning anything else declines it (the old
   * version closes it when it retires).
   */
  resource<T>(
    key: string,
    open: (previous: T | undefined) => Promise<T>,
    close?: (value: T) => Awaitable<void>,
  ): Promise<T>
  resource<T>(key: string, open: (previous: T | undefined) => T, close?: (value: T) => Awaitable<void>): T
}

// ---------------------------------------------------------------------------------------------
// Plugins
// ---------------------------------------------------------------------------------------------

export type DisposeReason = 'close' | 'disable' | 'upgrade' | 'rollback'
type Dep = Service | string
type OptionalDep = Service | string | AnyHook
/** A host contract's members. Kept minimal on purpose: a richer index type would leak `any[]` into
 *  un-annotated hook factories inside defineHost({...}) through contextual return-type inference. */
export type Members = Readonly<Record<string, { readonly type: 'hook' | 'scope'; readonly id: string }>>

type HookKeys<M, C> = { readonly [K in keyof M as M[K] extends AnyHook ? K : never]?: TapValue<M[K], C> | undefined }
type ScopeKeys<M, C, F> = {
  readonly [K in keyof M as M[K] extends ScopeKind ? K : never]?:
    | ((data: M[K] extends ScopeKind<infer D> ? D : never, ctx: C) => Awaitable<F | void>)
    | undefined
}

/** What `setup` and scope handlers return: registrations that live exactly as long as that scope. */
export type Fragment<M, C> = HookKeys<M, C> & {
  readonly taps?: ((tap: TapFn<C>) => readonly TapSpec[]) | undefined
  readonly provides?: readonly Binding[] | undefined
  /** Plain cleanup when this fragment goes away. Anything a next version may take over belongs in ctx.resource. */
  dispose?: ((reason: DisposeReason) => Awaitable<void>) | undefined
}

/** The `Ctx` of a plugin's hook handlers, from its declarations. */
export type PluginCtx<P extends readonly AnyHook[], D extends readonly Dep[], O extends readonly OptionalDep[]> = Ctx<
  P[number],
  Extract<D[number], Service>,
  Extract<O[number], Service>
>
/** The `SetupCtx` of a plugin's `setup()` and scope handlers, from its declarations. */
export type PluginSetupCtx<
  P extends readonly AnyHook[],
  D extends readonly Dep[],
  O extends readonly OptionalDep[],
> = SetupCtx<P[number], Extract<D[number], Service>, Extract<O[number], Service>>

export type PluginDef<
  M,
  P extends readonly AnyHook[],
  D extends readonly Dep[],
  O extends readonly OptionalDep[],
  C = PluginCtx<P, D, O>,
  SC = PluginSetupCtx<P, D, O>,
> = HookKeys<M, C> &
  ScopeKeys<M, SC, Fragment<M, C>> & {
    readonly name: string
    readonly version: string
    /** Hooks this plugin owns (and alone may call). */
    readonly publishes?: P | undefined
    /** Required: service tokens, or plugin names. */
    readonly deps?: D | undefined
    /** Optional: services (use() may return undefined), plugin names, or hooks tapped without requiring a publisher. */
    readonly optional?: O | undefined
    /** Services this plugin provides: tokens (implemented in a fragment) or bindings (implemented here). */
    readonly provides?: readonly (Service | Binding)[] | undefined
    readonly before?: readonly string[] | undefined
    readonly after?: readonly string[] | undefined
    /** Taps on plugin-published hooks: `(tap) => [tap(handle, handler)]`. Pure: it may be called more than once. */
    readonly taps?: ((tap: TapFn<C>) => readonly TapSpec[]) | undefined
    /** The root-scope handler: runs on activation (and for the new version on upgrade). */
    setup?: ((ctx: SC) => Awaitable<Fragment<M, C> | void>) | undefined
  }

/** A nameable plugin type for a host, e.g. `function feature(): PluginOf<typeof host>`. */
export type PluginOf<H extends { readonly members: Members }> = PluginDef<
  H['members'],
  readonly AnyHook[],
  readonly Dep[],
  readonly OptionalDep[]
>

/** What the kernel accepts; `host.plugin()` produces a precisely typed one. */
export interface AnyPlugin {
  readonly name: string
  readonly version: string
}

/** The host contract: its members are reachable directly (`host.someHook`) and via `members`. */
export type Host<M extends Members> = M & {
  readonly members: M
  plugin<
    const P extends readonly AnyHook[] = [],
    const D extends readonly Dep[] = [],
    const O extends readonly OptionalDep[] = [],
  >(
    def: PluginDef<M, P, D, O>,
  ): PluginDef<M, P, D, O>
}

/** Names a plugin object uses for itself; a host member may not reuse them. */
export const PLUGIN_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'version',
  'publishes',
  'deps',
  'optional',
  'provides',
  'before',
  'after',
  'taps',
  'setup',
  'dispose',
])

/** The host's contract: its hooks (tapped by key, like Rollup) and its scope kinds. */
export function defineHost<const M extends Members>(members: M): Host<M> {
  for (const [key, m] of Object.entries(members)) {
    if (PLUGIN_FIELDS.has(key) || key === 'members' || key === 'plugin')
      throw new TypeError(`host member '${key}' collides with a reserved name`)
    if (m.id !== key)
      throw new TypeError(`host member '${key}' has id '${m.id}'; host members must be keyed by their id`)
  }
  return { ...members, members, plugin: (def: any) => def } as Host<M>
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export type Phase = 'call' | 'service' | 'setup' | 'dispose' | 'upgrade' | 'validate' | 'lifecycle'
export type ErrorCode =
  | 'HANDLER'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NOT_OWNER'
  | 'UNKNOWN_HOOK'
  | 'UNDECLARED'
  | 'INACTIVE'
  | 'STALE'
  | 'INVALID'
  | 'CONFLICT'
  | 'CYCLE'
  | 'SCOPE_CLOSED'
  | 'UPGRADE_FAILED'
  | 'ACTIVATION_FAILED'
  | 'REENTRANT'
  | 'UNKNOWN_PLUGIN'

export interface Frame {
  readonly plugin?: string | undefined
  readonly hook?: string | undefined
  readonly scope?: string | undefined
  readonly phase: Phase
}

/** Every KernelError constructed: see isKernelError. */
const made = new WeakSet<object>()

/**
 * Whether a value is a KernelError: one the class constructed. It reads nothing of the value, so it never throws, and a
 * Proxy of a KernelError, or an object made from its prototype, is no KernelError: it is wrapped like any thrown value
 * (§9.3).
 */
export function isKernelError(v: unknown): v is KernelError {
  return made.has(v as object)
}

/**
 * Every kernel-originated or kernel-attributed error. A nested failure is wrapped, never modified:
 * each frame it crosses adds a new KernelError whose `cause` is the previous one, and `culprit` is the
 * innermost frame that names a plugin (the plugin that actually failed).
 */
export class KernelError extends Error {
  readonly code: ErrorCode
  readonly plugin: string | undefined
  readonly hook: string | undefined
  readonly scope: string | undefined
  readonly phase: Phase
  readonly culprit: Frame
  constructor(code: ErrorCode, message: string, frame: Frame, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'KernelError'
    this.code = code
    this.plugin = frame.plugin
    this.hook = frame.hook
    this.scope = frame.scope
    this.phase = frame.phase
    this.culprit = isKernelError(cause) && cause.culprit.plugin !== undefined ? cause.culprit : frame
    made.add(this)
  }
  toJSON(): object {
    return {
      code: this.code,
      message: this.message,
      plugin: this.plugin,
      hook: this.hook,
      scope: this.scope,
      phase: this.phase,
      culprit: this.culprit,
    }
  }
}
