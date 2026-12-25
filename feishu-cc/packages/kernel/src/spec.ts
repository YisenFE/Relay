// What a plugin declares, read once where it enters. use() reads each plugin object into a PluginSpec and the kernel
// never reads the object again (§4.1); a fragment that a handler returns is read the same way when its build runs
// (§4.3). Everything here is pure: it reads its input and the host's members, and refuses with the message the
// author sees.
import {
  isKernelError,
  KernelError,
  PLUGIN_FIELDS,
  tap,
  type AnyHook,
  type Binding,
  type ErrorCode,
  type Members,
  type Service,
} from './api.ts'
import type { Group } from './order.ts'

/** A function a plugin supplied: a handler, a setup, a scope handler or a dispose. */
export type Callable = (...args: readonly unknown[]) => unknown
type Obj = Readonly<Record<string, unknown>>

/** A plugin by name, a service by id, or (in `optional` only) a hook by id, as declared. */
export interface Ref<K extends 'plugin' | 'service' | 'hook' = 'plugin' | 'service' | 'hook'> {
  readonly kind: K
  readonly id: string
}

/** One handler for one hook. `group`: 0 pre, 1 normal, 2 post. */
export interface TapDecl {
  readonly hook: AnyHook
  readonly key?: string | undefined
  readonly fn: Callable
  readonly group: Group
}

/** What a plugin object, or a fragment a handler returned, registers in its scope. */
export interface Registrations {
  readonly taps: readonly TapDecl[]
  readonly services: ReadonlyMap<string, Obj>
  readonly dispose?: Callable
}

export interface PluginSpec {
  readonly name: string
  readonly version: string
  /** Required, in declaration order: plugins by name, services by id. */
  readonly deps: readonly Ref<'plugin' | 'service'>[]
  readonly optional: readonly Ref[]
  readonly before: readonly string[]
  readonly after: readonly string[]
  readonly publishes: readonly AnyHook[]
  /** The services it provides, by id: declared by a token, or bound on the plugin object by provide(). */
  readonly provides: readonly string[]
  /** The plugin object's own taps and bindings, registered at the root beside what setup() returns. */
  readonly root: Registrations
  readonly setup?: Callable | undefined
  /** Scope handlers, by scope kind id. */
  readonly scopes: ReadonlyMap<string, Callable>
}

/** Why use() refuses a plugin object: the name to list in explain().rejected, the code and the message. */
export interface Refusal {
  readonly name: string
  readonly code: ErrorCode
  readonly why: string
}
export type Read = { readonly spec: PluginSpec } | { readonly refused: Refusal }

/** Where a declaration is read, for its errors: a plugin object is refused at use(), a fragment fails its build. */
interface Site {
  readonly members: Members
  readonly name: string
  readonly scope: string
  readonly isPlugin: boolean
}

export function isFn(v: unknown): v is Callable {
  return typeof v === 'function'
}
function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === 'object'
}
function isList(v: unknown): v is readonly unknown[] {
  return Array.isArray(v)
}
function isKind(v: unknown, type: string): v is Obj {
  return isObj(v) && v['type'] === type
}
function isHook(v: unknown): v is AnyHook {
  return isKind(v, 'hook')
}
function isService(v: unknown): v is Service {
  return isKind(v, 'service')
}
function isBinding(v: unknown): v is Binding {
  return isKind(v, 'binding')
}
/**
 * What an error says, for a message: its `message` when that is a string, else the value as shown() shows it. It never
 * throws, whatever was thrown: a revoked Proxy, a trap or a getter that throws (§9.3).
 */
export function message(e: unknown): string {
  let said: unknown = e
  try {
    if (e instanceof Error) said = e.message
  } catch {
    // A revoked Proxy, or a getPrototypeOf trap or a message getter that throws: the value itself is shown.
  }
  return shown(said)
}

function bad(site: Site, why: string): never {
  throw new KernelError('INVALID', `${site.name}: ${why}`, {
    plugin: site.name,
    scope: site.scope,
    phase: site.isPlugin ? 'validate' : 'setup',
  })
}

/** The name a read plugin object goes by, refused or not. */
export function readName(r: Read): string {
  return 'spec' in r ? r.spec.name : r.refused.name
}

/** Reads a plugin object into its spec, or into the reason use() refuses it. It never throws, whatever the object is. */
export function readPlugin(members: Members, p: unknown): Read {
  let name: unknown
  try {
    const o: Obj = isObj(p) ? p : {}
    name = o['name']
    if (typeof name !== 'string' || !/^[^#\s]+$/.test(name))
      return { refused: { name: shown(name), code: 'INVALID', why: `a plugin needs a name (no '#' or spaces)` } }
    const version = o['version']
    if (typeof version !== 'string' || version === '')
      return { refused: { name, code: 'INVALID', why: `plugin ${name} needs a version: a non-empty string` } }
    return { spec: parseSpec({ members, name, scope: 'root', isPlugin: true }, version, o) }
  } catch (e) {
    // A refusal of ours, or whatever the object's getters or its own `taps` callback threw.
    return { refused: { name: shown(name), code: isKernelError(e) ? e.code : 'INVALID', why: message(e) } }
  }
}

/** A value as a string: as String() shows it, else as Object.prototype.toString does, else a constant. It never throws. */
function shown(v: unknown): string {
  try {
    return String(v)
  } catch {
    try {
      return Object.prototype.toString.call(v)
    } catch {
      return '[unprintable value]' // a revoked Proxy, or a Symbol.toStringTag that throws
    }
  }
}

function parseSpec(site: Site, version: string, o: Obj): PluginSpec {
  const provides = declaredServices(o['provides'])
  const { scopes, ...root } = readEntries(site, o, provides, new Set())
  return {
    name: site.name,
    version,
    root,
    provides,
    scopes,
    deps: requirements(site, o['deps'], provides),
    optional: list(site, 'optional', o['optional']).map((d) => reference(site, d)),
    publishes: published(site, o['publishes']),
    before: names(site, 'before', o['before']),
    after: names(site, 'after', o['after']),
    setup: setupOf(site, o['setup']),
  }
}

/** The ids of the services a `provides` list declares; its malformed entries are refused by readEntries(). */
function declaredServices(v: unknown): string[] {
  return (isList(v) ? v : []).flatMap((p) => (isBinding(p) ? [p.service.id] : isService(p) ? [p.id] : []))
}

function list(site: Site, field: string, v: unknown): readonly unknown[] {
  if (v === undefined) return []
  return isList(v) ? v : bad(site, `'${field}' must be an array`)
}

/** `deps`, read. A requirement of the plugin itself would wait for itself forever: refused (§18.14). */
function requirements(site: Site, v: unknown, provides: readonly string[]): Ref<'plugin' | 'service'>[] {
  const deps = list(site, 'deps', v)
  const hook = deps.find(isHook)
  if (hook)
    bad(
      site,
      `a hook in deps (${hook.id}); a hook is tapped without its publisher from optional, and the publisher is required by its plugin name in deps`,
    )
  const refs = deps.map((d) => requirement(site, d))
  for (const d of refs) {
    if (d.kind === 'plugin' && d.id === site.name)
      bad(site, `deps names the plugin itself; a plugin needs no dependency on itself`)
    if (d.kind === 'service' && provides.includes(d.id))
      bad(
        site,
        `deps lists service ${d.id}, which the plugin provides itself; a plugin needs no dependency on its own service (list it in optional to reach it through ctx.use)`,
      )
  }
  return refs
}

function requirement(site: Site, d: unknown): Ref<'plugin' | 'service'> {
  if (typeof d === 'string') return { kind: 'plugin', id: d }
  return isService(d)
    ? { kind: 'service', id: d.id }
    : bad(site, `deps/optional entries are services, plugin names, or (optional only) hooks`)
}

function reference(site: Site, d: unknown): Ref {
  return isHook(d) ? { kind: 'hook', id: d.id } : requirement(site, d)
}

function published(site: Site, v: unknown): AnyHook[] {
  return list(site, 'publishes', v).map((h) => {
    if (!isHook(h)) return bad(site, `'publishes' entries must be hook handles`)
    if (Object.hasOwn(site.members, h.id))
      throw new KernelError('CONFLICT', `${site.name} publishes ${h.id}, which is a host member`, {
        plugin: site.name,
        phase: 'validate',
      })
    return h
  })
}

function names(site: Site, field: string, v: unknown): string[] {
  return list(site, field, v).map((n) => (typeof n === 'string' ? n : bad(site, `'${field}' entries are plugin names`)))
}

function setupOf(site: Site, v: unknown): Callable | undefined {
  if (v === undefined || isFn(v)) return v
  return bad(site, `'setup' must be a function`)
}

/** Reads what a handler returned at `scope` (§4.3). `bound` holds the services the root already binds there. */
export function readFragment(
  members: Members,
  spec: PluginSpec,
  scope: string,
  out: unknown,
  bound: ReadonlySet<string>,
): Registrations {
  const site = { members, name: spec.name, scope, isPlugin: false }
  return isObj(out)
    ? readEntries(site, out, spec.provides, bound)
    : bad(site, `a handler returned ${typeof out}; expected a fragment object`)
}

interface Entries {
  taps: TapDecl[]
  services: Map<string, Obj>
  dispose?: Callable
  /** A plugin object's scope handlers; a fragment has none. */
  scopes: Map<string, Callable>
}
/** What reading one key needs: the services the plugin declares, those the root already binds here, and the result. */
interface At {
  readonly declared: readonly string[]
  readonly bound: ReadonlySet<string>
  readonly into: Entries
}

/** The taps, bindings and dispose of a plugin object or a fragment, in the order of its keys; any other key is refused. */
function readEntries(site: Site, o: Obj, declared: readonly string[], bound: ReadonlySet<string>): Entries {
  const into: Entries = { taps: [], services: new Map(), scopes: new Map() }
  for (const [key, value] of Object.entries(o))
    if (value !== undefined) readEntry(site, key, value, { declared, bound, into })
  return into
}

function readEntry(site: Site, key: string, value: unknown, at: At) {
  const member: unknown = site.members[key]
  if (key === 'taps') readTapsCallback(site, value, at.into.taps)
  else if (key === 'provides') readBindings(site, value, at)
  else if (key === 'dispose') at.into.dispose = readDispose(site, value)
  else if (isHook(member)) readTaps(site, member, value, at.into.taps)
  else readOther(site, key, member, value, at.into.scopes)
}

/** A key that is neither a host hook nor a fragment field: on a plugin object, a scope handler or a plugin field. */
function readOther(site: Site, key: string, member: unknown, value: unknown, scopes: Map<string, Callable>) {
  if (!site.isPlugin) bad(site, `unknown key '${key}' (not a host hook or fragment field)`)
  if (!isKind(member, 'scope')) {
    if (!PLUGIN_FIELDS.has(key)) bad(site, `unknown key '${key}' (not a host hook, scope kind or plugin field)`)
  } else scopes.set(key, isFn(value) ? value : bad(site, `scope handler '${key}' must be a function`))
}

function readDispose(site: Site, value: unknown): Callable {
  if (site.isPlugin)
    bad(
      site,
      `'dispose' belongs in the fragment returned by setup() (where the resource is created), not on the plugin object`,
    )
  return isFn(value) ? value : bad(site, `'dispose' must be a function`)
}

function readTapsCallback(site: Site, value: unknown, into: TapDecl[]) {
  if (!isFn(value)) bad(site, `'taps' is a callback: taps: (tap) => [tap(hook, handler)]`)
  const specs = value(tap)
  if (!isList(specs)) bad(site, `'taps' must return an array of tap(hook, handler)`)
  for (const v of specs) {
    const { hook, value: taps } = tapSpec(site, v)
    if (Object.hasOwn(site.members, hook.id))
      bad(site, `'taps' is for published hooks; host hook '${hook.id}' is tapped by key: { ${hook.id}: handler }`)
    readTaps(site, hook, taps, into)
  }
}

function tapSpec(site: Site, v: unknown): { readonly hook: AnyHook; readonly value: unknown } {
  if (isKind(v, 'tap') && isHook(v['hook'])) return { hook: v['hook'], value: v['value'] }
  return bad(site, `'taps' entries must come from tap(hook, handler)`)
}

function readTaps(site: Site, h: AnyHook, value: unknown, into: TapDecl[]) {
  if (!h.keyed) {
    into.push(readTap(site, h, value))
    return
  }
  if (!isObj(value) || isFn(value['handler'])) bad(site, `${h.id} is keyed: tap it with { [key]: handler }`)
  for (const [key, v] of Object.entries(value)) into.push(readTap(site, h, v, key))
}

function readTap(site: Site, hook: AnyHook, v: unknown, key?: string): TapDecl {
  if (isFn(v)) return { hook, key, fn: v, group: 1 }
  if (!isObj(v) || !isFn(v['handler']))
    return bad(site, `tap on ${hook.id}${key ? `#${key}` : ''} must be a function or { handler, order? }`)
  return { hook, key, fn: v['handler'], group: groupOf(site, v['order']) }
}

function groupOf(site: Site, order: unknown): Group {
  if (order === undefined) return 1
  if (order === 'pre') return 0
  return order === 'post' ? 2 : bad(site, `order must be 'pre' or 'post'`)
}

function readBindings(site: Site, value: unknown, at: At) {
  if (!isList(value)) bad(site, `'provides' must be an array`)
  for (const p of value) {
    if (site.isPlugin && isService(p)) continue // a declaration; a fragment implements it
    if (!isBinding(p))
      bad(
        site,
        site.isPlugin
          ? `'provides' entries must be service tokens or provide(token, impl)`
          : `a fragment's 'provides' entries must be provide(token, impl)`,
      )
    bind(site, p, at)
  }
}

function bind(site: Site, p: Binding, at: At) {
  const id = p.service.id
  if (!at.declared.includes(id)) bad(site, `binds service ${id} without declaring it in the plugin's 'provides'`)
  if (at.bound.has(id) || at.into.services.has(id)) bad(site, `binds service ${id} twice in one scope`)
  const impl: Obj = isObj(p.impl) ? p.impl : {}
  const missing = p.service.methods.filter((m) => !isFn(impl[m]))
  if (missing.length) bad(site, `binds service ${id} without method(s) ${missing.join(', ')}`)
  at.into.services.set(id, impl)
}
