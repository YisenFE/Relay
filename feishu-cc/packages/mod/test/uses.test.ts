import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Kept } from '../src/host.ts'
import { Uses } from '../src/uses.ts'
import { CLOCK_START, FakeClock, FakeHost } from './fakes.ts'

const PID = 4242

/** A host whose `$.state` holds `kept`, and the clock at CLOCK_START; `writes` counts what the mod keeps. */
function hostWith(kept?: Kept): { host: FakeHost; writes: Kept[] } {
  const host = new FakeHost(new FakeClock())
  host.keptValue = kept
  const writes: Kept[] = []
  const keep = host.keep.bind(host)
  host.keep = (value) => {
    writes.push(value)
    return keep(value)
  }
  return { host, writes }
}

function uses(
  host: FakeHost,
  startedAt: number | undefined = CLOCK_START - 100,
  loadedAt = CLOCK_START,
  enteredNow = true,
): Uses {
  return new Uses(host, { pid: PID, loadedAt, startedAt, enteredNow }, 's-1')
}

/** What the host keeps now (read through a call, so that no earlier assignment narrows it). */
const keptIn = (host: FakeHost): Kept | undefined => host.keptValue

const kept = (fields: Partial<Kept>): Kept => ({
  sessionId: 's-1',
  pid: PID,
  usedAt: CLOCK_START - 5000,
  useSeq: 3,
  loadSeq: CLOCK_START - 5000,
  ...fields,
})

test('a load at the process start opens the session: a use, kept with the clock it was seen at', async () => {
  const { host } = hostWith()
  const fields = await uses(host).fields()
  assert.deepEqual(fields, {
    usedAt: CLOCK_START,
    useSeq: 1,
    fresh: true,
    observedAt: CLOCK_START,
    loadSeq: CLOCK_START,
  })
  assert.deepEqual(host.keptValue, {
    sessionId: 's-1',
    pid: PID,
    usedAt: CLOCK_START,
    useSeq: 1,
    loadSeq: CLOCK_START,
    observedAt: CLOCK_START,
  })
})

test('a load whose first hook found a prompt id is no use, however soon after the start: the start stands', async () => {
  const startedAt = CLOCK_START - 100
  const turnedOn = await uses(hostWith().host, startedAt, CLOCK_START, false).fields()
  assert.deepEqual(turnedOn, { usedAt: startedAt, useSeq: 0, fresh: false, loadSeq: CLOCK_START })
  const facts = { pid: PID, loadedAt: CLOCK_START, startedAt: undefined, enteredNow: false }
  const unknown = await new Uses(hostWith().host, facts, 's-1').fields()
  assert.deepEqual(unknown, { usedAt: 0, useSeq: 0, fresh: false, loadSeq: CLOCK_START })
})

test('a load whose first hook found no prompt id enters the session, however long after the start (the picker)', async () => {
  const startedAt = CLOCK_START - 3_600_000
  const entered = await uses(hostWith().host, startedAt).fields()
  assert.deepEqual(entered, {
    usedAt: CLOCK_START,
    useSeq: 1,
    fresh: true,
    observedAt: CLOCK_START,
    loadSeq: CLOCK_START,
  })
})

test('a reload goes on from what the earlier load kept, after it in load order, with no use of its own', async () => {
  const { host } = hostWith(kept({}))
  const reloaded = uses(host)
  assert.equal(await reloaded.followsLoad(), true)
  assert.deepEqual(await reloaded.fields(), {
    usedAt: CLOCK_START - 5000,
    useSeq: 3,
    fresh: false,
    loadSeq: CLOCK_START,
  })
  assert.equal(await uses(hostWith().host).followsLoad(), false)
})

test('a reload with the clock set back still comes after the earlier load', async () => {
  const { host } = hostWith(kept({ loadSeq: CLOCK_START + 60_000 }))
  assert.equal((await uses(host).fields()).loadSeq, CLOCK_START + 60_001)
})

test('a use the earlier load kept and the bridge never adopted is still to be sent, with the clock it was seen at', async () => {
  const { host } = hostWith(kept({ observedAt: CLOCK_START - 4000 }))
  const reloaded = uses(host)
  assert.equal(await reloaded.pending(), true)
  assert.deepEqual(await reloaded.fields(), {
    usedAt: CLOCK_START - 5000,
    useSeq: 3,
    fresh: true,
    observedAt: CLOCK_START - 4000,
    loadSeq: CLOCK_START,
  })
})

test('what cannot be read counts as nothing kept and as no use, so that a reload never passes for opening', async () => {
  const { host } = hostWith()
  host.kept = () => Promise.reject(new Error('guard said no'))
  const load = uses(host)
  assert.deepEqual(await load.fields(), { usedAt: CLOCK_START - 100, useSeq: 0, fresh: false, loadSeq: CLOCK_START })
  assert.equal(await load.followsLoad(), true)
  assert.match(host.debugLines.join('\n'), /could not be read: guard said no/)
  assert.deepEqual(await load.used(CLOCK_START + 10), { usedAt: CLOCK_START + 10, useSeq: 1 }, 'a use is still kept')
  assert.equal(keptIn(host)?.useSeq, 1)
})

test('what another process, or this one on another session, kept is not this load’s; only its load order counts', async () => {
  const other = uses(hostWith(kept({ pid: PID + 1, loadSeq: CLOCK_START + 9000 })).host)
  assert.deepEqual(await other.fields(), {
    usedAt: CLOCK_START,
    useSeq: 1,
    fresh: true,
    observedAt: CLOCK_START,
    loadSeq: CLOCK_START,
  })
  const { host } = hostWith(kept({ sessionId: 's-0', useSeq: 7, loadSeq: CLOCK_START + 9000 }))
  const elsewhere = uses(host)
  assert.deepEqual(await elsewhere.fields(), {
    usedAt: CLOCK_START,
    useSeq: 1,
    fresh: true,
    observedAt: CLOCK_START,
    loadSeq: CLOCK_START + 9001,
  })
  host.keptValue = kept({ sessionId: 's-0', useSeq: 9 })
  assert.deepEqual(await elsewhere.used(CLOCK_START + 5), { usedAt: CLOCK_START + 5, useSeq: 2 }, 'its uses are not')
})

test('a use counts once more and never runs back in time; the bridge adopting it clears what was kept unadopted', async () => {
  const { host } = hostWith(kept({}))
  const load = uses(host)
  assert.deepEqual(
    await load.used(CLOCK_START - 9000),
    { usedAt: CLOCK_START - 5000, useSeq: 4 },
    'the clock was set back',
  )
  assert.equal(keptIn(host)?.observedAt, CLOCK_START - 9000)
  assert.equal(await load.pending(), true)
  await load.adopted(4, CLOCK_START - 5000)
  assert.equal(await load.pending(), false)
  assert.equal(keptIn(host)?.observedAt, undefined, 'a reload now has nothing to send')
  assert.equal((await load.fields()).fresh, false)
})

test('an adoption keeps the bridge’s later time; one that changes nothing writes nothing', async () => {
  const { host, writes } = hostWith(kept({}))
  const load = uses(host)
  await load.fields()
  const before = writes.length
  await load.adopted(3, CLOCK_START - 5000)
  await load.adopted(2, CLOCK_START - 6000)
  assert.equal(writes.length, before)
  await load.used(CLOCK_START)
  await load.adopted(3, CLOCK_START + 1)
  assert.equal(await load.pending(), true, 'an older use adopted leaves the newer one to send')
  assert.equal(keptIn(host)?.observedAt, CLOCK_START)
  assert.equal(keptIn(host)?.usedAt, CLOCK_START + 1)
  await load.adopted(4, CLOCK_START + 1)
  assert.equal(keptIn(host)?.observedAt, undefined)
})

test('a use another load of the process kept meanwhile is taken in, and never written over', async () => {
  const { host } = hostWith(kept({}))
  const load = uses(host)
  await load.fields()
  host.keptValue = kept({ useSeq: 4, usedAt: CLOCK_START + 50, observedAt: CLOCK_START + 40 })
  assert.deepEqual(await load.unreported(), { usedAt: CLOCK_START + 50, useSeq: 4 })
  assert.deepEqual(await load.fields(), {
    usedAt: CLOCK_START + 50,
    useSeq: 4,
    fresh: true,
    observedAt: CLOCK_START + 40,
    loadSeq: CLOCK_START,
  })
  host.keptValue = kept({ useSeq: 5, usedAt: CLOCK_START + 60, observedAt: CLOCK_START + 60 })
  await load.adopted(4, CLOCK_START + 70)
  assert.deepEqual(
    host.keptValue,
    kept({ useSeq: 5, usedAt: CLOCK_START + 70, observedAt: CLOCK_START + 60, loadSeq: CLOCK_START }),
  )
})

test('a use counts after the one another load of the process kept meanwhile, never as the same one', async () => {
  const { host } = hostWith(kept({}))
  const load = uses(host)
  await load.fields()
  host.keptValue = kept({ useSeq: 4, usedAt: CLOCK_START + 50, observedAt: CLOCK_START + 50 })
  assert.deepEqual(await load.used(CLOCK_START + 60), { usedAt: CLOCK_START + 60, useSeq: 5 })
  assert.equal(keptIn(host)?.useSeq, 5)
})

test('a use another load kept as adopted is not sent again; its later time is taken', async () => {
  const { host } = hostWith(kept({ observedAt: CLOCK_START - 4000 }))
  const load = uses(host)
  assert.equal(await load.pending(), true)
  host.keptValue = kept({ usedAt: CLOCK_START - 3000 })
  assert.equal(await load.unreported(), undefined)
  assert.deepEqual(await load.fields(), { usedAt: CLOCK_START - 3000, useSeq: 3, fresh: false, loadSeq: CLOCK_START })
})

test('a newer load’s order, written meanwhile, is never written over by an older one', async () => {
  const { host } = hostWith(kept({}))
  const load = uses(host)
  await load.fields()
  host.keptValue = kept({ loadSeq: CLOCK_START + 1000 })
  await load.used(CLOCK_START)
  assert.equal(keptIn(host)?.loadSeq, CLOCK_START + 1000)
})

test('a move to another session is a use there, going on in count and load order', async () => {
  const { host } = hostWith(kept({}))
  const load = uses(host)
  await load.moved('s-2', CLOCK_START + 10)
  assert.deepEqual(host.keptValue, {
    sessionId: 's-2',
    pid: PID,
    usedAt: CLOCK_START + 10,
    useSeq: 4,
    loadSeq: CLOCK_START,
    observedAt: CLOCK_START + 10,
  })
})

test('a failed write is noted and changes nothing the load knows', async () => {
  const { host } = hostWith()
  host.keep = () => Promise.reject(new Error('full'))
  const load = uses(host)
  assert.deepEqual(await load.used(CLOCK_START + 1), { usedAt: CLOCK_START + 1, useSeq: 2 })
  assert.match(host.debugLines.join('\n'), /could not be written: full/)
})

test('a load after one whose process start could not be read takes its time on as it was: 0, not a time of its own', async () => {
  // The earlier load, unable to read the start, kept usedAt 0 (Uses.begin): the order among such members is the
  // bridge's to settle, so the next load reports the same 0.
  const { host } = hostWith(kept({ usedAt: 0, useSeq: 0 }))
  const fields = await uses(host, undefined, CLOCK_START, false).fields()
  assert.equal(fields.usedAt, 0)
})
