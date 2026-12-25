// The state machines of src/state.ts, move by move: each legal move returns its target, every other pair throws as a
// kernel bug. The public API cannot make an illegal move, so these are the only tests that reach the throw.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { DisposeReason } from '../src/api.ts'
import {
  committed,
  ended,
  moveFragment,
  moveScope,
  pluginStatus,
  type FragState,
  type GenPhase,
  type ScopeState,
  type StatusFacts,
} from '../src/state.ts'

function pairs<S extends string>(states: readonly S[]): [S, S][] {
  return states.flatMap((from) => states.map((to): [S, S] => [from, to]))
}

function assertMoves<S extends string>(
  what: string,
  states: readonly S[],
  legal: readonly string[],
  moveTo: (from: S, to: S) => S,
) {
  for (const [from, to] of pairs(states)) {
    if (legal.includes(`${from}→${to}`)) assert.equal(moveTo(from, to), to, `${from}→${to}`)
    else
      assert.throws(
        () => moveTo(from, to),
        { message: `kernel bug: a ${what} moved from ${from} to ${to}` },
        `${from}→${to}`,
      )
  }
}

test('ST-scope (§1 scope): a scope opens once and closes once, also while it is opening; it never reopens', () => {
  const states: ScopeState[] = ['opening', 'open', 'closing']
  assertMoves('scope', states, ['opening→open', 'opening→closing', 'open→closing'], moveScope)
})

test('ST-fragment (§1 fragment, §18.14): a fragment is built, abandoned or cancelled (taken while it builds) once, comes off the books once, and is disposed once', () => {
  const states: FragState[] = ['building', 'built', 'abandoned', 'cancelled', 'retired', 'disposed']
  assertMoves(
    'fragment',
    states,
    [
      'building→built',
      'building→abandoned',
      'building→cancelled',
      'built→retired',
      'cancelled→retired',
      'retired→disposed',
      'abandoned→disposed',
    ],
    moveFragment,
  )
})

const PHASES: GenPhase[] = [
  { status: 'staging' },
  { status: 'live' },
  { status: 'retiring', end: 'upgrade' },
  { status: 'discarded', end: 'rollback' },
]
const REASONS: DisposeReason[] = ['upgrade', 'disable', 'close', 'rollback']

test('ST-generation-commit (§1 generation, §8.3): only a staging generation is committed, and it becomes live', () => {
  for (const phase of PHASES) {
    if (phase.status === 'staging') assert.deepEqual(committed(phase), { status: 'live' })
    else assert.throws(() => committed(phase), { message: `kernel bug: a ${phase.status} generation was committed` })
  }
})

test('ST-generation-end (§1 generation, §6): a staging generation ends by rollback and is discarded; a live one ends by upgrade, disable or close and retires; an ended one never ends again', () => {
  for (const phase of PHASES)
    for (const reason of REASONS) {
      const end = () => ended(phase, reason)
      if (phase.status === 'staging' && reason === 'rollback')
        assert.deepEqual(end(), { status: 'discarded', end: 'rollback' })
      else if (phase.status === 'live' && reason !== 'rollback')
        assert.deepEqual(end(), { status: 'retiring', end: reason })
      else
        assert.throws(
          end,
          { message: `kernel bug: a ${phase.status} generation ended by ${reason}` },
          `${phase.status} by ${reason}`,
        )
    }
})

test('ST-plugin-status (§8.1): a closed kernel disables every plugin; then disabled, live (active or degraded), failed, waiting on requirements, and ready to activate, in that order', () => {
  type Given = Omit<StatusFacts, 'unmet' | 'soft'> & { unmet: readonly string[]; soft: readonly string[] }
  const facts = (o: Partial<Given>): StatusFacts => {
    const { unmet, soft, ...rest } = { closed: false, enabled: true, live: false, unmet: [], soft: [], ...o }
    return { ...rest, unmet: () => unmet, soft: () => soft }
  }
  const all = { enabled: false, live: true, failed: 'boom', unmet: ['missing plugin x'], soft: ['taps y'] }
  assert.deepEqual(pluginStatus(facts({ ...all, closed: true })), { state: 'disabled', reason: 'kernel closed' })
  assert.deepEqual(pluginStatus(facts(all)), { state: 'disabled' })
  assert.deepEqual(pluginStatus(facts({ ...all, enabled: true })), {
    state: 'degraded',
    reason: 'missing plugin x; taps y',
  })
  assert.deepEqual(pluginStatus(facts({ live: true, soft: ['taps y'] })), { state: 'degraded', reason: 'taps y' })
  assert.deepEqual(pluginStatus(facts({ live: true })), { state: 'active' })
  assert.deepEqual(pluginStatus(facts({ failed: 'boom', unmet: ['missing plugin x'] })), {
    state: 'failed',
    reason: 'boom',
  })
  assert.deepEqual(pluginStatus(facts({ failed: '' })), { state: 'failed', reason: '' })
  assert.deepEqual(
    pluginStatus(facts({ unmet: ['missing plugin x', 'plugin z is failed'], soft: ['ignored when not live'] })),
    { state: 'inactive', reason: 'missing plugin x; plugin z is failed' },
  )
  assert.deepEqual(pluginStatus(facts({})), { state: 'inactive', reason: 'activating', ready: true })
})

test("ST-plugin-status-lazy (§8.1, §18.14): the requirements and the taps are not asked when the kernel's close, a disable or a failure decides the status", () => {
  const asked: string[] = []
  const facts = (o: Partial<StatusFacts>): StatusFacts => ({
    closed: false,
    enabled: true,
    live: false,
    unmet: () => {
      asked.push('unmet')
      return []
    },
    soft: () => {
      asked.push('soft')
      return []
    },
    ...o,
  })
  for (const live of [false, true]) {
    pluginStatus(facts({ live, closed: true }))
    pluginStatus(facts({ live, enabled: false }))
  }
  pluginStatus(facts({ failed: 'boom' }))
  assert.deepEqual(asked, [])
  pluginStatus(facts({ live: true }))
  assert.deepEqual(asked, ['unmet', 'soft'])
})
