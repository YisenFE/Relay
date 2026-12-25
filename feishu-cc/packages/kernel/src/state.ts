// The kernel's state machines: the moves a scope, a fragment and a generation may make. Pure: the runtime applies
// them, and a move the table does not allow is a bug in the kernel, thrown as one, never a quiet no-op.
import type { DisposeReason } from './api.ts'

/** A scope: opening while its fragments are built (already its parent's child), open once built, closing from close() on. */
export type ScopeState = 'opening' | 'open' | 'closing'

type Moves<S extends string> = Readonly<Record<S, readonly S[]>>

const SCOPE: Moves<ScopeState> = { opening: ['open', 'closing'], open: ['closing'], closing: [] }

function move<S extends string>(what: string, moves: Moves<S>, from: S, to: S): S {
  if (!moves[from].includes(to)) throw new Error(`kernel bug: a ${what} moved from ${from} to ${to}`)
  return to
}

export function moveScope(from: ScopeState, to: ScopeState): ScopeState {
  return move('scope', SCOPE, from, to)
}

/**
 * A fragment: building while its handler runs, then built (on the books of its scope and generation) or abandoned (the
 * handler failed). A built one is retired when it comes off the books. One taken off the books while it builds is
 * cancelled (its signal aborts), and retired once its build ends, however it ends. Retired and abandoned ones are
 * disposed, once.
 */
export type FragState = 'building' | 'built' | 'abandoned' | 'cancelled' | 'retired' | 'disposed'

const FRAGMENT: Moves<FragState> = {
  building: ['built', 'abandoned', 'cancelled'],
  built: ['retired'],
  abandoned: ['disposed'],
  cancelled: ['retired'],
  retired: ['disposed'],
  disposed: [],
}

export function moveFragment(from: FragState, to: FragState): FragState {
  return move('fragment', FRAGMENT, from, to)
}

/**
 * A generation: staging while it builds aside, live once committed, then retiring (it served calls, so it drains first)
 * or discarded (it never did). The reason it ended exists only once it has ended.
 */
export type GenPhase =
  | { readonly status: 'staging' }
  | { readonly status: 'live' }
  | { readonly status: 'retiring'; readonly end: Exclude<DisposeReason, 'rollback'> }
  | { readonly status: 'discarded'; readonly end: 'rollback' }

export function committed(phase: GenPhase): GenPhase {
  if (phase.status !== 'staging') throw new Error(`kernel bug: a ${phase.status} generation was committed`)
  return { status: 'live' }
}

/** A staging generation ends by rollback only; a live one by anything else (upgrade, disable, close). */
export function ended(phase: GenPhase, reason: DisposeReason): GenPhase {
  if (phase.status === 'staging' && reason === 'rollback') return { status: 'discarded', end: reason }
  if (phase.status === 'live' && reason !== 'rollback') return { status: 'retiring', end: reason }
  throw new Error(`kernel bug: a ${phase.status} generation ended by ${reason}`)
}

export type PluginState = 'active' | 'degraded' | 'inactive' | 'failed' | 'disabled'

/**
 * What a plugin's status follows from. `unmet` and `soft` give the reasons of the two checks in runtime.ts, in order;
 * they are asked only when the facts before them leave the status open (a closed kernel or a disable decides it alone).
 */
export interface StatusFacts {
  closed: boolean
  enabled: boolean
  live: boolean
  failed?: string | undefined
  unmet(): readonly string[]
  soft(): readonly string[]
}

/** A plugin's status. `ready`: nothing keeps it from activating, so the operation in progress activates it next. */
export interface Status {
  state: PluginState
  reason?: string
  ready?: true
}

export function pluginStatus(f: StatusFacts): Status {
  if (f.closed) return { state: 'disabled', reason: 'kernel closed' }
  if (!f.enabled) return { state: 'disabled' }
  if (f.live) {
    const why = [...f.unmet(), ...f.soft()]
    return why.length ? { state: 'degraded', reason: why.join('; ') } : { state: 'active' }
  }
  if (f.failed !== undefined) return { state: 'failed', reason: f.failed }
  const unmet = f.unmet()
  if (unmet.length) return { state: 'inactive', reason: unmet.join('; ') }
  return { state: 'inactive', reason: 'activating', ready: true }
}

/** A status as the public API shows it: its state, and its reason if it has one. */
export const outward = ({ state, reason }: Status): { state: PluginState; reason?: string } =>
  reason === undefined ? { state } : { state, reason }
