import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SETTLE_MS } from '../src/rest.ts'
import { BridgeClient } from '../src/client.ts'
import { Instance, MIN_EMPTY_ROUND_MS } from '../src/instance.ts'
import { PARKED_RETRY_MS } from '../src/link.ts'
import { TEXT_BATCH_MS } from '../src/outbox.ts'
import { type Activity, AUTHORIZATION, BACKOFF_CAP_MS, CALL_TIMEOUT_MS, PROTOCOL_VERSION } from '../src/protocol.ts'
import { STATUS } from '../src/status.ts'
import { FakeBridge, FakeClock, FakeHost, IDENTITY, started, takenOver } from './fakes.ts'

test('it registers who it is and what the session is doing, then polls; no hook waits for any of it', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  bridge.takeover = true
  host.activityNow = { status: 'waiting', waitingFor: 'input needed' }
  const instance = new Instance(host, new BridgeClient(bridge.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  assert.equal(bridge.seen.length, 0, 'nothing before the first round runs on the clock')
  await clock.advance(0)

  assert.deepEqual(
    bridge.seen.map((seen) => seen.path),
    ['hello', 'register', 'poll'],
  )
  const [registered] = bridge.of('register')
  const { loadedAt, startedAt: _, enteredNow: _entered, ...identity } = IDENTITY
  assert.deepEqual(registered?.body, {
    ...identity,
    sessionId: 's-1',
    transcriptPath: '/u/.claude/projects/p/s-1.jsonl',
    usedAt: clock.now,
    useSeq: 1,
    fresh: true,
    observedAt: clock.now,
    loadSeq: loadedAt,
    activity: { status: 'waiting', waitingFor: 'input needed' },
    seq: 0,
    unfinished: [],
  })
  assert.deepEqual(bridge.of('poll')[0], {
    path: 'poll',
    sessionId: 's-1',
    body: { instanceId: 'i-1', role: 'holder', takeover: true, held: [], running: [] },
  })
  assert.equal(host.lastStatus, STATUS.takenOver)
  assert.equal(bridge.headers[0]?.[AUTHORIZATION], 'Bearer tok')
})

test('a poll the bridge held is followed by the next at once, one at a time', async () => {
  const { clock, bridge } = await started()
  await clock.advance(25_000)
  bridge.send()
  await clock.advance(0)
  await clock.advance(25_000)
  bridge.send()
  await clock.advance(0)
  assert.equal(bridge.of('poll').length, 3)
  assert.equal(bridge.held.length, 1)
})

test('the link of the session’s topic goes out with the next poll as it was given, and is gone from it with the topic', async () => {
  const { clock, bridge } = await started()
  const topicUrl = 'https://applink.feishu.cn/client/thread/open?open_chat_id=oc&open_thread_id=omt'
  assert.equal(bridge.of('poll')[0]?.body.topicUrl, undefined)
  bridge.answer({ kind: 'holder', takeover: true, topicUrl, commands: [] })
  await clock.advance(1000)
  assert.equal(bridge.of('poll')[1]?.body.topicUrl, topicUrl, 'else the bridge would answer every poll at once')
  bridge.answer({ kind: 'holder', takeover: true, commands: [] })
  await clock.advance(1000)
  assert.equal(bridge.of('poll').length, 3)
  assert.equal(bridge.of('poll')[2]?.body.topicUrl, undefined)
})

test('an answer that came at once with nothing new is followed by the next poll a second after the last went', async () => {
  const { clock, bridge } = await started()
  await clock.advance(400)
  bridge.send()
  await clock.advance(599)
  assert.equal(bridge.of('poll').length, 1)
  await clock.advance(1)
  assert.equal(bridge.of('poll').length, 2)
  bridge.send({ kind: 'abort', id: 'c-1', turnId: 't-0' })
  await clock.advance(0)
  assert.equal(bridge.of('poll').length, 3, 'one that brought a command is followed at once')
})

test('a clock set back while a poll is out delays the next poll by a second at most, not by the jump', async () => {
  const { clock, host, bridge } = await started()
  let skew = 0
  host.now = () => clock.now + skew
  await clock.advance(400)
  skew = -3_600_000
  bridge.send()
  await clock.advance(MIN_EMPTY_ROUND_MS - 1)
  assert.equal(bridge.of('poll').length, 1)
  await clock.advance(1)
  assert.equal(bridge.of('poll').length, 2)
})

test('with the bridge away it says so and retries after 1, 2, 4, then every 5 seconds, then registers again', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.down = true
  })
  assert.equal(host.lastStatus, undefined, 'one failure may be a poll that timed out')
  const delays: number[] = []
  for (let i = 0; i < 5; i += 1) {
    const [delay = -1] = clock.waiting()
    delays.push(delay)
    await clock.advance(delay)
  }
  assert.deepEqual(delays, [1000, 2000, 4000, BACKOFF_CAP_MS, BACKOFF_CAP_MS])
  assert.equal(host.lastStatus, STATUS.bridgeDown)

  bridge.down = false
  bridge.takeover = false
  await clock.advance(5000)
  assert.deepEqual(
    bridge.seen.map((seen) => seen.path),
    ['hello', 'register', 'poll'],
  )
  assert.equal(host.lastStatus, STATUS.notTakenOver)

  bridge.down = true
  bridge.send()
  await clock.advance(0)
  assert.deepEqual(clock.waiting(), [1000], 'the backoff starts over after a good round')
})

test('a submit is confirmed, run once, and reported', async () => {
  const { clock, host, bridge } = await started()
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['hello'])
  assert.deepEqual(
    bridge.seen.slice(3).map((seen) => seen.path),
    ['start', 'done', 'poll'],
  )
  assert.deepEqual(bridge.of('done')[0]?.body, { instanceId: 'i-1', result: { outcome: 'accepted' } })

  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['hello'], 'the same command again runs nothing')
  assert.equal(bridge.of('start').length, 1)
})

test('a dropped submit is reported with the reason', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.host.submitOutcome = { entered: false, reason: 'a Stop stands' }
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['hello'])
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'dropped', reason: 'a Stop stands' })
})

test('a slash command runs as the person would type it, and its output is the result', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.host.commandOutput = 'Compacted.'
  })
  bridge.send({ kind: 'slash', id: 'c-1', name: 'compact', args: 'keep the plan' })
  await clock.advance(0)
  assert.deepEqual(host.commands, ['/compact keep the plan'])
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'ran', text: 'Compacted.' })

  host.commandOutput = undefined
  bridge.send({ kind: 'slash', id: 'c-2', name: 'clear', args: '' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('done')[1]?.body.result, { outcome: 'ran' })
})

test('a call into Claude Code that throws is reported as failed', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.host.failNextCall = new Error('Unknown command: nope')
  })
  bridge.send({ kind: 'slash', id: 'c-1', name: 'nope', args: '' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'failed', error: 'Unknown command: nope' })
  assert.deepEqual(host.commands, [])
})

test('a submit goes in while Claude works, as the Enter of the terminal does; a slash command waits until no turn runs, though the session stays busy with a background agent', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'busy' }
  })
  instance.turnStarted('t-1', undefined, 'p-1')
  bridge.send({ kind: 'submit', id: 'c-1', text: 'one' }, { kind: 'slash', id: 'c-2', name: 'cost', args: '' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['one'])
  assert.deepEqual(host.commands, [])
  assert.deepEqual(bridge.of('poll').at(-1)?.body.held, ['c-2'])

  instance.turnCompleted('t-9', 'agent-1', 'answer')
  await clock.advance(0)
  assert.deepEqual(host.commands, [], 'the end of a background agent’s turn is not that of the conversation’s')
  instance.turnCompleted('t-1', undefined, 'answer')
  await clock.advance(SETTLE_MS - 1)
  assert.deepEqual(host.commands, [], 'a prompt that waited may open the next turn')
  await clock.advance(1)
  assert.deepEqual(host.commands, ['/cost'])
  bridge.send(
    { kind: 'slash', id: 'c-3', name: 'model', args: 'opus' },
    { kind: 'slash', id: 'c-4', name: 'cost', args: '' },
  )
  await clock.advance(SETTLE_MS)
  assert.deepEqual(host.commands, ['/cost', '/model opus'], 'the one before may open a turn')
  await clock.advance(SETTLE_MS)
  assert.deepEqual(host.commands, ['/cost', '/model opus', '/cost'])
})

test('busy with no turn known, a slash command waits until one was seen to end: the mod loaded in the middle of one', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'busy' }
  })
  bridge.send({ kind: 'slash', id: 'c-1', name: 'clear', args: '' })
  await clock.advance(SETTLE_MS * 5)
  assert.deepEqual(host.commands, [])
  instance.turnCompleted('t-1', undefined, 'answer')
  await clock.advance(SETTLE_MS)
  assert.deepEqual(host.commands, ['/clear'])
})

test('a slash command waits for the turn of a prompt that went in before it, the bridge’s or the terminal’s, told of a moment later', async () => {
  const { clock, host, bridge, instance } = await started()
  const busy = () => {
    host.activityNow = { status: 'busy' }
    instance.activityChanged(host.activityNow)
  }
  host.submit = () => {
    busy()
    return Promise.resolve({ entered: true })
  }
  bridge.send({ kind: 'submit', id: 'c-1', text: 'one' }, { kind: 'slash', id: 'c-2', name: 'clear', args: '' })
  await clock.advance(SETTLE_MS * 2)
  assert.deepEqual(host.commands, [])
  instance.turnStarted('t-1', undefined, 'p-1')
  instance.turnCompleted('t-1', undefined, 'answer')
  await instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(SETTLE_MS * 2)
  assert.deepEqual(host.commands, [], 'typed as the first turn ended')
  instance.turnStarted('t-2', undefined, 'p-2')
  instance.turnCompleted('t-2', undefined, 'answer')
  await clock.advance(SETTLE_MS)
  assert.deepEqual(host.commands, ['/clear'])
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  busy()
  bridge.send({ kind: 'slash', id: 'c-3', name: 'compact', args: '' })
  await clock.advance(SETTLE_MS * 2)
  assert.deepEqual(host.commands, ['/clear'], 'busy again since: a turn begins')
})

test('a "/clear" while a background agent keeps the session busy holds back no slash command after it', async () => {
  for (const late of [false, true]) {
    const { clock, host, bridge, instance } = await started((world) => {
      world.host.activityNow = { status: 'busy' }
    })
    instance.turnStarted('t-1', undefined, 'p-1')
    instance.turnCompleted('t-1', undefined, 'answer')
    await clock.advance(SETTLE_MS)
    const run = host.runCommand.bind(host)
    const moves = () => {
      host.sessionNow = 's-2'
      instance.sessionBound({ id: 's-2' })
    }
    host.runCommand = async (name, args) => {
      const ran = await run(name, args)
      if (name === 'clear' && late) clock.after(10, moves)
      else if (name === 'clear') moves()
      return ran
    }
    bridge.send({ kind: 'slash', id: 'c-1', name: 'clear', args: '' })
    await clock.advance(SETTLE_MS)
    // The first answers the poll still out for the session left.
    bridge.send({ kind: 'slash', id: 'c-2', name: 'cost', args: '' })
    await clock.advance(SETTLE_MS)
    bridge.send({ kind: 'slash', id: 'c-2', name: 'cost', args: '' })
    await clock.advance(SETTLE_MS * 2)
    assert.deepEqual(host.commands, ['/clear', '/cost'])
  }
})

test('a turn a slash command opened holds back the next one, told of before the command is back or after', async () => {
  for (const wait of [0, 50]) {
    const { clock, host, bridge, instance } = await started()
    const run = host.runCommand.bind(host)
    host.runCommand = async (name, args) => {
      host.activityNow = { status: 'busy' }
      instance.activityChanged(host.activityNow)
      if (wait === 0) instance.turnStarted('t-1', undefined, 'p-1')
      else
        clock.after(wait, () => {
          instance.turnStarted('t-1', undefined, 'p-1')
        })
      return run(name, args)
    }
    bridge.send(
      { kind: 'slash', id: 'c-1', name: 'review', args: '' },
      { kind: 'slash', id: 'c-2', name: 'cost', args: '' },
    )
    await clock.advance(SETTLE_MS * 3)
    assert.deepEqual(host.commands, ['/review'])
    instance.turnCompleted('t-1', undefined, 'answer')
    await clock.advance(SETTLE_MS)
    assert.deepEqual(host.commands, ['/review', '/cost'])
  }
})

test('nothing goes in while the session waits on the person: held, as the poll says, until it goes on', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'waiting', waitingFor: 'permission prompt' }
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'one' })
  await clock.advance(0)
  assert.equal(bridge.of('start').length, 0)
  assert.deepEqual(bridge.of('poll')[1]?.body.held, ['c-1'])
  host.activityNow = { status: 'busy' }
  instance.activityChanged(host.activityNow)
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['one'])
})

test('submits Claude Code has not let in yet hold up neither each other nor an abort, but a slash command after them', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'busy' }
  })
  instance.turnStarted('t-1', undefined, 'p-1')
  const enter: (() => void)[] = []
  host.submit = (text) => {
    host.submitted.push(text)
    return new Promise((resolve) => {
      enter.push(() => {
        resolve({ entered: true })
      })
    })
  }
  bridge.send(
    { kind: 'submit', id: 'c-1', text: 'one' },
    { kind: 'submit', id: 'c-2', text: 'two' },
    { kind: 'slash', id: 'c-3', name: 'clear', args: '' },
  )
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['one', 'two'])
  bridge.send({ kind: 'abort', id: 'c-4', turnId: 't-1' })
  await clock.advance(0)
  assert.deepEqual(host.aborted, ['t-1'])
  assert.deepEqual(bridge.of('poll').at(-1)?.body.running, ['c-1', 'c-2'])
  bridge.send({ kind: 'slash', id: 'c-3', name: 'clear', args: '' })
  instance.turnCompleted('t-1', undefined, 'aborted')
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  await clock.advance(0)
  assert.deepEqual(host.commands, [], 'the two before it have not entered')
  for (const each of enter) each()
  await clock.advance(0)
  assert.deepEqual(host.commands, ['/clear'])
})

test('a held command the bridge stops listing was taken back, and is not run', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'waiting', waitingFor: 'permission prompt' }
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'taken back' }, { kind: 'submit', id: 'c-2', text: 'kept' })
  await clock.advance(0)
  bridge.send({ kind: 'submit', id: 'c-2', text: 'kept' })
  await clock.advance(0)
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['kept'])
})

test('an abort runs while busy, and only on the turn it names', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'busy' }
  })
  instance.turnStarted('t-1', undefined, 'p-1')
  instance.turnStarted('t-sub', 'agent-1', undefined)
  bridge.send({ kind: 'abort', id: 'c-1', turnId: 't-0' }, { kind: 'abort', id: 'c-2', turnId: 't-1' })
  await clock.advance(0)
  assert.deepEqual(host.aborted, ['t-1'])
  assert.deepEqual(
    bridge.of('done').map((seen) => seen.body.result.outcome),
    ['stale', 'aborted'],
  )

  instance.turnCompleted('t-sub', 'agent-1', 'answer')
  instance.turnCompleted('t-1', undefined, 'aborted')
  bridge.send({ kind: 'abort', id: 'c-3', turnId: 't-1' })
  await clock.advance(0)
  assert.deepEqual(host.aborted, ['t-1'], 'the turn has ended')
})

test('a command the bridge voids is not run', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.decisions.set('c-1', 'void')
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'stale' }, { kind: 'submit', id: 'c-2', text: 'fresh' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['fresh'])
  assert.deepEqual(bridge.of('poll').at(-1)?.body.held, [])
})

test('a lost confirmation is sent again after a second, even when the bridge no longer lists it', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.decisions.set('c-1', 'lost')
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, [])
  await clock.advance(1000)
  assert.deepEqual(host.submitted, ['hello'])
  assert.deepEqual(
    bridge.of('start').map((seen) => seen.commandId),
    ['c-1', 'c-1'],
  )
})

test('a message whose start got no answer runs before the next one, whatever pumps the lane meanwhile', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.bridge.decisions.set('c-1', 'lost')
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'one' }, { kind: 'submit', id: 'c-2', text: 'two' })
  await clock.advance(300)
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, [], 'c-2 waits for c-1')
  await clock.advance(5000)
  assert.deepEqual(host.submitted, ['one', 'two'])
})

test('a confirmation lost while the poll is out is sent again shortly, without waiting for the poll', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.decisions.set('c-1', 'held')
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  bridge.releaseStart('lost')
  await clock.advance(1000)
  assert.deepEqual(host.submitted, ['hello'])
  assert.equal(bridge.held.length, 1, 'the poll is still out')
  assert.equal(bridge.of('start').length, 2)
})

test('a lost report is sent again shortly, and the polls go on meanwhile', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.doneLosses = 1
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  assert.equal(bridge.of('done').length, 1)
  assert.equal(bridge.held.length, 1, 'the next poll did not wait for it')
  await clock.advance(1000)
  assert.equal(bridge.of('done').length, 2)
  assert.deepEqual(host.submitted, ['hello'])
})

test('a report lost while the poll is out is sent again shortly, as often as it takes', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.decisions.set('c-1', 'held')
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  bridge.doneLosses = 2
  bridge.releaseStart('execute')
  await clock.advance(0)
  assert.equal(bridge.of('done').length, 1)
  await clock.advance(1000)
  assert.equal(bridge.of('done').length, 2)
  await clock.advance(1000)
  assert.equal(bridge.of('done').length, 3)
  await clock.advance(60_000)
  assert.equal(bridge.of('done').length, 3, 'taken: no more')
  assert.deepEqual(host.submitted, ['hello'])
  assert.equal(bridge.held.length, 1, 'the poll is still out')
})

test('a result the bridge was away for reaches it once: sent again as a done, or in the next registration', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.host.submit = (text) => {
      world.host.submitted.push(text)
      world.bridge.down = true
      return Promise.resolve({ entered: true })
    }
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  bridge.down = false
  await clock.advance(1000)
  const handedOver = bridge
    .of('register')
    .flatMap((seen) => seen.body.unfinished.filter((item) => item.id === 'c-1' && item.phase === 'finished'))
  assert.equal(bridge.of('done').length + handedOver.length, 1)

  bridge.send()
  await clock.advance(1000)
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('register').at(-1)?.body.unfinished, [], 'the bridge has it now')
  assert.equal(bridge.of('done').length + handedOver.length, 1, 'and nothing more follows')
  assert.deepEqual(host.submitted, ['hello'])
})

test('a command still running when the instance registers again is listed as running', async () => {
  const { clock, host, bridge, instance } = await started()
  let release: (outcome: { entered: true }) => void = () => undefined
  host.submit = (text) => {
    host.submitted.push(text)
    return new Promise((resolve) => {
      release = resolve
    })
  }
  bridge.send({ kind: 'submit', id: 'c-1', text: 'slow' })
  await clock.advance(0)
  void instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('register').at(-1)?.body.unfinished, [{ phase: 'running', id: 'c-1' }])
  release({ entered: true })
  await clock.advance(0)
  assert.deepEqual(bridge.of('done').at(-1), {
    path: 'done',
    sessionId: 's-1',
    commandId: 'c-1',
    body: { instanceId: 'i-1', result: { outcome: 'accepted' } },
  })
})

test('a command it cannot read is answered unsupported so the bridge stops sending it; one with no id is skipped', async () => {
  const { clock, host, bridge } = await started()
  bridge.answer({
    kind: 'holder',
    takeover: false,
    commands: [
      { kind: 'teleport', id: 'c-1' },
      { kind: 'submit', text: 'no id' },
      { kind: 'answer', id: 'c-2', questionId: 'q', answers: {} },
    ],
  })
  await clock.advance(0)
  const results = bridge.of('done').map((seen) => [seen.commandId, seen.body.result.outcome])
  assert.deepEqual(results, [
    ['c-1', 'unsupported'],
    ['c-2', 'unsupported'],
  ])
  assert.deepEqual(host.submitted, [])
})

test('every poll answer says whether the session is taken over, and the line follows it, drawn once per change', async () => {
  const { clock, host, bridge } = await started()
  assert.deepEqual(host.statuses, [STATUS.notTakenOver])
  bridge.takeover = true
  bridge.send()
  await clock.advance(0)
  bridge.send()
  await clock.advance(1000)
  bridge.takeover = false
  bridge.send()
  await clock.advance(0)
  assert.deepEqual(host.statuses, [STATUS.notTakenOver, STATUS.takenOver, STATUS.notTakenOver])
})

test('turn text is gathered for 300 ms and sent as one event, ahead of what follows it', async () => {
  const { clock, bridge, instance } = await started(takenOver)
  instance.turnStarted('t-1', undefined, 'p-1')
  for (const piece of ['一二', '三四', '五六']) {
    instance.textArrived('t-1', undefined, piece)
    await clock.advance(20)
  }
  instance.textArrived('t-1', 'agent-1', 'a subagent says')
  instance.textArrived('t-1', undefined, '')
  assert.deepEqual(bridge.events(), [{ seq: 1, kind: 'turn.start', turnId: 't-1', promptId: 'p-1' }])
  await clock.advance(TEXT_BATCH_MS - 60)
  assert.deepEqual(bridge.events().at(-1), { seq: 2, kind: 'text', turnId: 't-1', text: '一二三四五六' })

  instance.textArrived('t-1', undefined, '七')
  instance.turnCompleted('t-1', undefined, 'answer')
  await clock.advance(0)
  assert.deepEqual(bridge.events().slice(-2), [
    { seq: 3, kind: 'text', turnId: 't-1', text: '七' },
    { seq: 4, kind: 'turn.complete', turnId: 't-1', reason: 'answer' },
  ])
  await clock.advance(TEXT_BATCH_MS)
  assert.equal(bridge.events().length, 4, 'the timer finds nothing left')
})

test('the 300 ms run from the first piece of a batch, not from each piece', async () => {
  const { clock, bridge, instance } = await started(takenOver)
  instance.textArrived('t-1', undefined, 'a')
  await clock.advance(280)
  instance.textArrived('t-1', undefined, 'b')
  await clock.advance(30)
  instance.textArrived('t-1', undefined, 'c')
  await clock.advance(280)
  assert.deepEqual(bridge.events(), [{ seq: 1, kind: 'text', turnId: 't-1', text: 'ab' }])
  await clock.advance(20)
  assert.deepEqual(bridge.events().at(-1), { seq: 2, kind: 'text', turnId: 't-1', text: 'c' })
})

test('the end of a turn it did not see start is still reported', async () => {
  const { clock, bridge, instance } = await started()
  instance.turnCompleted('t-9', undefined, 'error')
  await clock.advance(0)
  assert.deepEqual(bridge.events(), [{ seq: 1, kind: 'turn.complete', turnId: 't-9', reason: 'error' }])
})

test('text of another turn is sent apart', async () => {
  const { clock, bridge, instance } = await started(takenOver)
  instance.textArrived('t-1', undefined, 'a')
  instance.textArrived('t-2', undefined, 'b')
  await clock.advance(TEXT_BATCH_MS)
  assert.deepEqual(bridge.events(), [
    { seq: 1, kind: 'text', turnId: 't-1', text: 'a' },
    { seq: 2, kind: 'text', turnId: 't-2', text: 'b' },
  ])
})

test('state changes are reported; a turn start without a prompt id says so', async () => {
  const { clock, bridge, instance } = await started()
  instance.activityChanged({ status: 'busy' })
  instance.turnStarted('t-1', undefined, undefined)
  await clock.advance(0)
  assert.deepEqual(bridge.events(), [
    { seq: 1, kind: 'activity', activity: { status: 'busy' } },
    { seq: 2, kind: 'turn.start', turnId: 't-1' },
  ])
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('register').at(-1)?.body.turn, undefined)
})

test('events from before a registration are replaced by it: it says what they said, and they are not sent', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.bridge.down = true
  })
  instance.turnStarted('t-1', undefined, 'p-1')
  host.activityNow = { status: 'busy' }
  instance.activityChanged(host.activityNow)
  bridge.down = false
  await clock.advance(1000)
  const [registered] = bridge.of('register')
  assert.deepEqual(
    [registered?.body.turn, registered?.body.activity, registered?.body.seq],
    [{ turnId: 't-1', promptId: 'p-1' }, { status: 'busy' }, 2],
  )
  assert.deepEqual(bridge.events(), [])
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.deepEqual(bridge.events(), [{ seq: 3, kind: 'activity', activity: { status: 'idle' } }])
})

test('a failed event report is sent again with the next', async () => {
  const { clock, bridge, instance } = await started()
  bridge.down = true
  instance.activityChanged({ status: 'busy' })
  await clock.advance(0)
  bridge.down = false
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('events').map((seen) => seen.body.events.length),
    [2],
  )
})

test('events the bridge refuses are dropped, so they hold up none after them', async () => {
  const { clock, bridge, instance } = await started()
  bridge.refuseEvents = true
  instance.activityChanged({ status: 'busy' })
  await clock.advance(0)
  bridge.refuseEvents = false
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.deepEqual(bridge.events(), [{ seq: 2, kind: 'activity', activity: { status: 'idle' } }])
})

test('the end of the session resolves once its report is sent, for the hook to wait on before the process goes', async () => {
  const { bridge, instance } = await started()
  instance.activityChanged({ status: 'busy' })
  await instance.sessionEnded('prompt_input_exit', 's-1')
  assert.deepEqual(bridge.events().at(-1), { seq: 2, kind: 'session.end', reason: 'prompt_input_exit' })
})

test('/clear registers the new id at once, and no poll of the old id is acted on', async () => {
  const { clock, host, bridge, instance } = await started()
  await instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('register').map((seen) => seen.body.sessionId),
    ['s-1', 's-2'],
  )
  assert.deepEqual(bridge.of('events')[0], {
    path: 'events',
    sessionId: 's-1',
    body: { instanceId: 'i-1', events: [{ seq: 1, kind: 'session.end', reason: 'clear' }] },
  })

  bridge.send({ kind: 'submit', id: 'c-1', text: 'for the old id' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, [])
  assert.equal(instance.sessionId, 's-2')
  assert.equal(bridge.of('poll').at(-1)?.sessionId, 's-2')

  bridge.send()
  await clock.advance(1000)
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('register').map((seen) => seen.body.sessionId),
    ['s-1', 's-2', 's-2'],
  )
})

test('/resume and /branch register the new session the same way as /clear: the mod tells no move apart', async () => {
  const { clock, bridge, instance } = await started()
  void instance.sessionEnded('resume', 's-1')
  instance.sessionBound({ id: 's-9' })
  await clock.advance(0)
  void instance.sessionEnded('clear', 's-9')
  instance.sessionBound({ id: 's-10' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('register').map((seen) => 'previousSessionId' in seen.body),
    [false, false, false],
    'no registration says where the process came from',
  )
  assert.deepEqual(
    bridge.of('register').map((seen) => seen.body.sessionId),
    ['s-1', 's-9', 's-10'],
  )
})

test('a registration after a move carries the transcript of the session moved to, read then', async () => {
  const { clock, host, bridge, instance } = await started()
  host.transcriptNow = '/u/.claude/projects/p/s-2.jsonl'
  void instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('register').map((seen) => [seen.body.sessionId, seen.body.transcriptPath]),
    [
      ['s-1', '/u/.claude/projects/p/s-1.jsonl'],
      ['s-2', '/u/.claude/projects/p/s-2.jsonl'],
    ],
  )
})

test('/rewind keeps the id and a skipped load changes nothing', async () => {
  const { clock, bridge, instance } = await started()
  instance.sessionBound({ id: 's-1' })
  instance.sessionBound({})
  await clock.advance(0)
  assert.equal(bridge.of('register').length, 1)
})

test('a /clear before the first registration went registers the new id alone', async () => {
  const { clock, bridge, instance } = await started((world) => {
    world.bridge.down = true
  })
  bridge.down = false
  const firstRound = clock.advance(1000)
  void instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await firstRound
  assert.deepEqual(
    bridge.of('register').map((seen) => seen.body.sessionId),
    ['s-2'],
  )
  assert.equal(bridge.of('poll').at(-1)?.sessionId, 's-2')
})

test('a bridge of another protocol version asks for a reinstall, and is asked again every minute', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.protocol = PROTOCOL_VERSION + 1
  })
  assert.equal(host.lastStatus, STATUS.reinstall)
  assert.deepEqual(
    bridge.seen.map((seen) => seen.path),
    ['hello'],
  )
  await clock.advance(PARKED_RETRY_MS - 1)
  assert.equal(bridge.seen.length, 1)
  bridge.protocol = PROTOCOL_VERSION
  await clock.advance(1)
  assert.deepEqual(
    bridge.seen.map((seen) => seen.path),
    ['hello', 'hello', 'register', 'poll'],
  )
  assert.equal(host.lastStatus, STATUS.notTakenOver)
})

test('a refused token asks for a reinstall, and is tried again every minute', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.wrongToken = true
  })
  assert.equal(host.lastStatus, STATUS.reinstall)
  await clock.advance(PARKED_RETRY_MS)
  assert.equal(bridge.headers.length, 2)
  assert.equal(host.lastStatus, STATUS.reinstall)
})

test('an answer that is not the protocol is retried with backoff, without claiming the bridge is down', async () => {
  const { clock, host, bridge } = await started()
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(0)
  assert.deepEqual(clock.waiting(), [1000])
  assert.deepEqual(host.statuses, [STATUS.notTakenOver])
})

test('three refused rounds in a row say the bridge is at fault, without flapping, until a poll is answered', async () => {
  const { clock, host, bridge } = await started()
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(1000)
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(2000)
  assert.deepEqual(host.statuses, [STATUS.notTakenOver], 'two refusals ride out')
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(4000)
  assert.equal(host.lastStatus, STATUS.bridgeFaulty)
  assert.equal(bridge.of('register').length, 4, 'each retry registered again, and the line stayed')
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(5000)
  assert.deepEqual(host.statuses, [STATUS.notTakenOver, STATUS.bridgeFaulty])
  bridge.send()
  await clock.advance(0)
  assert.deepEqual(host.statuses, [STATUS.notTakenOver, STATUS.bridgeFaulty, STATUS.notTakenOver])
})

test('a refusal after the bridge was away starts the count again', async () => {
  const { clock, host, bridge } = await started()
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(0)
  bridge.down = true
  await clock.advance(1000)
  await clock.advance(2000)
  bridge.down = false
  await clock.advance(4000)
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(0)
  assert.deepEqual(host.statuses, [STATUS.notTakenOver, STATUS.bridgeDown, STATUS.notTakenOver])
})

test('an instance told to stand by polls as such, says another process has the session, and runs nothing it held', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'waiting', waitingFor: 'permission prompt' }
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'held' })
  await clock.advance(0)
  bridge.answer({ kind: 'standby', holderPid: IDENTITY.pid + 1, takeover: true })
  await clock.advance(60_000)
  assert.deepEqual(
    bridge.of('poll').map((seen) => [seen.body.role, seen.body.held]),
    [
      ['holder', []],
      ['holder', ['c-1']],
      ['standby', []],
    ],
  )
  assert.equal(host.lastStatus, STATUS.standby)
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  await clock.advance(0)
  assert.equal(bridge.of('start').length, 0)

  void instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  assert.equal(bridge.of('poll').at(-1)?.sessionId, 's-2', 'a new session id is polled again')
  assert.equal(host.lastStatus, STATUS.notTakenOver)
})

test('replaced by a reload of the mod in the same process, it ends quietly: the new load has the line', async () => {
  const { clock, host, bridge } = await started()
  newerLoadKept(host)
  bridge.answer({ kind: 'replaced' })
  await clock.advance(60_000)
  assert.equal(bridge.of('poll').length, 1)
  assert.deepEqual(host.statuses, [STATUS.notTakenOver])
})

test('replaced with no newer load order kept: an older load shuts this newest one out, and the line says so', async () => {
  const { clock, host, bridge } = await started()
  bridge.answer({ kind: 'replaced' })
  await clock.advance(60_000)
  assert.equal(bridge.of('poll').length, 1)
  assert.deepEqual(host.statuses, [STATUS.notTakenOver, STATUS.replaced])
})

test('replaced while what Claude Code keeps cannot be read: the line is left as it is', async () => {
  const { clock, host, bridge } = await started()
  host.kept = () => Promise.reject(new Error('the state is not available'))
  bridge.answer({ kind: 'replaced' })
  await clock.advance(60_000)
  assert.deepEqual(host.statuses, [STATUS.notTakenOver])
})

/** A newer load of the process wrote its load order where Claude Code keeps it. */
function newerLoadKept(host: FakeHost): void {
  const kept = host.keptValue
  if (kept === undefined) throw new Error('nothing kept')
  host.keptValue = { ...kept, loadSeq: kept.loadSeq + 1 }
}

test('unload stops the instance', async () => {
  const { clock, bridge, instance } = await started()
  void instance.sessionEnded('unload', 's-1')
  bridge.send()
  await clock.advance(60_000)
  assert.equal(bridge.of('poll').length, 1)
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.equal(bridge.of('start').length, 0)
})

test('/feishu passes its arguments to the bridge and shows its one line', async () => {
  const { bridge, instance } = await started()
  assert.equal(await instance.terminalCommand('status', true), 'bridge says: status')
  assert.deepEqual(bridge.of('terminal'), [{ path: 'terminal', args: 'status' }])
  bridge.down = true
  assert.equal(await instance.terminalCommand('status', true), STATUS.bridgeDown)
  bridge.down = false
  bridge.wrongToken = true
  assert.equal(await instance.terminalCommand('status', true), STATUS.reinstall)
  bridge.wrongToken = false
  bridge.refuseTerminal = true
  assert.equal(await instance.terminalCommand('status', true), `${STATUS.bridgeFaulty}：/terminal-command: HTTP 500 no`)
})

/** How long `/feishu` typed by hand takes against a bridge that takes every request and never answers, and its line. */
async function feishuAgainstSilence(world: { clock: FakeClock; bridge: FakeBridge; instance: Instance }) {
  const { clock, bridge, instance } = world
  bridge.hang = (ms) =>
    new Promise((_resolve, reject) => {
      clock.after(ms, () => {
        reject(new Error('timed out'))
      })
    })
  const from = clock.now
  let ended: { text: string; after: number } | undefined
  void instance.terminalCommand('status', true).then((text) => {
    ended = { text, after: clock.now - from }
  })
  while (ended === undefined && clock.now - from < 120_000) await clock.advance(1000)
  return ended
}

test('/feishu against a bridge that never answers gives up after three call limits holding, one standing by', async () => {
  const holding = await started()
  const asHolder = await feishuAgainstSilence(holding)
  assert.deepEqual(
    asHolder,
    { text: STATUS.bridgeDown, after: 3 * CALL_TIMEOUT_MS },
    'the used event, sent once more since it is still waiting, then hello to register it',
  )
  assert.equal(holding.bridge.of('terminal').length, 0)
  const standing = await started()
  standing.bridge.answer({ kind: 'standby', holderPid: IDENTITY.pid + 1, takeover: true })
  await standing.clock.advance(0)
  const asStandby = await feishuAgainstSilence(standing)
  assert.deepEqual(asStandby, { text: STATUS.bridgeDown, after: CALL_TIMEOUT_MS }, 'hello')
})

test('/feishu typed while an events request is out waits for it, then reports its use, and asks once that is adopted', async () => {
  const { clock, bridge, instance } = await started()
  bridge.hang = (ms) =>
    new Promise((_resolve, reject) => {
      clock.after(ms, () => {
        reject(new Error('timed out'))
      })
    })
  instance.activityChanged({ status: 'busy' })
  await clock.advance(0)
  bridge.hang = undefined
  let line: string | undefined
  void instance.terminalCommand('status', true).then((text) => {
    line = text
  })
  await clock.advance(CALL_TIMEOUT_MS - 1)
  assert.equal(line, undefined, 'the events request out is not given up yet')
  assert.deepEqual(bridge.of('terminal'), [])
  await clock.advance(1)
  assert.equal(line, 'bridge says: status')
  const order = bridge.seen.flatMap((seen) =>
    seen.path === 'terminal' ? ['terminal'] : seen.path === 'events' ? seen.body.events.map((event) => event.kind) : [],
  )
  assert.deepEqual(order, ['activity', 'used', 'terminal'], 'the activity sent again with the use, then the line')
})

test('a /clear typed in the terminal polls the new id at once, and the old poll is left unanswered', async () => {
  const { clock, bridge, instance } = await started()
  void instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.held.map((poll) => poll.sessionId),
    ['s-1', 's-2'],
    'the new id is polled without waiting for the old poll to come back',
  )
})

test('whatever the bridge answers to a poll of a session the process left, replaced included, is ignored', async () => {
  const { clock, host, bridge, instance } = await started()
  void instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  bridge.answer({ kind: 'replaced' })
  await clock.advance(0)
  bridge.send({ kind: 'submit', id: 'c-1', text: 'for s-2' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['for s-2'])
  assert.equal(bridge.of('poll').at(-1)?.sessionId, 's-2')
  assert.equal(bridge.held.length, 1, 'one loop, on s-2')
})

test('a submit held for a session the process has left is not typed into the one it is on now', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'waiting', waitingFor: 'dialog open' }
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'meant for s-1' })
  await clock.advance(0)
  void instance.sessionEnded('resume', 's-1')
  instance.sessionBound({ id: 's-9' })
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  await clock.advance(0)
  assert.deepEqual(host.submitted, [])
  assert.equal(bridge.of('start').length, 0)
})

test('two /clears before the bridge heard of the middle id register the last one alone', async () => {
  const { clock, bridge, instance } = await started()
  bridge.down = true
  void instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  void instance.sessionEnded('clear', 's-2')
  instance.sessionBound({ id: 's-3' })
  await clock.advance(0)
  bridge.down = false
  await clock.advance(5000)
  assert.deepEqual(
    bridge.of('register').map((seen) => seen.body.sessionId),
    ['s-1', 's-3'],
  )
})

test('polling goes on while a slow slash command runs, and an abort that arrives meanwhile runs at once', async () => {
  const { clock, host, bridge, instance } = await started()
  let finish: (text: string | undefined) => void = () => undefined
  host.runCommand = (name) => {
    host.commands.push(`/${name}`)
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  instance.turnStarted('t-1', undefined, 'p-1')
  bridge.send(
    { kind: 'slash', id: 'c-1', name: 'compact', args: '' },
    { kind: 'submit', id: 'c-2', text: 'after the compaction' },
  )
  await clock.advance(0)
  assert.deepEqual(host.commands, ['/compact'])
  assert.equal(bridge.held.length, 1, 'the next poll is out while /compact runs')
  assert.deepEqual(bridge.of('poll').at(-1)?.body.held, ['c-2'])

  bridge.send({ kind: 'submit', id: 'c-2', text: 'after the compaction' }, { kind: 'abort', id: 'c-3', turnId: 't-1' })
  await clock.advance(0)
  assert.deepEqual(host.aborted, ['t-1'])
  assert.deepEqual(
    bridge.of('done').map((seen) => seen.commandId),
    ['c-3'],
  )
  assert.deepEqual(host.submitted, [], 'the submit waits for the slash command before it')

  finish('Compacted.')
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['after the compaction'])
  assert.deepEqual(
    bridge.of('done').map((seen) => seen.commandId),
    ['c-3', 'c-1', 'c-2'],
  )
})

test('a command whose confirmation is out is not confirmed again by another poll or an idle session', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.bridge.decisions.set('c-1', 'held')
  })
  instance.turnStarted('t-1', undefined, 'p-1')
  bridge.send({ kind: 'abort', id: 'c-1', turnId: 't-1' })
  await clock.advance(0)
  bridge.send({ kind: 'abort', id: 'c-1', turnId: 't-1' })
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.equal(bridge.of('start').length, 1)
  assert.deepEqual(bridge.of('poll').at(-1)?.body.held, ['c-1'], 'still unconfirmed as far as the bridge may know')
  bridge.releaseStart('execute')
  await clock.advance(0)
  assert.deepEqual(host.aborted, ['t-1'])
})

test('a command confirmed for a session the process has since left is not run, and is reported as such there', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.bridge.decisions.set('c-1', 'held')
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'meant for s-1' })
  await clock.advance(0)
  void instance.sessionEnded('resume', 's-1')
  instance.sessionBound({ id: 's-9' })
  await clock.advance(0)
  bridge.releaseStart('execute')
  await clock.advance(0)
  assert.deepEqual(host.submitted, [])
  assert.deepEqual(bridge.of('done').at(-1), {
    path: 'done',
    sessionId: 's-1',
    commandId: 'c-1',
    body: { instanceId: 'i-1', result: { outcome: 'sessionLeft' } },
  })
})

// --- what holding the session gates ---------------------------------------------------------------------------------

test('standing by, it drops what it held and sends nothing; back, it starts with nothing held and the newer state', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'waiting', waitingFor: 'permission prompt' }
    world.bridge.takeover = true
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'held' })
  await clock.advance(0)
  bridge.answer({ kind: 'standby', holderPid: IDENTITY.pid + 1, takeover: true })
  await clock.advance(0)
  instance.textArrived('t-1', undefined, 'said while another process has the session')
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  await clock.advance(60_000)
  assert.deepEqual(bridge.of('events'), [], 'a standby sends no events')
  assert.ok(bridge.of('poll').every((seen, index) => index < 2 || seen.body.role === 'standby'))

  void instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  const reclaimed = bridge.of('register').at(-1)?.body
  assert.deepEqual(
    [reclaimed?.activity, reclaimed?.seq, reclaimed?.usedAt, reclaimed?.fresh],
    [{ status: 'idle' }, 1, clock.now, true],
    'its snapshot replaces the event, and it carries the time the person typed',
  )
  assert.deepEqual(bridge.of('poll').at(-1)?.body.held, [], 'what it held was the bridge’s to give out again')
  assert.deepEqual(bridge.of('events'), [])
  assert.deepEqual(host.submitted, [])
})

test('a move to another session without an end (/branch) drops the text gathered of the one it left', async () => {
  const { clock, bridge, instance } = await started(takenOver)
  instance.textArrived('t-1', undefined, 'of the old conversation')
  instance.sessionBound({ id: 's-3' })
  await clock.advance(TEXT_BATCH_MS)
  assert.equal(bridge.of('register').at(-1)?.body.sessionId, 's-3')
  assert.deepEqual(bridge.of('events'), [])
})

test('the takeover released drops the text gathered and not yet sent', async () => {
  const { clock, bridge, instance } = await started(takenOver)
  instance.textArrived('t-1', undefined, 'said while followed')
  bridge.takeover = false
  bridge.send()
  await clock.advance(TEXT_BATCH_MS)
  assert.deepEqual(bridge.events(), [])
})

test('a registration counts the events numbered before it reads the session, so one that comes meanwhile is sent', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  let answer: (activity: Activity) => void = () => undefined
  host.activity = () =>
    new Promise((resolve) => {
      answer = resolve
    })
  const instance = new Instance(host, new BridgeClient(bridge.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  instance.turnStarted('t-1', undefined, 'p-1')
  answer({ status: 'idle' })
  await clock.advance(0)
  assert.equal(bridge.of('register')[0]?.body.seq, 0)
  assert.deepEqual(bridge.events(), [{ seq: 1, kind: 'turn.start', turnId: 't-1', promptId: 'p-1' }])
})

test('after a failed round its events wait, and the next registration says what they said', async () => {
  const { clock, bridge, instance } = await started()
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(0)
  instance.activityChanged({ status: 'busy' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('events'), [], 'unregistered: nothing goes')
  await clock.advance(1000)
  assert.equal(bridge.of('register').length, 2)
  assert.equal(bridge.of('register')[1]?.body.seq, 1)
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.deepEqual(bridge.events(), [{ seq: 2, kind: 'activity', activity: { status: 'idle' } }])
})
