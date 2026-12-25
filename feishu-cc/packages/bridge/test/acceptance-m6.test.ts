// The M6 acceptance fixture and its shared module (ticket 36; spec §19 "M6 的验收运行器"), loaded through "start the
// bridge" from its plugin root beside the `claude-code` fixture on the fake machine, `reach` (the test's hand on the
// core) and the fake `feishu` service: sessions register as the mod registers them, over the socket, through the
// adapter's real code, and the core's events reach the fixture as they would in the run.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ACCEPTANCE_M6_ROOT } from './acceptance-run.ts'
import { registrationOf, ROOT, SENDER, world } from './claude-code-world.ts'
import { FAKE_FEISHU_ROOT, fakeService } from './fake-feishu-service.ts'
import { headerCard, OPENING } from './fixtures/acceptance.ts'
import { ACCEPTANCE_M6, acceptanceM6, EVENTS_FILE, type M6Actions } from './fixtures/acceptance-m6.ts'
import { scratch, until } from './helpers.ts'

/** The directories A and B the test hands the fixture. */
const [A, B] = ['/w/a', '/w/b']

const T = 1_000_000

/** A bridge on the `claude-code` fixture, `reach`, the fake `feishu` and the M6 fixture, `<home>` a new directory. */
async function started(t: TestContext) {
  fakeService.reset()
  const home = scratch(t, '')
  acceptanceM6.home = home
  acceptanceM6.dirs = [A, B]
  acceptanceM6.actions = undefined
  const w = world(t, {}, [ROOT, FAKE_FEISHU_ROOT, ACCEPTANCE_M6_ROOT])
  const bridge = await w.start()
  await until(() => acceptanceM6.actions !== undefined)
  /** The lines of `<home>/events.jsonl`, parsed. */
  const events = (): Record<string, unknown>[] => {
    const file = join(home, EVENTS_FILE)
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
  }
  return { w, bridge, events }
}

/** The actions the fixture's live generation handed the run. */
function actions(): M6Actions {
  assert.ok(acceptanceM6.actions !== undefined, 'the fixture is live')
  return acceptanceM6.actions
}

test('the M6 fixture: a session registered in directory A or B, or under either, is taken over and bound to a topic its topic.create made; one elsewhere is left alone', async (t) => {
  const { w } = await started(t)
  await w.register(registrationOf('i-1', 101, T, { sessionId: 's-a', cwd: A }))
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-b', cwd: `${B}/sub` }))
  await w.register(registrationOf('i-3', 103, T, { sessionId: 's-x', cwd: '/w/ab' }))
  await w.register(registrationOf('i-4', 104, T, { sessionId: 's-y', cwd: '/elsewhere' }))
  await until(() => ['s-a', 's-b'].every((id) => w.via().bindings.get(id) !== undefined))
  await w.idle()
  for (const id of ['s-a', 's-b']) {
    assert.deepEqual(
      [w.via().takeover.get(id)?.enabled, w.via().takeover.get(id)?.source],
      [true, ACCEPTANCE_M6],
      `${id} is taken over`,
    )
  }
  for (const id of ['s-x', 's-y']) {
    assert.equal(w.via().bindings.get(id), undefined, `${id} has no topic`)
    assert.equal(w.via().takeover.get(id), undefined, `${id} is not taken over`)
  }
  assert.deepEqual(fakeService.calls('send'), [
    [{ user: SENDER }, { card: headerCard() }, { priority: 'P1' }],
    [{ user: SENDER }, { card: headerCard() }, { priority: 'P1' }],
  ])
  const replies = fakeService.calls('reply').map(([, , content, options]) => [content, options])
  assert.deepEqual(replies, [
    [{ text: OPENING }, { inThread: true, priority: 'P1' }],
    [{ text: OPENING }, { inThread: true, priority: 'P1' }],
  ])
  const bound = w.via().bindings.get('s-a')
  await w.register(registrationOf('i-1', 101, T + 1, { sessionId: 's-a', cwd: A }))
  await w.idle()
  assert.deepEqual(w.via().bindings.get('s-a'), bound, 'registering again keeps the topic')
  assert.equal(fakeService.calls('send').length, 2, 'and makes none')
})

test('the M6 fixture writes session.update, turn.completed, inbound.state, binding.changed and session.moved to <home>/events.jsonl, a line each as heard, with the time on the bridge’s clock', async (t) => {
  const { w, events } = await started(t)
  await w.register(registrationOf('i-1', 101, T, { sessionId: 's-a', cwd: A }))
  await until(() => w.via().bindings.get('s-a') !== undefined)
  await w.idle()
  const binding = w.via().bindings.get('s-a')
  assert.ok(binding !== undefined)
  const update = { kind: 'message_chunk', uuid: '', promptId: 'p-1', committed: false, content: { text: 'hi' } }
  w.clock.advance(5)
  w.via().sessions.update('s-a', update)
  await w.idle()
  w.clock.advance(5)
  await w.via().inbound.claim(w.message('om_1', binding.threadId))
  await w.idle()
  const at = w.clock.now()
  const lines = events()
  assert.deepEqual(lines.slice(0, 2), [
    { at: at - 10, event: 'binding.changed', sessionId: 's-a', binding: { ...binding } },
    { at: at - 5, event: 'session.update', sessionId: 's-a', update },
  ])
  const states = lines.slice(2)
  assert.ok(states.length > 0, 'the message was heard')
  for (const line of states) {
    assert.deepEqual([line['at'], line['event']], [at, 'inbound.state'])
    assert.deepEqual(Object.keys(line).sort(), ['at', 'change', 'event'])
  }
  const changes = states.map((line) => line['change'] as Record<string, unknown>)
  assert.deepEqual(
    changes.map((change) => change['key']),
    changes.map(() => 'om_1'),
  )
  assert.deepEqual(
    [changes[0]?.['sessionId'], changes.at(-1)?.['sessionId']],
    [null, 's-a'],
    'heard on the root before it had a session, then on its session’s scope',
  )
  assert.equal(changes.at(-1)?.['state'], w.via().inbound.get('om_1')?.state)
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-b', cwd: '/elsewhere' }))
  w.clock.advance(5)
  w.via().sessions.moved({ from: 's-a', to: 's-b', instances: ['i-1'] })
  await w.idle()
  assert.deepEqual(
    events().filter((line) => line['event'] === 'session.moved'),
    [{ at: at + 5, event: 'session.moved', from: 's-a', to: 's-b', followed: false }],
  )
  w.via().sessions.setState('s-b', { state: 'busy', waitingFor: null, promptId: 'p-2' })
  w.clock.advance(5)
  const ended = { interrupted: true, reason: 'aborted' }
  w.via().sessions.setState('s-b', { state: 'idle', waitingFor: null, promptId: 'p-2', ended })
  await w.idle()
  assert.deepEqual(
    events().filter((line) => line['event'] === 'turn.completed'),
    [{ at: at + 10, event: 'turn.completed', sessionId: 's-b', promptId: 'p-2', ended }],
  )
})

test('the shared module hands the run the live generation’s actions: a fake session registered detached, taken over and bound; delivery.cancel; inbound.claimSpawn; none once the fixture stopped', async (t) => {
  const { w, bridge } = await started(t)
  const fake = {
    sessionId: 'f-1',
    cwd: '/elsewhere/f',
    configDir: '/u/.claude',
    transcriptPath: '/u/.claude/p/f-1.jsonl',
  }
  const binding = await actions().register(fake)
  assert.deepEqual(w.via().bindings.get('f-1'), binding)
  const session = w.via().sessions.get('f-1')
  assert.deepEqual([session?.agent, session?.liveness, session?.cwd], ['claude-code', 'detached', '/elsewhere/f'])
  assert.equal(w.via().takeover.get('f-1')?.enabled, true)
  assert.deepEqual(await actions().cancel('nobody', 'p-1'), { outcome: 'ended' })
  assert.deepEqual(await actions().cancel('f-1', 'p-1'), {
    outcome: 'unreachable',
    reason: 'nobody said yet what session f-1 is doing',
  })
  const form = { cardId: 'om_form', messageId: null, path: 'new', agent: 'claude-code', cwd: B, text: 'hello' } as const
  const claimed = await actions().claimSpawn(form)
  assert.equal(claimed.outcome, 'started')
  assert.ok(w.via().inbound.get('spawn:om_form') !== undefined, 'the form’s message is in')
  await bridge.stop('SIGTERM')
  assert.equal(acceptanceM6.actions, undefined)
})
