// Introspection (§10): explain(), the runtime's records as plain data, computed whenever it is called.
import type { AnyHook, DisposeReason, ErrorPolicy, Host, Kind, Members } from './api.ts'
import { orderTaps } from './order.ts'
import { HOST, type Call, type Frag, type Gen, type Node, type Rec, type Retirement, type TapRec } from './records.ts'
import { outward, type PluginState, type Status } from './state.ts'

export interface Explain {
  plugins: {
    name: string
    version: string
    state: PluginState
    reason?: string
    rank: number
    deps: string[]
    publishes: string[]
    provides: string[]
    errors: number
    lastError?: string
    inflight: number
    unresolved?: string[]
  }[]
  hooks: {
    id: string
    owner: string
    ownerState?: PluginState
    kind: Kind
    keyed: boolean
    errors: ErrorPolicy
    keys: string[]
  }[]
  taps: { hook: string; plugin: string; order: 'pre' | 'normal' | 'post'; scope: string; key?: string }[]
  services: { token: string; provider?: string; providerState?: PluginState; consumers: string[]; boundAt: string[] }[]
  scopes: ScopeJSON
  inflight: { id: number; hook: string; scope: string; ms: number; plugins: string[] }[]
  retiring: { plugin: string; version: string; scope: string; reason: DisposeReason; heldBy: number }[]
  rejected: { name: string; reason: string }[]
}
export interface ScopeJSON {
  kind: string
  name: string
  path: string
  fragments: string[]
  resources: string[]
  failed: { plugin: string; reason: string }[]
  inflight: number
  children: ScopeJSON[]
}

/** What explain() reads of the runtime: its records, and four of its queries, so that it shows what calls see. */
export interface Books {
  readonly host: Host<Members>
  readonly plugins: ReadonlyMap<string, Rec>
  readonly calls: ReadonlySet<Call>
  readonly retirements: ReadonlySet<Retirement>
  readonly rejected: ReadonlyMap<string, string>
  readonly root: Node
  ranked(): Rec[]
  status(rec: Rec): Status
  live(): Generator<Node>
  visible(f: Frag, viewer: Gen | undefined): boolean
}

const ORDER = ['pre', 'normal', 'post'] as const

export function explain(rt: Books): Explain {
  const now = Date.now()
  const recs = rt.ranked()
  const statuses = recs.map((r) => ({ r, status: rt.status(r) })) // once per plugin per explain()
  const allTaps: TapRec[] = []
  for (const n of rt.live()) for (const f of shown(rt, n)) allTaps.push(...f.taps)
  return {
    plugins: statuses.map(({ r, status }) => pluginJSON(rt, r, status)),
    hooks: [
      ...Object.values(rt.host.members)
        .filter((m): m is AnyHook => m.type === 'hook')
        .map((h) => hookJSON(allTaps, h, HOST)),
      ...statuses.flatMap(({ r, status }) => r.spec.publishes.map((h) => hookJSON(allTaps, h, r.name, status.state))),
    ],
    taps: allTaps.sort(byHookThenOrder).map(tapJSON),
    services: servicesJSON(rt, recs, statuses),
    scopes: scopeJSON(rt, rt.root),
    inflight: [...rt.calls].map((c) => ({
      id: c.id,
      hook: c.hook,
      scope: c.node.info.path,
      ms: now - c.started,
      plugins: [...new Set([...c.holds].map((f) => f.gen.rec.name))],
    })),
    retiring: [...rt.retirements]
      .flatMap((r) => [...r.frags])
      .map(([f, reason]) => ({
        plugin: f.gen.rec.name,
        version: f.gen.spec.version,
        scope: f.node.info.path,
        reason,
        heldBy: f.holders.size,
      })),
    rejected: [...rt.rejected].map(([name, reason]) => ({ name, reason })),
  }
}

/** The fragments explain() shows in a scope, by rank. Fragments that register nothing (a setup() that returns nothing) are bookkeeping only. */
function shown(rt: Books, n: Node): Frag[] {
  return [...n.frags]
    .filter((f) => rt.visible(f, undefined) && (f.taps.length || f.services.size || f.resources.length || f.dispose))
    .sort((a, b) => a.gen.rec.rank - b.gen.rec.rank)
}

/** How many calls in flight hold a fragment of plugin `name`. */
function holdersOf(rt: Books, name: string): number {
  return [...rt.calls].filter((c) => [...c.holds].some((f) => f.gen.rec.name === name)).length
}

function pluginJSON(rt: Books, r: Rec, status: Status): Explain['plugins'][number] {
  // Plugin names this one refers to without requiring them (order, optional): a typo shows up here.
  const named = [
    ...r.spec.before,
    ...r.spec.after,
    ...r.spec.optional.filter((o) => o.kind === 'plugin').map((o) => o.id),
  ]
  const unresolved = [...new Set(named)].filter((n) => !rt.plugins.has(n))
  return {
    name: r.name,
    version: r.spec.version,
    ...outward(status),
    rank: r.rank,
    deps: r.spec.deps.map((d) => (d.kind === 'plugin' ? d.id : `service:${d.id}`)),
    publishes: r.spec.publishes.map((h) => h.id),
    provides: [...r.spec.provides],
    errors: r.errors,
    ...(r.lastError ? { lastError: r.lastError } : {}),
    inflight: holdersOf(rt, r.name),
    ...(unresolved.length ? { unresolved } : {}),
  }
}

/** Every service provided, with where it is bound, then every service consumed that nobody provides. */
function servicesJSON(rt: Books, recs: Rec[], statuses: { r: Rec; status: Status }[]): Explain['services'] {
  const services: Explain['services'] = []
  for (const { r, status } of statuses)
    for (const id of r.spec.provides)
      services.push({
        token: id,
        provider: r.name,
        providerState: status.state,
        consumers: consumersOf(recs, id),
        boundAt: boundAt(rt, r, id),
      })
  for (const r of recs)
    for (const d of [...r.spec.deps, ...r.spec.optional])
      if (d.kind === 'service' && !services.some((s) => s.token === d.id))
        services.push({ token: d.id, consumers: consumersOf(recs, d.id), boundAt: [] })
  return services
}

/** The scopes where plugin `r` binds service `id`, as explain() shows them. */
function boundAt(rt: Books, r: Rec, id: string): string[] {
  return [...rt.live()]
    .filter((n) => shown(rt, n).some((f) => f.gen.rec === r && f.services.has(id)))
    .map((n) => n.info.path)
}

function scopeJSON(rt: Books, n: Node): ScopeJSON {
  return {
    ...n.info,
    fragments: shown(rt, n).map((f) => f.gen.rec.name),
    resources: shown(rt, n).flatMap((f) => f.resources.map((r) => `${f.gen.rec.name}:${r.key}`)),
    failed: [...n.failed].map(([plugin, reason]) => ({ plugin, reason })),
    inflight: n.calls.size,
    children: [...n.children].filter((c) => c.state !== 'opening').map((c) => scopeJSON(rt, c)),
  }
}

/** A hook as explain() lists it, with the keys its taps (explain()'s `allTaps`) are on, in call order. */
function hookJSON(allTaps: TapRec[], h: AnyHook, owner: string, ownerState?: PluginState): Explain['hooks'][number] {
  return {
    id: h.id,
    owner,
    ...(ownerState ? { ownerState } : {}),
    kind: h.kind,
    keyed: h.keyed,
    errors: h.errors,
    keys: keysOf(allTaps, h.id),
  }
}

function keysOf(allTaps: TapRec[], id: string): string[] {
  const keyed = allTaps.filter((t): t is TapRec & { key: string } => t.hook.id === id && t.key !== undefined)
  return [...new Set(orderTaps(keyed).map((t) => t.key))]
}

/** The plugins that declare service `id` in deps or optional. */
function consumersOf(recs: Rec[], id: string): string[] {
  return recs
    .filter((c) => [...c.spec.deps, ...c.spec.optional].some((d) => d.kind === 'service' && d.id === id))
    .map((c) => c.name)
}

/** explain().taps' order: by hook, then as a call orders them (group, rank, depth). */
function byHookThenOrder(a: TapRec, b: TapRec): number {
  return a.hook.id.localeCompare(b.hook.id) || a.group - b.group || a.rank - b.rank || a.depth - b.depth
}

function tapJSON(t: TapRec): Explain['taps'][number] {
  return {
    hook: t.hook.id,
    plugin: t.plugin,
    order: ORDER[t.group],
    scope: t.frag.node.info.path,
    ...(t.key !== undefined ? { key: t.key } : {}),
  }
}
