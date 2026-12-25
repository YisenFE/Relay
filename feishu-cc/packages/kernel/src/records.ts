// The runtime's records: plugin records, generations, fragments (one generation's registrations in one scope), the
// scope tree, hook calls and retirements. Types only, and the name a hook call from the host goes by; runtime.ts
// moves them, explain.ts reads them.
import type { DisposeReason, KernelError, ScopeInfo, ScopeKind } from './api.ts'
import type { Ordered } from './order.ts'
import type { PluginSpec, TapDecl } from './spec.ts'
import type { FragState, GenPhase, ScopeState } from './state.ts'

/** The caller of a hook call the host makes, as frames and explain() name it. */
export const HOST = '#host'

export interface Rec {
  name: string
  spec: PluginSpec
  enabled: boolean
  live?: Gen | undefined
  staging?: Gen | undefined
  /** Why its last activation failed; cleared when it is given a new object or enabled again. */
  failed?: string | undefined
  rank: number
  errors: number
  lastError?: string
}
/** One plugin object in action: a new object for the same name is a new generation. Visibility to calls is decided by `phase` alone. */
export interface Gen {
  rec: Rec
  spec: PluginSpec
  phase: GenPhase
  frags: Set<Frag>
  failure?: KernelError
}
/**
 * One generation's registrations in one scope: the unit of build, retirement and disposal. It is on the books of its
 * scope and generation from the moment its build starts, so whatever ends either takes it, built or not.
 */
export interface Frag {
  gen: Gen
  node: Node
  taps: TapRec[]
  services: Map<string, Record<string, unknown>>
  resources: Res[]
  dispose?: (reason: DisposeReason) => unknown
  holders: Set<Call>
  ctrl: AbortController
  state: FragState
  /**
   * Settles when its build ends: fulfilled once built, or once its build, taken while it ran (cancelled), has ended and
   * the fragment retired; rejected (with the setup error) once abandoned and disposed.
   */
  ready: Promise<undefined>
  /** While a staging generation builds here: the live generation's fragment, whose resources it may adopt. */
  prev?: Frag | undefined
}
/** A resource value. Every fragment that adopted it holds it; the last one to be disposed closes it (G4). */
export interface Cell {
  value: unknown
  holders: number
}
export interface Res {
  key: string
  cell: Cell
  close?: ((value: unknown) => unknown) | undefined
}
export interface TapRec extends Ordered, TapDecl {
  frag: Frag
}
export interface Node {
  kind: ScopeKind
  info: ScopeInfo
  depth: number
  data: unknown
  parent?: Node | undefined
  /** Opening ones too: a close() of this scope reaches a child still opening. */
  children: Set<Node>
  frags: Set<Frag>
  failed: Map<string, string>
  calls: Set<Call>
  ctrl: AbortController
  state: ScopeState
}
/**
 * A disposal in progress, on the one book that settled(), explain().retiring and the wait before re-activation read:
 * fragments draining, then disposed (each leaves `frags` once disposed, one still being built once its build ends).
 * `names` are the plugins involved: a name outlives its record across remove() then use() (G15).
 */
export interface Retirement {
  names: ReadonlySet<string>
  frags: Map<Frag, DisposeReason>
  done: Promise<void>
}
export interface Call {
  id: number
  hook: string
  node: Node
  started: number
  ctrl: AbortController
  holds: Set<Frag>
  done: Promise<void>
  finish(): void
}
