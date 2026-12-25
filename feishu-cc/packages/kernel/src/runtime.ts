// The runtime: plugin records, generations, a scope tree of fragments, hook calls, and the lifecycle.
//
// A generation is one plugin object that use() was given (its code, and any options its factory closed over), in
// action. Its fragments (one per scope) are built aside while the generation is 'staging', invisible to calls, then
// published by one synchronous flip to 'live'. The previous generation becomes 'retiring' in the same step and is
// retired in the background: wait for the calls that hold its fragments (bounded), abort stragglers, then dispose
// (bounded). Plugin lifecycle operations are serialized and resolve at the flip; scope open/close never wait for them.
// The moves each of these may make, and a plugin's status, are in state.ts; the records themselves in records.ts;
// what each hook kind does with a call's taps in kinds.ts; explain() in explain.ts.
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  isKernelError,
  KernelError,
  type AnyHook,
  type AnyPlugin,
  type CallArgs,
  type CallOptions,
  type CallResult,
  type Ctx,
  type DisposeReason,
  type ErrorCode,
  type Frame,
  type Host,
  type Members,
  type Phase,
  type ScopeInfo,
  type ScopeKind,
  type Service,
  type SetupCtx,
} from './api.ts'
import { explain, type Explain } from './explain.ts'
import { runCollect, runFirst, runNotify, runParallel, runWaterfall, type Run } from './kinds.ts'
import { computeOrder, first, orderTaps } from './order.ts'
import {
  HOST,
  type Call,
  type Frag,
  type Gen,
  type Node,
  type Rec,
  type Res,
  type Retirement,
  type TapRec,
} from './records.ts'
import {
  isFn,
  message,
  readFragment,
  readName,
  readPlugin,
  type Callable,
  type PluginSpec,
  type Read,
  type Registrations,
} from './spec.ts'
import {
  committed,
  ended,
  moveFragment,
  moveScope,
  outward,
  pluginStatus,
  type FragState,
  type PluginState,
  type Status,
} from './state.ts'

export type { PluginState } from './state.ts'

export interface KernelOptions {
  /**
   * Receives every isolated (reported) error and every background lifecycle error. Default: console.error. If it throws,
   * or returns a promise that rejects, the kernel goes on as if it had returned, and prints what it threw with console.error.
   */
  onError?(error: KernelError): void
  /** Bound on setup() and on every scope handler. Default 10000. */
  setupTimeoutMs?: number
  /** How long retirement waits for calls still holding old fragments before aborting them. Default 5000. */
  drainTimeoutMs?: number
  /** How long one dispose() or resource close may take before it is abandoned and reported. Default 5000. */
  disposeTimeoutMs?: number
}

type HostHooks<M> = Extract<M[keyof M], AnyHook>
type HostScopes<M> = Extract<M[keyof M], ScopeKind>

/** Host-side handle on a scope: open children, call host hooks, close. */
export interface Scope<M extends Members> extends ScopeInfo {
  open<K extends HostScopes<M>>(
    kind: K,
    data: K extends ScopeKind<infer D> ? D : never,
    name?: string,
  ): Promise<Scope<M>>
  call<H extends HostHooks<M>>(hook: H, ...args: CallArgs<H>): Promise<CallResult<H>>
  keys(hook: AnyHook): string[]
  /** Resolves once the scope is closed to new calls and detached; its fragments retire in the background. */
  close(): Promise<void>
}

/** Where a plugin ended up after use() or enable(). An inactive plugin says why, and activates once that is resolved. */
export interface PluginStatus {
  name: string
  version: string
  state: PluginState
  reason?: string
}

export interface Kernel<M extends Members> {
  readonly root: Scope<M>
  /** Install, upgrade or reconfigure (same name = replace, whatever the version). Resolves to each batch member's status. */
  use(plugins: AnyPlugin | readonly AnyPlugin[]): Promise<PluginStatus[]>
  enable(name: string): Promise<PluginStatus>
  disable(name: string): Promise<void>
  remove(name: string): Promise<void>
  /** Resolves when every retired fragment has drained and been disposed. */
  settled(): Promise<void>
  explain(): Explain
}

// ------------------------------------------------------------------------------------------------

const isKind = (v: unknown, type: string) =>
  v !== null && typeof v === 'object' && (v as { type?: unknown }).type === type
/** A list with an element at least, as the type checker sees it after the check. */
function nonEmpty<T>(xs: T[]): xs is [T, ...T[]] {
  return xs.length > 0
}
const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  v !== null &&
  (typeof v === 'object' || typeof v === 'function') &&
  typeof (v as { then?: unknown }).then === 'function'
const closing = (n: Node) => n.state === 'closing'
/** A caller as an error message names it. */
const who = (n: string) => (n === HOST ? 'the host' : n)
const none = (): readonly string[] => []
/** A fragment whose build ended without it being built: failed, taken while it ran, or disposed after either. */
const ENDED_UNBUILT: ReadonlySet<FragState> = new Set(['abandoned', 'cancelled', 'disposed'])
const deepestFirst = (a: Frag, b: Frag) => b.node.depth - a.node.depth || b.gen.rec.rank - a.gen.rec.rank
function within(p: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      resolve(false)
    }, ms)
    p.then(
      () => {
        clearTimeout(t)
        resolve(true)
      },
      (e: unknown) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

export function createKernel<M extends Members>(host: Host<M>, options: KernelOptions = {}): Kernel<M> {
  return new Runtime(host, options).kernel
}

class Runtime {
  readonly host: Host<Members>
  private readonly sink: (e: KernelError) => unknown
  readonly setupMs: number
  readonly drainMs: number
  readonly disposeMs: number
  readonly plugins = new Map<string, Rec>()
  readonly calls = new Set<Call>()
  readonly retirements = new Set<Retirement>()
  readonly rejected = new Map<string, string>()
  readonly root: Node
  readonly kernel: Kernel<Members>
  private queue: Promise<unknown> = Promise.resolve()
  private readonly lifecycle = new AsyncLocalStorage<{ what: string; done: boolean }>()
  /** Numbers the scopes opened without a name and every call, for their paths and explain(). */
  private seq: number

  constructor(host: Host<Members>, o: KernelOptions) {
    this.host = host
    // onError is a method of the options (KernelOptions): it runs on them, never on the runtime.
    this.sink =
      o.onError?.bind(o) ??
      ((e) => {
        console.error(e)
      })
    this.setupMs = o.setupTimeoutMs ?? 10_000
    this.drainMs = o.drainTimeoutMs ?? 5000
    this.disposeMs = o.disposeTimeoutMs ?? 5000
    this.seq = 0
    this.root = this.node({ type: 'scope', id: 'root' }, undefined, 'root')
    this.root.state = moveScope(this.root.state, 'open')
    this.kernel = {
      root: this.handle(this.root),
      use: (p) => this.use(Array.isArray(p) ? p : [p as AnyPlugin]),
      enable: (n) => this.enable(n),
      disable: (n) => this.disable(n, false),
      remove: (n) => this.disable(n, true),
      settled: async () => {
        while (this.retirements.size) await Promise.all([...this.retirements].map((r) => r.done))
      },
      explain: () => explain(this),
    }
  }

  // ---------------------------------------------------------------- errors
  /**
   * Hand an error to the host's onError. Whatever onError does, the kernel goes on: what it throws, or what the promise
   * it returns rejects with, goes to console.error, so no evaluation, rollback or retirement is cut short by it.
   */
  private onError(e: KernelError): void {
    try {
      const r = this.sink(e)
      if (isThenable(r))
        r.then(undefined, (x: unknown) => {
          this.unreported(e, x)
        })
    } catch (x) {
      this.unreported(e, x)
    }
  }
  private unreported(e: KernelError, x: unknown) {
    console.error(`onError threw while it reported: ${e.message}`, x)
  }
  private error(code: ErrorCode, msg: string, frame: Frame, cause?: unknown) {
    return new KernelError(code, msg, frame, cause)
  }
  /** Stamp an error with the frame it crossed: a frame's own error passes through, anything else is wrapped. */
  private attribute(e: unknown, plugin: string, hook: string | undefined, node: Node, phase: Phase): KernelError {
    if (isKernelError(e) && e.plugin === plugin && e.hook === hook && e.scope === node.info.path && e.phase === phase)
      return e
    if (!isKernelError(e)) this.blame(plugin, message(e)) // only the innermost frame is the culprit
    return this.error(
      'HANDLER',
      `${plugin} failed in ${hook ?? phase} @ ${node.info.path}: ${message(e)}`,
      { plugin, hook, scope: node.info.path, phase },
      e,
    )
  }
  private blame(plugin: string, why: string) {
    const rec = this.plugins.get(plugin)
    if (rec) {
      rec.errors++
      rec.lastError = why
    }
  }

  // ---------------------------------------------------------------- lifecycle serialization
  /**
   * Plugin lifecycle operations run one at a time. One requested from inside another's handler would wait for itself: fail loud.
   * `reviving` names the plugins the operation may bring back. For those that are not live, it first waits, outside the
   * queue, until their previous generations have retired (G15); so a dispose() that itself requests lifecycle work never
   * waits behind the operation that waits for that dispose.
   */
  private async exclusive<T>(what: string, fn: () => Promise<T>, reviving: readonly string[] = []): Promise<T> {
    this.refuseLifecycle(what, reviving)
    for (const n of reviving)
      while (!this.plugins.get(n)?.live && this.involving(n).length) await Promise.all(this.involving(n))
    const op = { what, done: false }
    const run = this.queue
      .then(() => this.lifecycle.run(op, fn))
      .finally(() => {
        op.done = true
      })
    this.queue = run.catch(() => undefined)
    return run
  }

  /** Refuse a lifecycle operation requested from inside another's handler, or one that would revive plugins after close. */
  private refuseLifecycle(what: string, reviving: readonly string[]) {
    const outer = this.lifecycle.getStore()
    if (outer && !outer.done)
      throw this.error(
        'REENTRANT',
        `'${what}' requested while '${outer.what}' is running (from one of its handlers); it would wait for itself`,
        { phase: 'lifecycle' },
      )
    if (reviving.length && closing(this.root))
      throw this.error('SCOPE_CLOSED', 'kernel is closed', { phase: 'lifecycle' }) // use()/enable(): before any wait
  }

  // ---------------------------------------------------------------- scopes
  private node(kind: ScopeKind, parent: Node | undefined, name: string, data?: unknown): Node {
    const path = parent ? `${parent.info.path}/${name}` : name
    return {
      kind,
      info: { kind: kind.id, name, path },
      depth: parent ? parent.depth + 1 : 0,
      data,
      parent,
      children: new Set(),
      frags: new Set(),
      failed: new Map(),
      calls: new Set(),
      ctrl: new AbortController(),
      state: 'opening',
    }
  }
  private handle(n: Node): Scope<Members> {
    return {
      ...n.info,
      open: (kind, data, name) => this.open(n, kind, data, name).then((c) => this.handle(c)),
      call: (h, ...args) => this.call(n, h, args, undefined) as Promise<CallResult<typeof h>>,
      keys: (h) => this.keys(n, h),
      close: () => this.close(n),
    }
  }
  /** The scopes of a subtree that calls can reach, parents first: not the opening ones, which their open() builds. */
  *live(n: Node = this.root): Generator<Node> {
    if (n.state === 'opening') return
    yield n
    for (const c of n.children) yield* this.live(c)
  }
  /** Every scope of a subtree, opening ones included, parents first. */
  private *subtree(n: Node): Generator<Node> {
    yield n
    for (const c of n.children) yield* this.subtree(c)
  }

  /** Not serialized with plugin lifecycle: builds this scope's fragments for every live and staging generation. */
  private async open(parent: Node, kind: ScopeKind, data: unknown, name?: string): Promise<Node> {
    const where = { scope: parent.info.path, phase: 'lifecycle' as const }
    this.refuseOpen(parent, kind, where)
    const node = this.node(kind, parent, `${kind.id}:${name ?? String(++this.seq)}`, data)
    const taken = [...parent.children].some((c) => c.info.name === node.info.name)
    if (taken) throw this.error('CONFLICT', `scope ${node.info.path} is already open`, where)
    parent.children.add(node) // opening: a close() of the parent reaches it, and takes what it has built so far
    try {
      const failed = new Set<Gen>()
      for (;;) {
        if (closing(node))
          throw this.error('SCOPE_CLOSED', `${parent.info.path} closed while ${node.info.path} was opening`, where)
        // A generation committed or rolled back while we built moves fragments in and out of node.frags;
        // loop until one synchronous check finds nothing missing, and the scope is open in that same tick.
        // Parents first: a generation is built here only once its fragments above exist. A staging one whose
        // ancestors are still being built is left to its swap(), which picks this scope up once it is open (an
        // open never waits for a setup above it); a live one whose ancestor handler failed stays absent below.
        const missing = this.missing(node, failed)
        if (!missing.length) break
        for (const g of missing) {
          try {
            await this.ensure(g, node)
          } catch (e) {
            failed.add(g)
            this.isolate(g, node, e)
          }
        }
      }
      node.state = moveScope(node.state, 'open')
      return node
    } catch (e) {
      parent.children.delete(node)
      throw e
    }
  }

  /** Refuse an open that cannot be: under a closed scope, of a kind the host does not declare, or under the wrong parent kind. */
  private refuseOpen(parent: Node, kind: ScopeKind, where: Frame) {
    if (closing(parent))
      throw this.error('SCOPE_CLOSED', `cannot open ${kind.id} under closed scope ${parent.info.path}`, where)
    if (!isKind(this.host.members[kind.id], 'scope'))
      throw this.error('INVALID', `unknown scope kind '${kind.id}'`, where)
    if (kind.parent && kind.parent.id !== parent.kind.id)
      throw this.error('INVALID', `${kind.id} scopes open under ${kind.parent.id}, not ${parent.kind.id}`, where)
  }

  /** The live and staging generations an opening scope still lacks a fragment of, and can build now, in rank order. */
  private missing(node: Node, failed: ReadonlySet<Gen>): Gen[] {
    return this.ranked()
      .flatMap((r) => [r.live, r.staging])
      .filter(
        (g): g is Gen =>
          !!g && !failed.has(g) && this.needs(g, node) && !this.fragOf(g, node) && this.parentsBuilt(g, node),
      )
  }

  /** A generation that failed to build in an opening scope: a live one is recorded there and reported, the scope opens all the same. */
  private isolate(g: Gen, node: Node, e: unknown) {
    if (g.phase.status === 'staging' || g.phase.status === 'discarded') return // its upgrade fails and reports it, once
    // Isolated: one plugin failing its scope setup must not keep the scope from opening for the others.
    const err = isKernelError(e) ? e : this.attribute(e, g.rec.name, undefined, node, 'setup')
    if (g.phase.status === 'live') node.failed.set(g.rec.name, err.message)
    this.onError(err)
  }

  private async close(n: Node): Promise<void> {
    if (closing(n)) return // closing already: close() may be called any number of times
    const nodes = [...this.subtree(n)].reverse() // deepest first, opening children included
    for (const s of nodes) s.state = moveScope(s.state, 'closing') // no new calls, no new children
    if (n.parent) n.parent.children.delete(n) // detached: a scope from its parent, and the root, which stays, from its children
    else n.children.clear()
    const frags = nodes.flatMap((s) => [...s.frags]).map((f) => this.take(f, 'close'))
    // The root: the kernel shuts down. Its generations end, and every plugin is disabled from now on (status()), whatever
    // its record says. Their fragments were all in this subtree, taken above; whatever ending them takes goes to the
    // same retirement all the same, so that no fragment's disposal rests on that.
    if (n === this.root)
      for (const rec of this.plugins.values()) if (rec.live) frags.push(...this.endGeneration(rec.live, 'close'))
    this.retire(
      frags,
      nodes.flatMap((s) => [...s.calls]),
      'close',
      `scope ${n.info.path} closing`,
      () => {
        for (const s of nodes)
          s.ctrl.abort(this.error('ABORTED', `scope ${s.info.path} closed`, { scope: s.info.path, phase: 'lifecycle' }))
      },
    )
  }

  // ---------------------------------------------------------------- fragments
  private needs(g: Gen, node: Node): boolean {
    return node === this.root || g.spec.scopes.has(node.kind.id)
  }
  private parentsBuilt(g: Gen, node: Node): boolean {
    for (let a = node.parent; a; a = a.parent)
      if (this.needs(g, a) && this.fragOf(g, a)?.state !== 'built') return false
    return true
  }
  private fragOf(g: Gen, node: Node): Frag | undefined {
    for (const f of node.frags) if (f.gen === g) return f
    return undefined
  }

  /**
   * Build the fragment of `g` at `node`. Callers ask only where `g` has none, checked in the same synchronous step, and
   * parents first. Resolves once its build ends, unless the build failed; at once when the scope is closing or the
   * generation has ended, whose close or end takes what is built or being built (a build taken meanwhile fails nothing).
   */
  private ensure(g: Gen, node: Node): Promise<undefined> {
    if (closing(node) || 'end' in g.phase) return Promise.resolve(undefined)
    if (g.failure !== undefined) return Promise.reject(g.failure) // a staging generation that failed builds no more
    return this.build(g, node).ready
  }

  /** Start building one generation's fragment for one scope, on the books at once (§8.2). */
  private build(g: Gen, node: Node): Frag {
    const prev =
      g.phase.status === 'staging' && node.state !== 'opening' && g.rec.live ? this.fragOf(g.rec.live, node) : undefined
    const ready = Promise.withResolvers<undefined>()
    const frag: Frag = {
      gen: g,
      node,
      taps: [],
      services: new Map(),
      resources: [],
      holders: new Set(),
      ctrl: new AbortController(),
      state: 'building',
      prev,
      ready: ready.promise,
    }
    node.frags.add(frag)
    g.frags.add(frag)
    this.run(frag).then(() => {
      ready.resolve(undefined)
    }, ready.reject)
    return frag
  }

  /**
   * Run a fragment's build: the static plugin object (root only) + what its handler returns. A build that was taken
   * while it ran (cancelled) is no failure however it ends: its retirement disposes what it registered. Only one that
   * ignored its abort until setupTimeoutMs is reported, as the TIMEOUT it is.
   */
  private async run(frag: Frag): Promise<void> {
    const { gen: g, node } = frag
    const timeout = this.error(
      'TIMEOUT',
      `${g.rec.name} setup @ ${node.info.path} did not settle within ${String(this.setupMs)}ms`,
      { plugin: g.rec.name, scope: node.info.path, phase: 'setup' },
    )
    let failure: { error: unknown } | undefined
    try {
      await this.runHandler(frag, timeout)
    } catch (e) {
      failure = { error: e }
    } finally {
      frag.prev = undefined
    }
    if (frag.state === 'cancelled') {
      if (failure?.error === timeout) this.onError(timeout)
      frag.state = moveFragment(frag.state, 'retired')
    } else if (failure) await this.abandon(frag, failure.error)
    else {
      frag.state = moveFragment(frag.state, 'built')
      if (g.phase.status === 'live') node.failed.delete(g.rec.name) // an earlier version's failure here is history, as at a commit
    }
  }

  /** A build that failed: off the books in the same step, disposed with 'rollback', and its failure thrown, attributed. */
  private async abandon(frag: Frag, e: unknown): Promise<never> {
    const { gen: g, node } = frag
    frag.state = moveFragment(frag.state, 'abandoned')
    node.frags.delete(frag)
    g.frags.delete(frag)
    frag.ctrl.abort(e)
    const err = this.attribute(e, g.rec.name, undefined, node, 'setup')
    if (g.phase.status === 'staging') g.failure ??= err // a staging generation must build in every scope it will serve
    await this.release(frag, 'rollback')
    throw err
  }

  /** Register the static plugin object (root only), then run the handler and receive what it returns. */
  private async runHandler(frag: Frag, timeout: KernelError): Promise<void> {
    const { gen: g, node } = frag
    if (node === this.root) this.register(frag, g.spec.root)
    const handler = node === this.root ? g.spec.setup : g.spec.scopes.get(node.kind.id)
    if (!handler) return
    const ctx = this.ctx(frag, node)
    await this.receive(
      frag,
      Promise.resolve().then(() => (node === this.root ? handler(ctx) : handler(node.data, ctx))),
      timeout,
    )
  }

  /**
   * Wait for a handler's result, bounded by setupTimeoutMs, and register the fragment it returns. On failure, a fragment
   * it returned is still the one to dispose.
   */
  private async receive(frag: Frag, run: Promise<unknown>, timeout: KernelError): Promise<void> {
    const { gen: g, node } = frag
    let out: unknown
    try {
      let timer: ReturnType<typeof setTimeout> | undefined
      out = await Promise.race([
        run,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(timeout)
          }, this.setupMs)
        }),
      ]).finally(() => {
        clearTimeout(timer)
      })
      if (out !== undefined && out !== null)
        this.register(frag, readFragment(this.host.members, g.spec, node.info.path, out, new Set(frag.services.keys())))
    } catch (e) {
      const o = out as { dispose?: unknown } | null | undefined
      if (!frag.dispose && isFn(o?.dispose)) frag.dispose = o.dispose
      if (e === timeout) this.settleLate(run, timeout, frag)
      throw e
    }
  }

  /**
   * A handler that settles after its timeout: a fragment it returns is still disposed, and a failure is still its
   * setup's, unless it is the timeout itself (the handler gave up as its signal told it to) or the build was taken
   * before it timed out: then its signal was aborted with the take's reason, not the timeout's, and it failed nothing.
   */
  private settleLate(run: Promise<unknown>, timeout: KernelError, frag: Frag) {
    const {
      gen: {
        rec: { name },
      },
      node,
    } = frag
    run
      .then(
        (late: unknown) => {
          const l = late as { dispose?: unknown } | null | undefined
          if (isFn(l?.dispose)) return l.dispose('rollback')
          return undefined
        },
        (x: unknown) => {
          if (x !== timeout && frag.ctrl.signal.reason === timeout)
            this.onError(this.attribute(x, name, undefined, node, 'setup'))
        },
      )
      .catch((x: unknown) => {
        this.onError(this.attribute(x, name, undefined, node, 'dispose'))
      })
  }

  /** Put what a plugin object or a returned fragment registers into `frag` (read and checked by spec.ts). */
  private register(frag: Frag, r: Registrations) {
    const { spec } = frag.gen
    for (const t of r.taps)
      frag.taps.push({
        ...t,
        frag,
        plugin: spec.name,
        depth: frag.node.depth,
        before: spec.before,
        after: spec.after,
        get rank() {
          return frag.gen.rec.rank
        },
      })
    for (const [id, impl] of r.services) frag.services.set(id, impl)
    if (r.dispose) frag.dispose = r.dispose
  }

  /**
   * Take a fragment off the books of its scope and generation, for disposal: a built one retires now; one being built
   * is cancelled, its signal aborted, and retires once its build ends. The books hold nothing else, so any other state
   * throws as a kernel bug. The abort waits for the synchronous step that took it (a commit, a close) to finish, so the
   * handler's abort listeners never see that step half done.
   */
  private take(f: Frag, reason: DisposeReason): Frag {
    if (f.state === 'building') {
      f.state = moveFragment(f.state, 'cancelled')
      const why = this.error(
        'ABORTED',
        `${f.gen.rec.name} @ ${f.node.info.path} was taken while it built (${reason})`,
        { plugin: f.gen.rec.name, scope: f.node.info.path, phase: 'setup' },
      )
      queueMicrotask(() => {
        f.ctrl.abort(why)
      })
    } else f.state = moveFragment(f.state, 'retired')
    f.node.frags.delete(f)
    f.gen.frags.delete(f)
    return f
  }

  /** Dispose now (no drain): dispose(), then resources in reverse, each bounded. A shared value is closed by its last holder only. */
  private async release(f: Frag, reason: DisposeReason) {
    f.state = moveFragment(f.state, 'disposed')
    const name = f.gen.rec.name
    f.ctrl.abort(
      this.error('ABORTED', `${name} @ ${f.node.info.path} disposed (${reason})`, {
        plugin: name,
        scope: f.node.info.path,
        phase: 'dispose',
      }),
    )
    const bounded = async (what: string, run: () => unknown) => {
      try {
        if (!(await within(Promise.resolve().then(run), this.disposeMs)))
          this.onError(
            this.error(
              'TIMEOUT',
              `${what} of ${name} @ ${f.node.info.path} did not settle within ${String(this.disposeMs)}ms; abandoned`,
              { plugin: name, scope: f.node.info.path, phase: 'dispose' },
            ),
          )
      } catch (e) {
        this.onError(this.attribute(e, name, undefined, f.node, 'dispose'))
      }
    }
    if (f.dispose) await bounded(`dispose(${reason})`, () => f.dispose!(reason))
    for (const r of f.resources.reverse())
      if (--r.cell.holders === 0 && r.close) await bounded(`close of resource '${r.key}'`, () => r.close!(r.cell.value))
    f.resources = []
  }

  /** ctx.resource: register a keyed value in the fragment being built, offering it the live version's value. */
  private resource(
    frag: Frag,
    key: string,
    open: (previous: unknown) => unknown,
    close?: (value: unknown) => unknown,
  ): unknown {
    const refused = () => this.resourceRefusal(frag, key)
    if (frag.state !== 'building' || frag.resources.some((r) => r.key === key)) throw refused()
    const prev = frag.prev?.resources.find((r) => r.key === key)
    const keep = (value: unknown) => this.keepResource(frag, key, prev, close, value)
    const v = open(prev?.cell.value)
    return isThenable(v) ? Promise.resolve(v).then(keep) : keep(v)
  }

  /** Why ctx.resource refuses: a key registered twice, a value arriving after its build ended unbuilt, or no build running. */
  private resourceRefusal(frag: Frag, key: string): KernelError {
    const name = frag.gen.rec.name
    const frame = { plugin: name, scope: frag.node.info.path, phase: 'setup' as const }
    return frag.state === 'building'
      ? this.error('INVALID', `${name}: resource '${key}' is registered twice in one scope`, frame)
      : ENDED_UNBUILT.has(frag.state)
        ? this.error(
            'ABORTED',
            `${name}: resource '${key}' arrived after its setup @ ${frag.node.info.path} ended unbuilt (it failed, or was taken while it ran)`,
            frame,
          )
        : this.error('INVALID', `${name}: resource() is only available while setup() or a scope handler runs`, frame)
  }

  /**
   * A resource's value, once open() gave it: held by the fragment, adopting the live version's cell when it is that value.
   * A value arriving after the build ended is closed (unless adopted) and refused.
   */
  private keepResource(
    frag: Frag,
    key: string,
    prev: Res | undefined,
    close: ((value: unknown) => unknown) | undefined,
    value: unknown,
  ): unknown {
    const name = frag.gen.rec.name
    const adopted = prev !== undefined && value !== undefined && value === prev.cell.value
    if (frag.state !== 'building') {
      if (!adopted && close)
        Promise.resolve()
          .then(() => close(value))
          .catch((e: unknown) => {
            this.onError(this.attribute(e, name, undefined, frag.node, 'dispose'))
          })
      throw this.resourceRefusal(frag, key)
    }
    const cell = adopted ? prev.cell : { value, holders: 0 }
    cell.holders++ // adopted: the live version keeps holding it until its own disposal, so a rollback closes nothing
    frag.resources.push({ key, cell, close })
    return value
  }

  // ---------------------------------------------------------------- calls
  /** A hook's owner, and its handle as the owner declares it. A staging generation's own code sees the batch's prospective owners, everyone else the committed ones. */
  private publisherOf(id: string, prospective = false): { rec: Rec; hook: AnyHook } | undefined {
    for (const rec of this.plugins.values()) {
      const hook = (prospective ? (rec.staging?.spec ?? rec.spec) : rec.spec).publishes.find((h) => h.id === id)
      if (hook) return { rec, hook }
    }
    return undefined
  }
  private providerOf(id: string): Rec | undefined {
    for (const r of this.plugins.values()) if (r.spec.provides.includes(id)) return r
    return undefined
  }

  /** Calls see live generations only; a staging generation's own code also sees itself (instead of its live predecessor). */
  visible(f: Frag, viewer: Gen | undefined): boolean {
    if (f.state !== 'built') return false // being built: not even its own generation sees it (a running setup sees its static taps, K3)
    if (viewer?.phase.status === 'staging')
      return f.gen === viewer || (f.gen.phase.status === 'live' && f.gen.rec !== viewer.rec)
    return f.gen.phase.status === 'live'
  }

  /** The taps `caller` reaches at `node`, in call order; for a keyed hook with no `key`, those of every key (keys()). */
  private tapsFor(node: Node, h: AnyHook, key: string | undefined, caller: Frag | undefined): TapRec[] {
    const out: TapRec[] = []
    const add = (f: Frag) => {
      addTaps(out, f, h, key)
    }
    if (caller?.state === 'building') add(caller) // a running setup() sees its own static taps (K3)
    for (let n: Node | undefined = node; n; n = n.parent)
      for (const f of n.frags) if (this.visible(f, caller?.gen)) add(f)
    return orderTaps(out)
  }

  async call(node: Node, h: AnyHook, args: unknown[], caller: Frag | undefined, parent?: Call): Promise<unknown> {
    const name = caller ? caller.gen.rec.name : HOST
    const frame = { plugin: caller ? name : undefined, hook: h.id, scope: node.info.path, phase: 'call' as const }
    this.admit(node, h, caller, parent, name, frame)
    const key = h.keyed ? this.keyOf(args[0], frame) : undefined
    const taps = this.tapsFor(node, h, key, caller) // the snapshot: this call never sees another tap set
    const call = this.begin(
      h.id,
      node,
      taps.map((t) => t.frag),
      parent,
      h.options,
    )
    try {
      return await this.dispatch(h, taps, h.keyed ? args.slice(1) : args, call)
    } finally {
      call.finish()
    }
  }

  /** Refuse a call its caller may not make: through a disposed context, of a hook it does not own, at a closed scope. */
  private admit(
    node: Node,
    h: AnyHook,
    caller: Frag | undefined,
    parent: Call | undefined,
    name: string,
    frame: Frame,
  ) {
    if (caller?.state === 'disposed')
      throw this.error(
        'STALE',
        `${name} called ${h.id} through a context whose fragment @ ${caller.node.info.path} was disposed`,
        frame,
      )
    // Ownership is about who, not about state: an owner may call its hook during its own setup, and its
    // in-flight code may still call it while retiring.
    const owner = this.ownerOf(h, caller)
    if (owner === undefined)
      throw this.error('UNKNOWN_HOOK', `cannot call ${h.id}: no installed plugin publishes it`, frame)
    if (owner !== name)
      throw this.error('NOT_OWNER', `${who(name)} cannot call ${h.id}: only its owner ${who(owner)} can`, frame)
    // A closed scope takes no new calls. A call still draining there may make nested ones; they see what is still live.
    if (closing(node) && !(parent && this.calls.has(parent)))
      throw this.error('SCOPE_CLOSED', `cannot call ${h.id}: scope ${node.info.path} is closed`, frame)
  }

  /** Who may call a hook: the host for its own hooks, else the plugin that publishes it, as `caller` sees the plugins. */
  private ownerOf(h: AnyHook, caller: Frag | undefined): string | undefined {
    return isKind(this.host.members[h.id], 'hook')
      ? HOST
      : this.publisherOf(h.id, caller?.gen.phase.status === 'staging')?.rec.name
  }

  /** A keyed call's key, as String() makes it. A value String() throws on is refused as INVALID, like any caller mistake (§9.3). */
  private keyOf(value: unknown, frame: Frame & { readonly hook: string }): string {
    try {
      return String(value)
    } catch (e) {
      throw this.error(
        'INVALID',
        `cannot call ${frame.hook}: String() of its key (the first argument) threw: ${message(e)}`,
        frame,
        e,
      )
    }
  }

  /** One AbortController per call. Parent call, scope and caller signal are followed by listeners removed in finish(). */
  private begin(
    label: string,
    node: Node,
    holds: Iterable<Frag>,
    parent: Call | undefined,
    options?: CallOptions,
  ): Call {
    const ctrl = new AbortController()
    const undo: (() => void)[] = []
    const follow = (s: AbortSignal | undefined) => {
      if (!s) return
      if (s.aborted) {
        ctrl.abort(s.reason)
        return
      }
      const on = () => {
        ctrl.abort(s.reason)
      }
      s.addEventListener('abort', on, { once: true })
      undo.push(() => {
        s.removeEventListener('abort', on)
      })
    }
    follow(node.ctrl.signal)
    follow(parent?.ctrl.signal)
    follow(options?.signal)
    this.timeout(ctrl, undo, label, node, options)
    let settle!: () => void
    const call: Call = {
      id: ++this.seq,
      hook: label,
      node,
      started: Date.now(),
      ctrl,
      holds: new Set(holds),
      done: new Promise<void>((r) => (settle = r)),
      finish: () => {
        for (const u of undo) u()
        for (const f of call.holds) f.holders.delete(call)
        node.calls.delete(call)
        this.calls.delete(call)
        settle()
      },
    }
    for (const f of call.holds) f.holders.add(call)
    node.calls.add(call)
    this.calls.add(call)
    return call
  }

  /** A call's own timeout, if it sets one: abort it then, unless it finished before. */
  private timeout(
    ctrl: AbortController,
    undo: (() => void)[],
    label: string,
    node: Node,
    options: CallOptions | undefined,
  ) {
    if (options?.timeout !== undefined) {
      const t = setTimeout(() => {
        ctrl.abort(
          this.error('TIMEOUT', `${label} timed out after ${String(options.timeout)}ms`, {
            hook: label,
            scope: node.info.path,
            phase: 'call',
          }),
        )
      }, options.timeout)
      undo.push(() => {
        clearTimeout(t)
      })
    }
  }

  /** Run the taps as the hook's kind says. Each kind's loop is its own function, in kinds.ts. */
  private dispatch(h: AnyHook, taps: TapRec[], args: unknown[], call: Call): Promise<unknown> {
    const run: Run = (t, a) => this.runTap(h, t, a, call)
    switch (h.kind) {
      case 'waterfall':
        return runWaterfall(taps, args, run)
      case 'first':
        return runFirst(taps, args, run)
      case 'notify':
        return runNotify(taps, args, run)
      case 'parallel':
        return runParallel(taps, args, run)
      case 'collect':
        return runCollect(taps, args, run)
    }
  }

  /** One tap of a call: a failure rejects the call under the throw policy, and is reported and skipped under report. */
  private async runTap(h: AnyHook, t: TapRec, a: unknown[], call: Call): Promise<unknown> {
    try {
      return await this.invoke(t, a, call, h.id)
    } catch (e) {
      if (h.errors === 'throw' || call.ctrl.signal.aborted) throw e // an aborted or timed-out call rejects, whatever the policy
      this.onError(e as KernelError)
      return undefined
    }
  }

  private async invoke(t: TapRec, args: unknown[], call: Call, label: string): Promise<unknown> {
    const plugin = t.frag.gen.rec.name
    try {
      if (call.ctrl.signal.aborted) throw this.aborted(call, plugin, label)
      const r = t.fn(...args, this.ctx(t.frag, call.node, call))
      return isThenable(r) ? await this.race(r, call, plugin, label) : r
    } catch (e) {
      throw this.attribute(e, plugin, label, call.node, 'call')
    }
  }
  private aborted(call: Call, plugin: string, label: string): KernelError {
    const reason: unknown = call.ctrl.signal.reason
    const frame = { plugin, hook: label, scope: call.node.info.path, phase: 'call' as const }
    if (isKernelError(reason)) {
      if (reason.code === 'TIMEOUT') this.blame(plugin, reason.message)
      return this.error(reason.code, reason.message, frame, reason)
    }
    this.blame(plugin, `${label} aborted`)
    return this.error(
      'ABORTED',
      `${label} was aborted while ${plugin} was handling it: ${message(reason)}`,
      frame,
      reason,
    )
  }
  /** Settle with the handler, or reject as soon as the call's signal aborts (the handler sees ctx.signal). */
  private race(p: PromiseLike<unknown>, call: Call, plugin: string, label: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const signal = call.ctrl.signal
      const onAbort = () => {
        reject(this.aborted(call, plugin, label))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      p.then(
        (v) => {
          signal.removeEventListener('abort', onAbort)
          resolve(v)
        },
        (e: unknown) => {
          signal.removeEventListener('abort', onAbort)
          reject(e)
        },
      )
    })
  }

  /** The ctx of every handler. A hook handler's is typed Ctx, without resource, which refuses at run time outside a build. */
  private ctx(frag: Frag, node: Node, call?: Call): SetupCtx {
    const name = frag.gen.rec.name
    return {
      signal: call ? call.ctrl.signal : frag.ctrl.signal,
      call: ((h: AnyHook, ...args: unknown[]) => this.call(node, h, args, frag, call)) as Ctx['call'],
      use: ((s: Service) => this.facade(frag, node, s, call)) as Ctx['use'],
      data: ((kind: ScopeKind) => {
        if (!isKind(this.host.members[kind?.id], 'scope'))
          throw this.error('INVALID', `${name}: ctx.data() of '${kind?.id}', which is not a scope kind of this host`, {
            plugin: name,
            scope: node.info.path,
            phase: 'call',
          })
        for (let n: Node | undefined = node; n; n = n.parent) if (n.kind.id === kind.id) return n.data
        return undefined
      }) as Ctx['data'],
      keys: (h: AnyHook) => this.keys(node, h, frag),
      resource: ((key: string, open: Callable, close?: Callable) =>
        this.resource(frag, key, open, close)) as SetupCtx['resource'],
    }
  }

  // ---------------------------------------------------------------- services
  /** Nearest visible binding up the scope chain; a staging generation prefers its own. */
  private provider(viewer: Gen, node: Node, id: string): Frag | undefined {
    for (let n: Node | undefined = node; n; n = n.parent) {
      let found: Frag | undefined
      for (const f of n.frags)
        if (f.services.has(id) && this.visible(f, viewer)) {
          if (f.gen === viewer) return f
          found ??= f
        }
      if (found) return found
    }
    return undefined
  }

  /** A frozen facade with one forwarding function per declared method (no Proxy): it never goes stale across reloads. */
  private facade(frag: Frag, node: Node, s: Service, call: Call | undefined): unknown {
    const name = frag.gen.rec.name
    const has = (refs: PluginSpec['optional']) => refs.some((d) => d.kind === 'service' && d.id === s?.id)
    const optional = has(frag.gen.spec.optional)
    if (!has(frag.gen.spec.deps) && !optional)
      throw this.error('UNDECLARED', `${name} uses service ${s?.id} without declaring it in deps or optional`, {
        plugin: name,
        scope: node.info.path,
        phase: 'call',
      })
    if (optional && !this.provider(frag.gen, node, s.id)) return undefined
    return Object.freeze(
      Object.fromEntries(
        s.methods.map((m) => [m, (...args: unknown[]) => this.invokeService(frag, node, s, m, args, call)]),
      ),
    )
  }

  /** One method call: resolve the live provider now, pin its fragment until the call settles, attribute failures to it. */
  private invokeService(
    consumer: Frag,
    node: Node,
    s: Service,
    method: string,
    args: unknown[],
    parent: Call | undefined,
  ): unknown {
    const label = `${s.id}.${method}`
    const who = consumer.gen.rec.name
    const frame = { plugin: who, hook: label, scope: node.info.path, phase: 'service' as const }
    this.admitService(consumer, node, parent, label, who, frame)
    const p = this.provider(consumer.gen, node, s.id)
    if (!p) throw this.unavailable(s, node, who, frame)
    const provider = p.gen.rec.name
    const impl = p.services.get(s.id)!
    const call = this.begin(label, node, [p], parent)
    if (call.ctrl.signal.aborted) {
      call.finish()
      throw this.aborted(call, provider, label)
    } // as invoke(): its signal would never fire again
    let r: unknown
    try {
      r = (impl[method] as Callable)(...args)
    } catch (e) {
      call.finish()
      throw this.attribute(e, provider, label, node, 'service')
    }
    if (!isThenable(r)) {
      call.finish()
      return r
    }
    return this.race(r, call, provider, label).then(
      (v) => {
        call.finish()
        return v
      },
      (e: unknown) => {
        call.finish()
        throw this.attribute(e, provider, label, node, 'service')
      },
    )
  }

  /** Refuse a service call through a disposed context, or at a closed scope (as admit() does for hook calls). */
  private admitService(consumer: Frag, node: Node, parent: Call | undefined, label: string, who: string, frame: Frame) {
    if (consumer.state === 'disposed')
      throw this.error(
        'STALE',
        `${who} used ${label} through a context whose fragment @ ${consumer.node.info.path} was disposed`,
        frame,
      )
    if (closing(node) && !(parent && this.calls.has(parent)))
      throw this.error('SCOPE_CLOSED', `cannot call ${label}: scope ${node.info.path} is closed`, frame)
  }

  /** A service with no binding visible to its consumer here: INACTIVE, saying whether it has a provider and in what state. */
  private unavailable(s: Service, node: Node, who: string, frame: Frame): KernelError {
    const r = this.providerOf(s.id)
    const why = !r
      ? 'no installed plugin provides it'
      : !r.live
        ? `provider ${r.name} is ${this.idle(r)}`
        : `provider ${r.name} has no binding visible at ${node.info.path}`
    return this.error('INACTIVE', `service ${s.id} unavailable to ${who}: ${why}`, frame)
  }

  /** The keys a call from `caller` at `node` can reach (the same walk as the call itself). */
  private keys(node: Node, h: AnyHook, caller?: Frag): string[] {
    if (!h?.keyed)
      throw this.error('INVALID', `keys() of ${h?.id}, which is not a keyed hook`, {
        hook: h?.id,
        scope: node.info.path,
        phase: 'call',
      })
    return [...new Set(this.tapsFor(node, h, undefined, caller).map((t) => t.key!))]
  }

  // ---------------------------------------------------------------- plugin lifecycle
  ranked(): Rec[] {
    return [...this.plugins.values()].sort((a, b) => a.rank - b.rank)
  }
  /**
   * Rank from the installed declarations only, never from a batch that is still staging (G13). They have no cycle:
   * they change only by a whole batch that validate() checked (use() writes the members that are not live, commit()
   * the upgrades, never both in one batch) and by remove(), and taking a plugin out of an acyclic order leaves it acyclic.
   */
  private rank() {
    const { order } = computeOrder(new Map([...this.plugins].map(([n, r]) => [n, r.spec])))
    for (const r of this.plugins.values()) r.rank = order.indexOf(r.name)
  }

  /**
   * Checks a batch against the prospective installed set: each member as read at use() (spec.ts), then the batch as a
   * whole. Nothing changes if one fails. Returns the members and the prospective order.
   */
  private validate(batch: readonly Read[]): { specs: PluginSpec[]; order: string[] } {
    const reject = (name: string, code: ErrorCode, why: string): never => {
      this.rejected.set(name, why)
      throw this.error(code, why, { plugin: name, phase: 'validate' })
    }
    const specs = batch.map((r) => {
      if ('refused' in r) return reject(r.refused.name, r.refused.code, r.refused.why)
      if (batch.filter((x) => readName(x) === r.spec.name).length > 1)
        reject(r.spec.name, 'CONFLICT', `plugin ${r.spec.name} appears twice in one batch`)
      return r.spec
    })
    this.refuseMixed(specs, reject)
    const next = new Map([...this.plugins].map(([n, r]) => [n, r.spec]))
    for (const spec of specs) next.set(spec.name, spec)
    refuseClashes(next, reject)
    const { order, cycle } = computeOrder(next)
    return { specs, order: cycle ? reject(cycle[0], 'CYCLE', `ordering cycle: ${cycle.join(' → ')}`) : order }
  }

  /**
   * A batch either upgrades live plugins, which stage and commit together, or gives plugins that are not live their
   * new objects (§3.5). Mixed, the commit would rank the upgrades against declarations it has not written yet.
   */
  private refuseMixed(list: readonly PluginSpec[], reject: (name: string, code: ErrorCode, why: string) => never) {
    const running = list.find((d) => this.plugins.get(d.name)?.live)
    const idle = list.find((d) => !this.plugins.get(d.name)?.live)
    if (running && idle)
      reject(
        idle.name,
        'INVALID',
        `a batch upgrades running plugins or gives plugins that are not running a new object, not both: ${idle.name} is not running, ${running.name} is; use() them separately`,
      )
  }

  /** Requirements that gate activation (setup may need them). An active plugin is never torn down for them. */
  private unmet(spec: PluginSpec): string[] {
    const why: string[] = []
    for (const d of spec.deps) {
      if (d.kind === 'plugin') {
        const r = this.plugins.get(d.id)
        if (!r) why.push(`missing plugin ${d.id}`)
        else if (!r.live) why.push(`plugin ${d.id} is ${this.idle(r)}`)
      } else {
        const p = this.providerOf(d.id)
        if (!p) why.push(`missing provider for service ${d.id}`)
        else if (!p.live) why.push(`provider ${p.name} of service ${d.id} is ${this.idle(p)}`)
      }
    }
    return why
  }
  /**
   * Non-gating problems of a live generation: taps on hooks that no active plugin publishes (as that kind). `optional`
   * may let a publisher be away, never be live with another kind (publisherOptional()).
   */
  private soft(live: Gen): string[] {
    const why = new Set<string>()
    for (const f of live.frags)
      for (const t of f.taps) {
        if (this.host.members[t.hook.id]) continue
        const pub = this.publisherOf(t.hook.id)
        if (!pub?.rec.live && publisherOptional(live.spec.optional, t.hook.id, pub?.rec.name)) continue
        this.tapProblem(t, pub, why)
      }
    return [...why]
  }
  /** What is wrong with one tap on a published hook: no publisher, an inactive one, or one that publishes another kind. */
  private tapProblem(t: TapRec, pub: { rec: Rec; hook: AnyHook } | undefined, why: Set<string>) {
    if (!pub) why.add(`taps ${t.hook.id}, which no installed plugin publishes`)
    else if (!pub.rec.live) why.add(`taps ${t.hook.id}, but its publisher ${pub.rec.name} is ${this.idle(pub.rec)}`)
    else if (pub.hook.kind !== t.hook.kind || pub.hook.keyed !== t.hook.keyed)
      why.add(`taps ${t.hook.id} as ${kindOf(t.hook)}, but ${pub.rec.name} publishes it as ${kindOf(pub.hook)}`)
  }

  /**
   * A plugin's status, computed from its record and the others' whenever it is read; nothing stores it. Its reasons
   * name the state of the plugins it waits for through idle(), which reads their records alone: no status is computed
   * from another one's, so a read costs one pass over its own requirements, however deep theirs go.
   */
  status(rec: Rec): Status {
    const live = rec.live
    return pluginStatus({
      closed: closing(this.root),
      enabled: rec.enabled,
      live: live !== undefined,
      failed: rec.failed,
      unmet: () => this.unmet(rec.spec),
      soft: () => (live ? this.soft(live) : []),
    })
  }
  /** The state of a plugin that is not live. What it waits for decides only its reason, never its state. */
  private idle(rec: Rec): PluginState {
    return pluginStatus({
      closed: closing(this.root),
      enabled: rec.enabled,
      live: false,
      failed: rec.failed,
      unmet: none,
      soft: none,
    }).state
  }

  /**
   * Activate, in rank order, every plugin that nothing keeps from activating, until none is left. It does not throw:
   * a failed activation is recorded on the plugin, so an operation that changed a record before evaluating keeps it.
   */
  private async evaluate(): Promise<void> {
    this.rank()
    for (;;) {
      const rec = this.ranked().find((r) => this.status(r).ready) // none once the kernel has closed
      if (!rec) return
      // The previous generation may still hold what this one needs (a port, a lock): let it finish retiring (bounded).
      // exclusive() normally waited already, outside the queue; this covers a retirement that began after that wait.
      while (this.involving(rec.name).length) await Promise.all(this.involving(rec.name))
      await this.activate(rec)
    }
  }

  private async activate(rec: Rec) {
    try {
      await this.swap([{ rec, spec: rec.spec }])
    } catch (e) {
      // The kernel closed while it staged: the plugin is disabled with the kernel, and nothing failed. Asked of the
      // kernel, not of the error: a setup may throw any code, SCOPE_CLOSED included.
      if (closing(this.root)) return
      const err = this.error(
        'ACTIVATION_FAILED',
        `activation of ${rec.name}@${rec.spec.version} failed and was rolled back: ${message(e)}`,
        { plugin: rec.name, scope: (e as KernelError).scope, phase: 'setup' },
        e,
      )
      rec.failed = rec.lastError = err.message
      this.onError(err)
    }
  }

  /**
   * Stage a new generation per item in every live scope (parents first), then commit them all in one
   * synchronous step. Scopes opened meanwhile build the staging generation themselves (see open()); the commit does
   * not wait for those builds, and one still running then goes on as the live version's (G10, §18.15). All or
   * nothing: any failure discards every staged fragment and leaves the live generations untouched.
   */
  private async swap(items: { rec: Rec; spec: PluginSpec }[]): Promise<void> {
    const gens = items.map(
      ({ rec, spec }): Gen => (rec.staging = { rec, spec, phase: { status: 'staging' }, frags: new Set() }),
    )
    try {
      for (let again = true; again;) {
        again = false
        for (const g of gens)
          for (const node of Array.from(this.live())) {
            // a snapshot: the loop awaits
            if (!this.needs(g, node) || this.fragOf(g, node)) continue // ensure() skips a scope that began closing
            again = true
            await this.ensure(g, node)
          }
        this.checkStaged(gens)
      }
    } catch (e) {
      for (const g of gens) await this.discard(g)
      throw e
    }
    this.commit(gens) // no await between the last check above and this synchronous commit
  }

  /** Fail a swap whose generations one failed to build, or that the kernel's close overtook. */
  private checkStaged(gens: Gen[]) {
    const failure = gens.find((g) => g.failure !== undefined)?.failure
    if (failure) throw failure
    if (closing(this.root)) throw this.error('SCOPE_CLOSED', 'kernel closed during the swap', { phase: 'lifecycle' })
  }

  private async discard(g: Gen) {
    await this.dispose(this.endGeneration(g, 'rollback'), 'rollback')
  }

  /**
   * The one way a generation stops being live (it retires: upgrade, disable, close) or staging (it is discarded: rollback).
   * Its record lets go of it, and its fragments come off the books, returned for disposal.
   */
  private endGeneration(g: Gen, reason: DisposeReason): Frag[] {
    g.phase = ended(g.phase, reason)
    if (g.phase.status === 'retiring') g.rec.live = undefined
    else g.rec.staging = undefined
    return [...g.frags].map((f) => this.take(f, reason))
  }

  /** The swap. Synchronous: a call starts either before it (old generation only) or after it (new only). */
  private commit(gens: Gen[]) {
    const old: Frag[] = []
    for (const g of gens) {
      const rec = g.rec
      if (rec.live) old.push(...this.endGeneration(rec.live, 'upgrade'))
      g.phase = committed(g.phase)
      for (const f of g.frags) f.node.failed.delete(rec.name) // this version built here: an earlier version's isolated failure is history
      rec.live = g
      rec.staging = undefined
      rec.spec = g.spec
    }
    this.rank()
    if (old.length) this.retire(old, [], 'upgrade', `retiring ${gens.map((g) => g.rec.name).join(', ')} (upgrade)`)
  }

  /** Background: wait for calls holding `frags` (bounded, then abort them), then dispose deepest-first. */
  private retire(frags: Frag[], calls: Call[], reason: DisposeReason, why: string, drained?: () => void) {
    const left = new Map(frags.map((f) => [f, reason]))
    // Detached from the lifecycle operation that started it: dispose() may itself request lifecycle work.
    const job = this.lifecycle.exit(async () => {
      const pending = [...new Set([...calls, ...frags.flatMap((f) => [...f.holders])])]
      const all = Promise.all(pending.map((c) => c.done))
      if (pending.length && !(await within(all, this.drainMs))) {
        for (const c of pending)
          c.ctrl.abort(
            this.error('ABORTED', `${c.hook} aborted after ${String(this.drainMs)}ms drain: ${why}`, {
              scope: c.node.info.path,
              phase: 'lifecycle',
            }),
          )
        await all
      }
      drained?.()
      await this.dispose(frags, reason, (f) => left.delete(f))
    })
    this.track(
      frags.map((f) => f.gen.rec.name),
      left,
      job,
    )
  }

  private track(names: Iterable<string>, frags: Map<Frag, DisposeReason>, done: Promise<void>) {
    const r: Retirement = { names: new Set(names), frags, done }
    this.retirements.add(r)
    void done.finally(() => this.retirements.delete(r))
  }

  /** What is still being retired for plugin `name`. */
  private involving(name: string): Promise<void>[] {
    return [...this.retirements].filter((r) => r.names.has(name)).map((r) => r.done)
  }

  /**
   * Dispose fragments taken off the books, deepest first. One still being built (cancelled) is disposed once its build
   * ends, which for a taken build never rejects (a build fails only while it is on the books, and leaves them then).
   */
  private async dispose(frags: Frag[], reason: DisposeReason, done: (f: Frag) => void = () => undefined) {
    for (const f of frags.sort(deepestFirst)) {
      await f.ready
      await this.release(f, reason)
      done(f)
    }
  }

  private get(name: string): Rec {
    const r = this.plugins.get(name)
    if (!r)
      throw this.error('UNKNOWN_PLUGIN', `no installed plugin named ${name}`, { plugin: name, phase: 'lifecycle' })
    return r
  }

  private use(input: readonly AnyPlugin[]): Promise<PluginStatus[]> {
    // Read now: a plugin object changed after use() changes nothing (X11d).
    const batch = input.map((p) => readPlugin(this.host.members, p))
    return this.exclusive(
      'use',
      async () => {
        if (closing(this.root)) throw this.error('SCOPE_CLOSED', 'kernel is closed', { phase: 'lifecycle' })
        const { specs, order } = this.validate(batch)
        for (const spec of specs) this.rejected.delete(spec.name)
        // validate() let through upgrades of live plugins only, or members that are not live only.
        // Upgrades stage and commit together, sorted by the prospective order (not applied yet). Records change only
        // after they succeed, so a failed batch changes nothing (G3).
        const upgrades = this.upgradesOf(specs)
        if (nonEmpty(upgrades)) {
          upgrades.sort((a, b) => order.indexOf(a.rec.name) - order.indexOf(b.rec.name))
          try {
            await this.swap(upgrades)
          } catch (e) {
            const versions = upgrades.map((u) => `${u.rec.name}@${u.rec.spec.version}→${u.spec.version}`).join(', ')
            const err = this.error(
              'UPGRADE_FAILED',
              `upgrade of ${versions} rolled back; old version(s) still active: ${message(e)}`,
              {
                plugin: (e as KernelError).plugin ?? upgrades[0].rec.name,
                scope: (e as KernelError).scope,
                phase: 'upgrade',
              },
              e,
            )
            for (const u of upgrades) u.rec.lastError = err.message
            this.onError(err)
            throw err
          }
        } else
          for (const spec of specs) {
            // Installed, or (inactive, failed or disabled) given the new object and enabled again.
            const rec = this.plugins.get(spec.name)
            if (!rec) this.plugins.set(spec.name, { name: spec.name, spec, enabled: true, rank: 0, errors: 0 })
            else Object.assign(rec, { spec, enabled: true, failed: undefined })
          }
        await this.evaluate()
        return this.statuses(specs.map((s) => s.name))
      },
      batch.map(readName),
    )
  }

  /** The members of a batch that upgrade a live plugin, each with its record. */
  private upgradesOf(specs: PluginSpec[]): { rec: Rec; spec: PluginSpec }[] {
    return specs
      .filter((s) => this.plugins.get(s.name)?.live)
      .map((spec) => ({ rec: this.plugins.get(spec.name)!, spec }))
  }

  private enable(name: string): Promise<PluginStatus> {
    return this.exclusive(
      'enable',
      async () => {
        const rec = this.get(name)
        Object.assign(rec, { enabled: true, failed: undefined })
        await this.evaluate()
        return first(this.statuses([name]))
      },
      [name],
    )
  }

  /** Where the named plugins ended up. A failed one rejects the operation (ACTIVATION_FAILED); an inactive one says why. */
  private statuses(names: string[]): PluginStatus[] {
    const out = names.map((n) => {
      const r = this.plugins.get(n)!
      return { name: n, version: r.spec.version, ...outward(this.status(r)) }
    })
    const failed = out.find((s) => s.state === 'failed')
    if (failed)
      throw this.error('ACTIVATION_FAILED', failed.reason ?? 'activation failed', {
        plugin: failed.name,
        phase: 'setup',
      })
    return out
  }

  private disable(name: string, forget: boolean): Promise<void> {
    return this.exclusive(forget ? 'remove' : 'disable', () => {
      const rec = this.get(name)
      rec.enabled = false
      if (rec.live) this.retire(this.endGeneration(rec.live, 'disable'), [], 'disable', `retiring ${name} (disable)`)
      // Nothing to evaluate: taking a plugin away lets no other activate (a service has one provider). remove() ranks
      // the plugins left, so that an order the removed one imposed between them is gone.
      if (forget) {
        this.plugins.delete(name)
        this.rank()
      }
      return Promise.resolve()
    })
  }
}

/** Refuse a prospective installed set in which two plugins publish one hook, or provide one service. */
function refuseClashes(
  next: ReadonlyMap<string, PluginSpec>,
  reject: (name: string, code: ErrorCode, why: string) => never,
) {
  const publishers = new Map<string, string>()
  const providers = new Map<string, string>()
  for (const [name, spec] of next) {
    for (const h of spec.publishes) {
      if (publishers.has(h.id))
        reject(name, 'CONFLICT', `hook ${h.id} is published by both ${String(publishers.get(h.id))} and ${name}`)
      publishers.set(h.id, name)
    }
    for (const id of spec.provides) {
      if (providers.has(id))
        reject(name, 'CONFLICT', `service ${id} is provided by both ${String(providers.get(id))} and ${name}`)
      providers.set(id, name)
    }
  }
}

/**
 * Whether `optional` lets a tap's publisher be away (§4.2): listing the hook lets it be missing or not live, naming the
 * publisher lets it be installed but not live. A live publisher of another kind means the code is wrong, and nothing
 * excuses that: soft() asks only about a publisher that is not live.
 */
function publisherOptional(optional: PluginSpec['optional'], hook: string, publisher: string | undefined): boolean {
  return optional.some((o) => (o.kind === 'hook' && o.id === hook) || (o.kind === 'plugin' && o.id === publisher))
}

/** A hook's kind as a reason names it: `parallel`, or `keyed parallel`. */
function kindOf(h: AnyHook): string {
  return h.keyed ? `keyed ${h.kind}` : h.kind
}

/** Append the taps of `f` on hook `h` as declared (same kind and keying), of key `key`, or of every key without one. */
function addTaps(out: TapRec[], f: Frag, h: AnyHook, key: string | undefined) {
  for (const t of f.taps)
    if (
      t.hook.id === h.id &&
      (key === undefined || t.key === key) &&
      t.hook.kind === h.kind &&
      t.hook.keyed === h.keyed
    )
      out.push(t)
}
