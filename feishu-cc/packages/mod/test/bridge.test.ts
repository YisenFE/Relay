// What the reference bridge does beyond the contract, for the mod's tests: it records what the mod must never send
// (`violations`), and does what a faulty bridge would when a test asks (`faults`). The contract itself, the rules of
// src/protocol.ts it holds a bridge to, is the bridge's packages/bridge/test/claude-code-contract.test.ts, which runs it
// against the reference bridge and the real one (M6 decision ticket 01 item 5).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ReferenceBridge } from '../e2e/bridge.ts'
import {
  AUTHORIZATION,
  bearer,
  CALL_TIMEOUT_MS,
  type CommandResult,
  donePath,
  eventsPath,
  POLL_HOLD_MS,
  pollPath,
  type Registration,
  type SessionEvent,
  SESSIONS_PATH,
  startPath,
  type Unfinished,
} from '../src/protocol.ts'
import { FakeClock, referenceBridge } from './fakes.ts'

async function call(bridge: ReferenceBridge, path: string, body: unknown): Promise<unknown> {
  const headers = { [AUTHORIZATION]: bearer('tok') }
  const answer = await bridge.answer({ path, body: JSON.stringify(body), headers, timeoutMs: 0 })
  assert.equal(answer.status, 200, answer.text)
  return JSON.parse(answer.text)
}

interface Registering {
  readonly sessionId?: string
  readonly seq?: number
  readonly unfinished?: readonly Unfinished[]
  readonly useSeq?: number
  /** A use the bridge did not adopt yet, seen at `observedAt` (by default `usedAt`). */
  readonly fresh?: boolean
  readonly observedAt?: number
  readonly loadSeq?: number
  readonly activity?: Registration['activity']
}

function useFields(usedAt: number, { useSeq = 0, fresh = false, observedAt = usedAt, loadSeq = 1 }: Registering) {
  return { usedAt, useSeq, fresh, ...(fresh ? { observedAt } : {}), loadSeq }
}

/** A registration of a use already adopted, by default: it compares by `usedAt` alone. */
function register(
  bridge: ReferenceBridge,
  instanceId: string,
  pid: number,
  usedAt: number,
  { sessionId = 's-1', seq = 0, unfinished = [], activity = { status: 'idle' }, ...use }: Registering = {},
): Promise<unknown> {
  const body: Registration = {
    sessionId,
    instanceId,
    ...useFields(usedAt, use),
    transcriptPath: `/u/.claude/projects/p/${sessionId}.jsonl`,
    cwd: '/work',
    pid,
    launch: { kind: 'terminal' },
    configDir: '/u/.claude',
    configDirEnv: null,
    claudeVersion: '2.1.337',
    modVersion: '0.0.0',
    activity,
    seq,
    unfinished,
  }
  return call(bridge, SESSIONS_PATH, body)
}

interface Polling {
  readonly sessionId?: string
  readonly role?: 'holder' | 'standby'
  readonly held?: readonly string[]
  readonly running?: readonly string[]
}

/** A poll that agrees with the bridge on the takeover, so that it is held unless something is new. */
function poll(
  bridge: ReferenceBridge,
  instanceId: string,
  { sessionId = 's-1', role = 'holder', held = [], running = [] }: Polling = {},
): Promise<unknown> {
  return call(bridge, pollPath(sessionId), { instanceId, role, takeover: bridge.takeoverOf(sessionId), held, running })
}

function start(bridge: ReferenceBridge, instanceId: string, commandId: string, sessionId = 's-1'): Promise<unknown> {
  return call(bridge, startPath(sessionId, commandId), { instanceId })
}

function done(
  bridge: ReferenceBridge,
  instanceId: string,
  commandId: string,
  result: CommandResult,
  sessionId = 's-1',
): Promise<unknown> {
  return call(bridge, donePath(sessionId, commandId), { instanceId, result })
}

function events(bridge: ReferenceBridge, instanceId: string, sent: readonly SessionEvent[]): Promise<unknown> {
  return call(bridge, eventsPath('s-1'), { instanceId, events: sent })
}

const SUBMIT = (id: string) => ({ kind: 'submit', id, text: id }) as const

test('rule 2: an instance that moves to another session and back starts its usedAt there again', async () => {
  const bridge = referenceBridge(new FakeClock())
  await register(bridge, 'i-a', 100, 50)
  await register(bridge, 'i-a', 100, 60, { sessionId: 's-2', useSeq: 1 })
  await register(bridge, 'i-a', 100, 40, { useSeq: 2 })
  assert.deepEqual(bridge.violations, [], 'back on s-1, a time below the one it had there is no violation')
  await register(bridge, 'i-a', 100, 30, { useSeq: 2 })
  assert.deepEqual(bridge.violations, ['i-a: usedAt on s-1 ran back'], 'staying on it, it is')
})

test('a bridge restarted without its store takes the running and the results of commands it forgot as no fault', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  await register(bridge, 'i-a', 100, 1)
  bridge.enqueue('s-1', SUBMIT('c-1'))
  await poll(bridge, 'i-a')
  await start(bridge, 'i-a', 'c-1')
  bridge.forget()
  await register(bridge, 'i-a', 100, 1, { unfinished: [{ phase: 'running', id: 'c-1' }] })
  const polled = poll(bridge, 'i-a', { running: ['c-1'] })
  await clock.advance(POLL_HOLD_MS)
  await polled
  await done(bridge, 'i-a', 'c-1', { outcome: 'accepted' })
  assert.deepEqual(bridge.violations, [])
})

test('it records what the mod must never send', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  await register(bridge, 'i-a', 100, 1)
  await register(bridge, 'i-b', 200, 5, { useSeq: 3 })
  assert.deepEqual(await poll(bridge, 'i-a'), { kind: 'standby', holderPid: 200, takeover: true })
  const waiting = poll(bridge, 'i-a', { role: 'standby' })
  await clock.advance(POLL_HOLD_MS)
  await waiting
  await poll(bridge, 'i-a')
  await events(bridge, 'i-a', [{ seq: 1, kind: 'activity', activity: { status: 'idle' } }])
  bridge.enqueue('s-1', SUBMIT('c-listed'))
  const polled = poll(bridge, 'i-b', { running: ['c-listed'] })
  await clock.advance(0)
  await polled
  assert.deepEqual(
    await start(bridge, 'i-a', 'c-listed'),
    { decision: 'void', again: 'c-listed~2' },
    'never `execute` to a non-holder',
  )
  await done(bridge, 'i-a', 'c-listed', { outcome: 'accepted' })
  await register(bridge, 'i-b', 200, 4, { useSeq: 2 })
  await register(bridge, 'i-b2', 200, 5, { loadSeq: 2, useSeq: 3 })
  await poll(bridge, 'i-b')
  await poll(bridge, 'i-b', { role: 'standby' })
  assert.deepEqual(bridge.violations, [
    'i-a: polled s-1 as the holder, standing by',
    'i-a: sent events of s-1, standing by',
    'i-b: listed c-listed as running, never executed',
    'i-a: asked to start c-listed for the first time, standing by',
    'i-a: asked to start c-listed, never listed to it',
    'i-a: reported c-listed, never executed',
    'i-b: usedAt on s-1 ran back',
    'i-b: useSeq ran back',
    'i-b: polled s-1, told it was replaced',
  ])
})

test('an instance answered `standby` at its registration that later polls as the holder is recorded', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  await register(bridge, 'i-b', 200, 5)
  assert.equal(((await register(bridge, 'i-a', 100, 1)) as { kind: string }).kind, 'standby')
  void poll(bridge, 'i-a', { role: 'standby' })
  await clock.advance(CALL_TIMEOUT_MS)
  await poll(bridge, 'i-a', { role: 'holder', held: [] }).catch(() => undefined)
  assert.ok(bridge.violations.includes('i-a: polled s-1 as the holder, standing by'))
})

test('a fault that lists unknown commands lists no command confirmed and running', async () => {
  const bridge = referenceBridge(new FakeClock())
  await register(bridge, 'i-a', 100, 1)
  bridge.enqueue('s-1', SUBMIT('c-1'))
  await poll(bridge, 'i-a')
  assert.deepEqual(await start(bridge, 'i-a', 'c-1'), { decision: 'execute' })
  bridge.faults.listUnknown.add('c-1')
  assert.deepEqual(await poll(bridge, 'i-a', { role: 'standby' }), { kind: 'holder', takeover: true, commands: [] })
})

test('a fault may queue a slash command rule 9 refuses, to see what the mod does with one', () => {
  const bridge = referenceBridge(new FakeClock())
  const resume = { kind: 'slash', id: 'c-1', name: 'resume', args: '' } as const
  assert.equal(bridge.enqueue('s-1', resume), false, 'refused, as rule 9 says')
  bridge.faults.sendRefused = true
  assert.equal(bridge.enqueue('s-1', { ...resume, id: 'c-2' }), true)
  assert.equal(bridge.stateOf('c-2'), 'sent')
})
