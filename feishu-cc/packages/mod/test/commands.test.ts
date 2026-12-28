// Running the bridge's commands: what is asked about when, what each comes to, and what the bridge is told.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BridgeClient, type Transport } from '../src/client.ts'
import { DIALOG_MS } from '../src/commands.ts'
import { Instance } from '../src/instance.ts'
import { BACKOFF_CAP_MS, SESSIONS_PATH } from '../src/protocol.ts'
import { FakeBridge, FakeClock, FakeHost, IDENTITY, referenceBridge, settle, started } from './fakes.ts'

test('a dialog a slash command opened is reported once it stays open, and the next command waits for the session to be idle', async () => {
  const { clock, host, bridge, instance } = await started()
  let close: (text: string | undefined) => void = () => undefined
  host.runCommand = (name) => {
    host.commands.push(`/${name}`)
    host.activityNow = { status: 'waiting', waitingFor: 'dialog open' }
    instance.activityChanged(host.activityNow)
    return new Promise((resolve) => {
      close = resolve
    })
  }
  bridge.send({ kind: 'slash', id: 'c-1', name: 'resume', args: '' }, { kind: 'submit', id: 'c-2', text: 'after it' })
  await clock.advance(DIALOG_MS - 1)
  assert.equal(bridge.of('done').length, 0)
  await clock.advance(1)
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'dialog' })
  assert.deepEqual(host.submitted, [], 'a dialog is open: not idle')
  assert.deepEqual(bridge.of('poll').at(-1)?.body.held, ['c-2'])

  host.activityNow = { status: 'idle' }
  close(undefined)
  instance.activityChanged(host.activityNow)
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['after it'])
  assert.deepEqual(
    bridge.of('done').map((seen) => [seen.commandId, seen.body.result.outcome]),
    [
      ['c-1', 'dialog'],
      ['c-2', 'accepted'],
    ],
    'the dialog closing sends no second result for c-1',
  )
})

test('a slash command that opened a dialog and then failed is not reported again', async () => {
  const { clock, host, bridge, instance } = await started()
  let fail: (error: Error) => void = () => undefined
  host.runCommand = () => {
    instance.activityChanged({ status: 'waiting', waitingFor: 'dialog open' })
    return new Promise((_resolve, reject) => {
      fail = reject
    })
  }
  bridge.send({ kind: 'slash', id: 'c-1', name: 'model', args: '' })
  await clock.advance(DIALOG_MS)
  fail(new Error('the dialog was dismissed'))
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('done').map((seen) => seen.body.result.outcome),
    ['dialog'],
  )
  assert.ok(host.debugLines.some((line) => line.includes('the dialog was dismissed')))
})

test('a dialog open for a moment as a slash command runs is not its own: what the command came to is reported', async () => {
  const { clock, host, bridge, instance } = await started()
  let end: (text: string | undefined) => void = () => undefined
  host.runCommand = () => {
    instance.activityChanged({ status: 'waiting', waitingFor: 'dialog open' })
    return new Promise((resolve) => {
      end = resolve
    })
  }
  bridge.send({ kind: 'slash', id: 'c-1', name: 'model', args: 'opus' })
  await clock.advance(300)
  instance.activityChanged({ status: 'idle' })
  await clock.advance(DIALOG_MS)
  assert.equal(bridge.of('done').length, 0, 'it still runs')
  end('Set model to Opus 5.6')
  await clock.advance(0)
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'ran', text: 'Set model to Opus 5.6' })
})

test('two dialogs, each open for a moment, are not one that stays; one said to be open again and again is', async () => {
  const { clock, host, bridge, instance } = await started()
  host.runCommand = () => new Promise(() => undefined)
  bridge.send({ kind: 'slash', id: 'c-1', name: 'model', args: 'opus' })
  await clock.advance(0)
  const open = { status: 'waiting', waitingFor: 'dialog open' } as const
  instance.activityChanged(open)
  await clock.advance(300)
  instance.activityChanged({ status: 'busy' })
  await clock.advance(DIALOG_MS - 400)
  instance.activityChanged(open)
  await clock.advance(200)
  assert.equal(bridge.of('done').length, 0, 'the second has just opened')
  instance.activityChanged(open)
  await clock.advance(DIALOG_MS - 200)
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'dialog' })
})

test('a dialog that opened as the bridge was asked whether the command may run is the command’s once it stays', async () => {
  const { clock, host, bridge, instance } = await started()
  host.runCommand = () => new Promise(() => undefined)
  bridge.send({ kind: 'slash', id: 'c-1', name: 'model', args: 'opus' })
  instance.activityChanged({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.advance(DIALOG_MS)
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'dialog' })
})

test('a dialog that opens while no slash command runs changes nothing for the commands', async () => {
  const { clock, host, bridge, instance } = await started()
  instance.activityChanged({ status: 'waiting', waitingFor: 'dialog open' })
  host.commandOutput = 'Done.'
  bridge.send({ kind: 'slash', id: 'c-1', name: 'cost', args: '' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'ran', text: 'Done.' })
})

test('an abort Claude Code refuses because the turn just ended is reported stale', async () => {
  const { clock, host, bridge, instance } = await started()
  instance.turnStarted('t-1', undefined, 'p-1')
  host.abortTurn = () => Promise.reject(new Error('$.turn.abort: no turn is running (asked for t-1)'))
  bridge.send({ kind: 'abort', id: 'c-1', turnId: 't-1' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'stale' })
  assert.ok(host.debugLines.some((line) => line.includes('no turn is running')))
})

test('a failing read of the session state is logged, and the command is tried again after the backoff', async () => {
  const { clock, host, bridge } = await started()
  const read = host.activity.bind(host)
  host.activity = () => Promise.reject(new Error('the host is gone'))
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  assert.equal(bridge.of('start').length, 0)
  assert.ok(host.debugLines.some((line) => line.includes('the host is gone')))
  host.activity = read
  await clock.advance(1000)
  assert.deepEqual(host.submitted, ['hello'])
})

test('a start that got no answer is asked again after the backoff, however often the session went idle meanwhile', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.bridge.decisions.set('c-1', 'held')
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  for (let i = 0; i < 5; i += 1) instance.activityChanged({ status: 'idle' })
  await settle()
  bridge.releaseStart('lost')
  await clock.advance(999)
  assert.equal(bridge.of('start').length, 1, 'not again before the backoff')
  await clock.advance(1)
  assert.equal(bridge.of('start').length, 2)
  assert.deepEqual(host.submitted, ['hello'])
})

test('a `void` naming a new attempt keeps the session lane for it: the next message waits until it is listed and ran', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.decisions.set('c-1', 'void')
    world.bridge.agains.set('c-1', 'c-1~2')
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'one' }, { kind: 'submit', id: 'c-2', text: 'two' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('start').map((seen) => seen.commandId),
    ['c-1'],
    'c-2 waits',
  )
  bridge.send({ kind: 'submit', id: 'c-1~2', text: 'one' }, { kind: 'submit', id: 'c-2', text: 'two' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['one', 'two'])
})

test('a `void` naming a new attempt for an abort keeps no place in the session lane: the next message goes at once', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.decisions.set('c-1', 'held')
    world.bridge.agains.set('c-1', 'c-1~2')
  })
  bridge.send({ kind: 'abort', id: 'c-1', turnId: 't-1' })
  await clock.advance(0)
  bridge.releaseStart('void')
  await clock.advance(0)
  bridge.send({ kind: 'submit', id: 'c-2', text: 'two' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['two'])
})

test('a command the bridge voided and keeps listing is not asked about again, and the polls slow to one a second', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.decisions.set('c-1', 'void')
    for (let i = 0; i < 50; i += 1) {
      world.bridge.queued.push({
        kind: 'holder',
        takeover: false,
        commands: [{ kind: 'submit', id: 'c-1', text: 'x' }],
      })
    }
  })
  await clock.advance(10_000)
  assert.equal(bridge.of('start').length, 1)
  assert.deepEqual(host.submitted, [])
  assert.ok(bridge.of('poll').length <= 12, `${String(bridge.of('poll').length)} polls in 10 s`)
})

test('a registration lists a command whose start is out, so the bridge does not queue it again', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  bridge.decisions.set('c-1', 'held')
  const instance = new Instance(host, new BridgeClient(bridge.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  bridge.send()
  await clock.advance(1000)
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('register').at(-1)?.body.unfinished, [{ phase: 'confirming', id: 'c-1' }])
  bridge.releaseStart('execute')
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['hello'])
})

test('nothing is asked about while the instance is not registered, nor once the mod is off', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  host.activityNow = { status: 'waiting', waitingFor: 'permission prompt' }
  const bridge = new FakeBridge()
  let holdRegistration = false
  const waiting: (() => void)[] = []
  const transport: Transport = async (request) => {
    if (request.path === SESSIONS_PATH && holdRegistration) await new Promise<void>((resolve) => waiting.push(resolve))
    return bridge.transport(request)
  }
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  bridge.send({ kind: 'submit', id: 'c-1', text: 'held' })
  await clock.advance(1000)
  holdRegistration = true
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  await clock.advance(0)
  assert.equal(bridge.of('start').length, 0, 'unregistered: the registration is out')

  holdRegistration = false
  for (const release of waiting.splice(0)) release()
  host.activityNow = { status: 'waiting', waitingFor: 'permission prompt' }
  await clock.advance(0)
  await instance.sessionEnded('unload', 's-1')
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  await clock.advance(60_000)
  assert.equal(bridge.of('start').length, 0, 'the mod is off')
})

test('a slash command that asks the person for something other than a dialog is not taken for one', async () => {
  const { clock, host, bridge, instance } = await started()
  host.runCommand = () => {
    instance.activityChanged({ status: 'waiting', waitingFor: 'permission prompt' })
    return Promise.resolve('Done.')
  }
  bridge.send({ kind: 'slash', id: 'c-1', name: 'review', args: '' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'ran', text: 'Done.' })
})

test('the session going idle while the lane reads the state is not missed', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.activityNow = { status: 'busy' }
  })
  let answer: (activity: { status: 'busy' }) => void = () => undefined
  const read = host.activity.bind(host)
  host.activity = () =>
    new Promise((resolve) => {
      answer = resolve
    })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  host.activity = read
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  answer({ status: 'busy' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['hello'])
})

test('a lane that finds the link gone after a slash command takes no more commands until it is back', async () => {
  const { clock, host, bridge } = await started()
  let finish: (text: string | undefined) => void = () => undefined
  host.runCommand = (name) => {
    host.commands.push(`/${name}`)
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  bridge.send({ kind: 'slash', id: 'c-1', name: 'compact', args: '' }, { kind: 'submit', id: 'c-2', text: 'after' })
  await clock.advance(0)
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(0)
  finish('Compacted.')
  await clock.advance(0)
  assert.deepEqual(host.submitted, [], 'not registered: c-2 waits')
  await clock.advance(1000)
  assert.deepEqual(host.submitted, [], 'registered again: c-2 waits for the bridge to list it again')
  bridge.send({ kind: 'submit', id: 'c-2', text: 'after' })
  await clock.advance(0)
  assert.deepEqual(host.submitted, ['after'])
})

test('each start the bridge did not answer is asked again after its own backoff, which grows: 1, 2, 4, then 5 s', async () => {
  const { clock, bridge, instance } = await started((world) => {
    world.bridge.decisions.set('c-1', 'lost')
    world.bridge.decisions.set('c-2', 'lost')
  })
  instance.turnStarted('t-1', undefined, 'p-1')
  bridge.send({ kind: 'abort', id: 'c-1', turnId: 't-1' }, { kind: 'abort', id: 'c-2', turnId: 't-1' })
  await clock.advance(0)
  assert.deepEqual(clock.waiting(), [1000, 1000])
  const asked = (): number => bridge.of('start').filter((seen) => seen.commandId === 'c-1').length
  for (const [wait, times] of [
    [999, 1],
    [1, 2],
    [1999, 2],
    [1, 3],
    [4000, 4],
    [BACKOFF_CAP_MS, 5],
    [BACKOFF_CAP_MS, 6],
  ] as const) {
    bridge.decisions.set('c-1', 'lost')
    await clock.advance(wait)
    assert.equal(asked(), times, `after ${String(wait)} ms more`)
  }
})

test('an abort when no turn runs is stale', async () => {
  const { clock, host, bridge } = await started()
  bridge.send({ kind: 'abort', id: 'c-1', turnId: 't-1' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('done')[0]?.body.result, { outcome: 'stale' })
  assert.deepEqual(host.aborted, [])
})

test('a start that got no answer is asked again while a registration is out, and listed as confirming in it', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  let loseStarts = true
  let holdRegistration = false
  const waiting: (() => void)[] = []
  const transport: Transport = async (request) => {
    if (request.path === SESSIONS_PATH && holdRegistration) await new Promise<void>((resolve) => waiting.push(resolve))
    const answer = await bridge.transport(request)
    if (request.path.endsWith('/start') && loseStarts) throw new Error('socket hang up')
    return answer
  }
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  bridge.decisions.set('c-1', 'void')
  bridge.send({ kind: 'abort', id: 'c-1', turnId: 't-1' })
  await clock.advance(0)
  holdRegistration = true
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  const asked = bridge.of('start').length
  loseStarts = false
  await clock.advance(5000)
  assert.equal(bridge.of('start').length, asked + 1, 'asked again, the registration still out')
  for (const release of waiting.splice(0)) release()
  await clock.advance(0)
  assert.deepEqual(bridge.of('register').at(-1)?.body.unfinished, [{ phase: 'confirming', id: 'c-1' }])
  await clock.advance(5000)
  assert.equal(bridge.of('start').length, asked + 1, 'voided: never asked again')
  assert.equal(bridge.of('done').length, 0, 'and never run')
})

test('a result whose done got no answer is sent again after the instance lost the session meanwhile', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  let loseDones = 1
  const transport: Transport = async (request) => {
    if (request.path.endsWith('/done') && loseDones > 0) {
      loseDones -= 1
      throw new Error('connect ECONNREFUSED')
    }
    return bridge.transport(request)
  }
  const host = new FakeHost(clock)
  let finish: (text: string | undefined) => void = () => undefined
  host.runCommand = (name) => {
    host.commands.push(`/${name}`)
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  const a = new Instance(host, new BridgeClient(transport, 'tok'), { ...IDENTITY, pid: 100, instanceId: 'i-a' }, 's-1')
  a.start()
  await clock.advance(0)
  bridge.enqueue('s-1', { kind: 'slash', id: 'c-1', name: 'compact', args: '' })
  await clock.advance(0)
  assert.deepEqual(host.commands, ['/compact'])
  const identityB = { ...IDENTITY, pid: 200, instanceId: 'i-b', loadedAt: clock.now }
  const b = new Instance(new FakeHost(clock), new BridgeClient(bridge.transport, 'tok'), identityB, 's-1')
  b.start()
  await clock.advance(1000)
  assert.equal(bridge.instanceOf('s-1'), 'i-b')
  finish('compacted')
  await clock.advance(60_000)
  assert.equal(loseDones, 0, 'the first done did not reach the bridge')
  assert.deepEqual(bridge.results.get('c-1'), { outcome: 'ran', text: 'compacted' }, 'sent again, standing by')
  assert.deepEqual(bridge.violations, [])
})

test('a submit Claude Code refuses because no session is bound (it is exiting) is left for the next holder', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.submit = (text) => {
      world.host.submitted.push(text)
      return Promise.reject(
        new Error(
          'feishu-cc: $.prompt.submit is not available in this mode: no session is bound in this process (the REPL has not mounted and no headless session is built); catch it and carry on',
        ),
      )
    }
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' }, { kind: 'submit', id: 'c-2', text: 'more' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('done').map((seen) => seen.body.result),
    [{ outcome: 'sessionLeft' }],
    'not failed',
  )
  assert.deepEqual(host.submitted, ['hello'])
  bridge.send({ kind: 'submit', id: 'c-3', text: 'again' })
  instance.activityChanged({ status: 'idle' })
  await clock.advance(60_000)
  assert.deepEqual(host.submitted, ['hello'], 'nothing more is taken in this session, idle or not, until a turn runs')
  assert.deepEqual(
    bridge.of('start').map((seen) => seen.commandId),
    ['c-1'],
  )

  host.submit = (text) => {
    host.submitted.push(text)
    return Promise.resolve({ entered: true })
  }
  instance.activityChanged({ status: 'busy' })
  instance.activityChanged({ status: 'idle' })
  bridge.send({ kind: 'submit', id: 'c-4', text: 'mounted' })
  await clock.advance(1000)
  assert.deepEqual(host.submitted, ['hello', 'again', 'mounted'], 'a turn ran there: it was only not mounted yet')
})

test('a submit that fails for another reason is reported failed, and the lane goes on', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.host.submit = (text) => {
      world.host.submitted.push(text)
      return text === 'hello'
        ? Promise.reject(new Error('is not available in this mode: hooks are off'))
        : Promise.resolve({ entered: true })
    }
  })
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' }, { kind: 'submit', id: 'c-2', text: 'more' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('done').map((seen) => seen.body.result.outcome),
    ['failed', 'accepted'],
  )
  assert.deepEqual(host.submitted, ['hello', 'more'])
})

test('a command that has not returned is listed as running in every poll until it does (protocol rule 15)', async () => {
  const { clock, host, bridge } = await started()
  let finish: (text: string | undefined) => void = () => undefined
  host.runCommand = (name) => {
    host.commands.push(`/${name}`)
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  bridge.send({ kind: 'slash', id: 'c-1', name: 'compact', args: '' })
  await clock.advance(0)
  bridge.send()
  await clock.advance(1000)
  assert.deepEqual(bridge.of('poll').at(-1)?.body.running, ['c-1'])
  finish('compacted')
  await clock.advance(0)
  bridge.send()
  await clock.advance(1000)
  assert.deepEqual(bridge.of('poll').at(-1)?.body.running, [])
})

test('a result whose done got no answer goes in the registration that goes out before the retry, and no done follows', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  let loseDones = 1
  const transport: Transport = async (request) => {
    if (request.path.endsWith('/done') && loseDones > 0) {
      loseDones -= 1
      throw new Error('connect ECONNREFUSED')
    }
    return bridge.transport(request)
  }
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  bridge.send({ kind: 'submit', id: 'c-1', text: 'hello' })
  await clock.advance(0)
  assert.equal(loseDones, 0)
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.deepEqual(bridge.of('register').at(-1)?.body.unfinished, [
    { phase: 'finished', id: 'c-1', result: { outcome: 'accepted' } },
  ])
  await clock.advance(60_000)
  assert.equal(bridge.of('done').length, 0, 'the registration told the bridge')
  assert.deepEqual(host.submitted, ['hello'])
})
