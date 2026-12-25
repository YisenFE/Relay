// What the members' logic keeps in the store (protocol rule 18; spec §7.2 "状态库", "形状"): the members of each
// session, the holder, the newest instance of each process and the config dirs registrations named, and nothing that
// no longer names a member, so that the store does not only grow. Through the module itself, by a relative path, so
// that mutator's worker runs these against its mutants (the contract cases reach it by the bridge's package name).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Registration } from '@feishu-cc/mod/protocol'
import { Members, type MembersPorts, type MembersStore } from '../src/plugins/claude-code/members.ts'
import { UNREADABLE } from '../src/plugins/claude-code/process-start.ts'

/** A fixed clock, and processes that run unless their pid is in `gone`. */
function ports(gone: ReadonlySet<number>): MembersPorts {
  return {
    now: () => 1000,
    startOf: (pid) => (gone.has(pid) ? undefined : 'started'),
    sessionOf: () => UNREADABLE,
    ended: () => undefined,
  }
}

function members(gone: ReadonlySet<number>): Members {
  return new Members(ports(gone))
}

/** A registration of `instanceId` in process `pid` on `sessionId`, used at `usedAt`, as the newest load. */
function registration(instanceId: string, pid: number, sessionId: string, usedAt: number): Registration {
  return {
    sessionId,
    instanceId,
    usedAt,
    useSeq: 0,
    fresh: false,
    loadSeq: 1,
    transcriptPath: `/u/.claude/projects/p/${sessionId}.jsonl`,
    cwd: '/work',
    pid,
    launch: { kind: 'terminal' },
    configDir: '/u/.claude',
    configDirEnv: null,
    claudeVersion: '2.1.337',
    modVersion: '0.0.0',
    activity: { status: 'idle' },
    seq: 0,
    unfinished: [],
  }
}

/** The registration is taken: its instance counts, and its process joins the session. */
function join(on: Members, read: Registration): void {
  assert.equal(on.arrive(read).counts, true)
  on.join(read)
}

/** The sessions and the processes the store keeps. */
function kept(store: MembersStore): [string[], string[]] {
  return [store.places.map((place) => place.sessionId), store.newest.map((newest) => newest.process)]
}

test('once its members are gone, the store keeps neither the session nor their processes; the config dirs stay', () => {
  const gone = new Set<number>()
  const on = members(gone)
  join(on, registration('i-a', 100, 's-1', 1))
  join(on, registration('i-b', 200, 's-2', 1))
  assert.deepEqual(kept(on.store()), [
    ['s-1', 's-2'],
    ['100 started', '200 started'],
  ])
  gone.add(100)
  assert.equal(on.holderOf('s-1'), undefined, 'its process ended')
  assert.deepEqual(kept(on.store()), [['s-2'], ['200 started']])
  assert.deepEqual(on.store().configDirs, ['/u/.claude'], 'rule 1 still reads the records there')
})

test('a process that moves to another session leaves no empty session in the store; one that left stays a member', () => {
  const on = members(new Set())
  join(on, registration('i-a', 100, 's-1', 1))
  join(on, registration('i-a', 100, 's-2', 1))
  assert.deepEqual(kept(on.store()), [['s-2'], ['100 started']])
  assert.equal(on.leave('s-2', 'i-a'), true)
  assert.deepEqual(kept(on.store()), [['s-2'], ['100 started']], 'its mod off, it is still present (rule 1)')
})

test('what the store keeps restores the same members, and stores the same again', () => {
  const on = members(new Set())
  join(on, registration('i-a', 100, 's-1', 1))
  join(on, registration('i-b', 200, 's-1', 2))
  join(on, registration('i-c', 300, 's-2', 1))
  join(on, registration('i-c', 300, 's-3', 1))
  const store = on.store()
  const restored = Members.restored(ports(new Set()), store)
  assert.deepEqual(restored.store(), store)
  assert.deepEqual(kept(store), [
    ['s-1', 's-3'],
    ['100 started', '200 started', '300 started'],
  ])
})

test('a member keeps every instance its process registered on the session: a move to another session hands them all on, and the member gone from the session takes them with it', () => {
  const on = members(new Set())
  join(on, registration('i-a', 100, 's-1', 1))
  join(on, { ...registration('i-b', 100, 's-1', 1), loadSeq: 2 })
  join(on, { ...registration('i-b', 100, 's-1', 1), loadSeq: 2 })
  join(on, registration('i-x', 200, 's-1', 1))
  assert.deepEqual(
    on.store().places[0]?.members.map((member) => member.instances),
    [['i-a', 'i-b'], ['i-x']],
    'each once, in the order they registered',
  )
  const read = { ...registration('i-b', 100, 's-2', 1), loadSeq: 2 }
  assert.equal(on.arrive(read).counts, true)
  assert.deepEqual(on.join(read).moved, { from: 's-1', instances: ['i-a', 'i-b'] })
  assert.deepEqual(
    on.store().places.map((place) => [place.sessionId, place.members.map((member) => member.instances)]),
    [
      ['s-1', [['i-x']]],
      ['s-2', [['i-b']]],
    ],
    'what the process used on s-1 went with its member',
  )
})

test('a registration moves nothing when its process was on no other session: the first, another on the same session, another process’s', () => {
  const on = members(new Set())
  const first = registration('i-a', 100, 's-1', 1)
  on.arrive(first)
  assert.equal(on.join(first).moved, undefined)
  assert.equal(on.join(first).moved, undefined, 'the same session again')
  const other = registration('i-x', 200, 's-2', 1)
  on.arrive(other)
  assert.equal(on.join(other).moved, undefined)
})

test('a move is told with the registering instance among those used, even one that never registered the session it leaves', () => {
  const on = members(new Set())
  join(on, registration('i-a', 100, 's-1', 1))
  const read = { ...registration('i-b', 100, 's-2', 1), loadSeq: 2 }
  assert.deepEqual(on.arrive(read), { counts: true, retired: 'i-a' })
  assert.deepEqual(on.join(read).moved, { from: 's-1', instances: ['i-a', 'i-b'] })
})

test('what the store gives and what was restored from it are copies: a later registration changes neither', () => {
  const on = members(new Set())
  join(on, registration('i-a', 100, 's-1', 1))
  const store = on.store()
  const restored = Members.restored(ports(new Set()), store)
  join(on, { ...registration('i-b', 100, 's-1', 1), loadSeq: 2 })
  join(restored, { ...registration('i-b', 100, 's-1', 1), loadSeq: 2 })
  assert.deepEqual(store.places[0]?.members[0]?.instances, ['i-a'])
})

test('a process that ended leaves nothing of its loads behind: an instance it replaced is no longer known as replaced, but unknown', () => {
  const gone = new Set<number>()
  const on = members(gone)
  join(on, registration('i-a', 100, 's-1', 1))
  const newer = { ...registration('i-b', 100, 's-1', 1), loadSeq: 2 }
  join(on, newer)
  assert.equal(on.standing('s-1', 'i-a'), 'replaced')
  gone.add(100)
  assert.equal(on.holderOf('s-1'), undefined, 'its process ended')
  assert.deepEqual([on.standing('s-1', 'i-a'), on.standing('s-1', 'i-b')], ['unknown', 'unknown'])
  gone.delete(100)
  join(on, registration('i-a', 100, 's-1', 1))
  assert.equal(on.standing('s-1', 'i-a'), 'holder', 'its loads forgotten, a registration of the pid is taken anew')
})

test('as things stand, a session whose one member’s process ended has no holder and no member chosen, and keeps the member until a change drops it; the holder’s pid of a session nobody holds, or nobody registered, is none', () => {
  const gone = new Set<number>()
  const on = members(gone)
  assert.deepEqual([on.holderPid('s-1'), on.holderPidNow('s-1')], [undefined, undefined], 'nobody registered it')
  join(on, registration('i-a', 100, 's-1', 1))
  assert.deepEqual([on.holderPid('s-1'), on.holderPidNow('s-1')], [100, 100])
  gone.add(100)
  assert.deepEqual([on.standingNow('s-1', 'i-a'), on.holderPidNow('s-1')], ['unknown', undefined])
  assert.deepEqual(kept(on.store()), [['s-1'], ['100 started']], 'changing nothing')
  gone.delete(100)
  assert.equal(on.leave('s-1', 'i-a'), true)
  assert.deepEqual([on.holderPid('s-1'), on.holderPidNow('s-1'), on.holderOf('s-1')], [undefined, undefined, undefined])
  join(on, registration('i-a', 100, 's-1', 1))
  assert.deepEqual(
    [on.standing('s-1', 'i-a'), on.holderPid('s-1')],
    ['holder', 100],
    'its mod back on, it counts again',
  )
})
