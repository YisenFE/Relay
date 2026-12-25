// The core seam for pairing (M5 ticket 21; spec §4.4 "入口" step 0, §16.3 "配对"): the pairing code as the host gives it
// to the core, issued and asked here as the admin endpoint does, and messages through `inbound.claim` as the fake
// adapter plugin reaches it through its kernel token. config.update goes through a fake write-back that records each
// call with the pairing row's state at that moment, and that applies the allowlist it is given to the configuration in
// effect, as the reload a real write queues would, unless the test has it refuse or throw.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConfigWriter } from '../src/core/config-service.ts'
import { PAIR_CODE_MS, PAIR_TRIES } from '../src/core/pairing.ts'
import type { ConfigChange, WriteResult } from '../src/host/config-file.ts'
import { CONNECTED_AT, coreWorld, message, readySession, SENDER, stateIn, states, type World } from './core-world.ts'

const START = Date.UTC(2026, 11, 9, 8, 0, 0)
const STRANGER = 'ou_stranger'

/** One call of the fake write-back: what it was asked to write, and the store as it stood then. */
interface Write {
  readonly changes: readonly ConfigChange[]
  /** The state of the message the test names (`watching`) when the write-back was called; undefined for no row. */
  readonly row: unknown
  readonly inTransaction: boolean
}

interface Paired {
  readonly w: World
  readonly writes: Write[]
  /** The message whose row each write records the state of. */
  watching: string
  /** What the write-back answers once it has recorded the call: the allowlist applied, and ok, unless a test sets it. */
  answer: (changes: readonly ConfigChange[]) => WriteResult
}

/** A core world whose config.update goes through the fake write-back of `Paired`. */
async function pairWorld(t: { after(fn: () => unknown): void }): Promise<Paired> {
  const made: { paired?: Paired } = {}
  const writeConfig: ConfigWriter = (changes) => {
    const { paired } = made
    assert.ok(paired)
    const { w } = paired
    paired.writes.push({ changes, row: stateIn(w.db, paired.watching), inTransaction: w.db.isTransaction })
    return paired.answer(changes)
  }
  const w = await coreWorld(t, { writeConfig })
  made.paired = {
    w,
    writes: [],
    watching: 'om_code',
    answer: (changes) => {
      for (const change of changes) {
        assert.deepEqual(change.path, ['security', 'allowlist'], 'pairing writes the allowlist alone')
        assert.ok(Array.isArray(change.value))
        w.config = { ...w.config, security: { ...w.config.security, allowlist: change.value.map(String) } }
      }
      return { ok: true }
    },
  }
  return made.paired
}

/** How many rows the inbound table holds. */
function rows(w: World): unknown {
  return w.db.prepare('SELECT count(*) AS n FROM inbound').get()?.['n']
}

/** Six digits that are not `code`. */
function notCode(code: string, n = 1): string {
  return String((Number(code) + n) % 1_000_000).padStart(6, '0')
}

test('a code is six digits, valid for 10 minutes; issuing another makes the one before it gone, and it pairs nothing', async (t) => {
  const { w, writes } = await pairWorld(t)
  assert.deepEqual(w.pairing.ask('123456'), { state: 'gone' }, 'none issued since the start')
  const first = w.pairing.issue()
  assert.match(first.code, /^[0-9]{6}$/)
  assert.equal(first.expiresAt, new Date(START + PAIR_CODE_MS).toISOString())
  assert.deepEqual(w.pairing.ask(first.code), { state: 'waiting' })
  w.clock.advance(1000)
  let second = w.pairing.issue()
  while (second.code === first.code) second = w.pairing.issue()
  assert.equal(second.expiresAt, new Date(START + 1000 + PAIR_CODE_MS).toISOString(), 'its 10 minutes from now')
  assert.deepEqual(w.pairing.ask(first.code), { state: 'gone' })
  assert.deepEqual(w.pairing.ask(second.code), { state: 'waiting' })
  const old = await w.via.inbound.claim(message(w, 'om_old', null, { sender: STRANGER, text: first.code }))
  assert.deepEqual(old, { outcome: 'refused' })
  const mine = await w.via.inbound.claim(message(w, 'om_mine', null, { text: first.code }))
  assert.deepEqual(mine, { outcome: 'first', state: 'awaiting_pick' }, 'an allowlisted sender’s old code is a message')
  assert.deepEqual([writes, w.config.security.allowlist], [[], [SENDER]])
  assert.deepEqual(w.pairing.ask(second.code), { state: 'waiting' })
})

test('a stranger sends the code: its row handled (prompt, live) before the allowlist is written as the stranger alone; paired, and the code used up', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  const { code } = w.pairing.issue()
  const commits = w.commits.length
  const claimed = await w.via.inbound.claim(message(w, 'om_code', null, { sender: STRANGER, text: code }))
  assert.deepEqual(claimed, { outcome: 'paired' })
  assert.deepEqual(p.writes, [
    { changes: [{ path: ['security', 'allowlist'], value: [STRANGER] }], row: 'handled', inTransaction: false },
  ])
  assert.deepEqual(w.config.security.allowlist, [STRANGER])
  const row = w.via.inbound.get('om_code')
  assert.ok(row)
  assert.deepEqual(
    [row.kind, row.path, row.state, row.attempt, row.sessionId, row.threadId, row.text, row.createTime],
    ['prompt', 'live', 'handled', 1, null, null, code, START],
  )
  const settled = w.db.prepare('SELECT settled_at FROM inbound WHERE key = ?').get('om_code')?.['settled_at']
  assert.equal(settled, START, 'settled as it is registered: kept 7 days')
  assert.deepEqual(w.commits.slice(commits), [
    [
      {
        hook: 'inbound.state',
        key: 'om_code',
        sessionId: null,
        state: 'handled',
        attempt: 1,
        reason: null,
        replay: false,
      },
    ],
  ])
  assert.deepEqual(w.pairing.ask(code), { state: 'paired', openId: STRANGER })
  assert.deepEqual(w.logs, [
    { level: 'info', event: 'pair.paired', extra: { detail: { key: 'om_code', sender: STRANGER } } },
  ])
  assert.deepEqual(w.claims, [], 'no message was routed')
  const again = await w.via.inbound.claim(message(w, 'om_again', null, { sender: STRANGER, text: code }))
  assert.deepEqual(again, { outcome: 'first', state: 'awaiting_pick' }, 'used up: the code is a message of the paired')
  assert.equal(p.writes.length, 1)
  w.clock.advance(PAIR_CODE_MS)
  assert.deepEqual(w.pairing.ask(code), { state: 'paired', openId: STRANGER }, 'how it ended outlasts its expiry')
})

test('an allowlisted sender sends the code in a topic: paired the same, and the allowlist is that sender alone', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  w.config = { ...w.config, security: { allowlist: ['ou_first', SENDER], dirs: ['/'] } }
  const topic = await readySession(w)
  const { code } = w.pairing.issue()
  const claimed = await w.via.inbound.claim(message(w, 'om_code', topic, { text: code }))
  assert.deepEqual(claimed, { outcome: 'paired' })
  assert.deepEqual(
    p.writes.map((write) => [write.changes, write.row]),
    [[[{ path: ['security', 'allowlist'], value: [SENDER] }], 'handled']],
  )
  assert.deepEqual(w.config.security.allowlist, [SENDER], 'replaced, not added to')
  const row = w.via.inbound.get('om_code')
  assert.deepEqual([row?.state, row?.threadId, row?.sessionId], ['handled', topic, null], 'never routed to the session')
  assert.deepEqual(w.via.delivery.listable('s1'), [])
  assert.deepEqual(w.pairing.ask(code), { state: 'paired', openId: SENDER })
})

test('paired and the configuration in effect has the sender: Feishu sending the message again finds it seen and handled, no new row', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  const { code } = w.pairing.issue()
  const sent = message(w, 'om_code', null, { sender: STRANGER, text: code })
  assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'paired' })
  const commits = w.commits.length
  assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'seen', state: 'handled' })
  assert.deepEqual([rows(w), w.commits.length, p.writes.length], [1, commits, 1])
})

test('the write-back refuses a stranger’s code: pair-failed with its reason, logged; the row handled, the allowlist as it was, the code voided; the message again is refused, no new row', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  p.answer = () => ({ ok: false, reason: '配置文件当前有错，先在电脑上改对' })
  const { code } = w.pairing.issue()
  const sent = message(w, 'om_code', null, { sender: STRANGER, text: code })
  const claimed = await w.via.inbound.claim(sent)
  assert.deepEqual(claimed, { outcome: 'pair-failed', reason: '配置文件当前有错，先在电脑上改对' })
  assert.deepEqual(
    p.writes.map((write) => write.row),
    ['handled'],
    'registered before the write',
  )
  assert.deepEqual(w.logs, [
    {
      level: 'error',
      event: 'pair.failed',
      extra: {
        error: undefined,
        detail: { key: 'om_code', sender: STRANGER, reason: '配置文件当前有错，先在电脑上改对' },
      },
    },
  ])
  assert.equal(stateIn(w.db, 'om_code'), 'handled')
  assert.deepEqual(states(w), [['om_code', 'handled']])
  assert.deepEqual(w.config.security.allowlist, [SENDER])
  assert.deepEqual(w.pairing.ask(code), { state: 'failed', reason: '配置文件当前有错，先在电脑上改对' })
  assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'refused' })
  assert.equal(rows(w), 1)
  const other = message(w, 'om_other', null, { sender: STRANGER, text: code })
  assert.deepEqual(await w.via.inbound.claim(other), { outcome: 'refused' }, 'voided: it pairs nothing more')
  assert.equal(p.writes.length, 1)
})

test('the write-back refuses the code of a sender on the allowlist: pair-failed, the allowlist as it was; the message again is seen and handled, never run', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  p.answer = () => ({ ok: false, reason: '配置文件当前有错，先在电脑上改对' })
  const topic = await readySession(w)
  const { code } = w.pairing.issue()
  const sent = message(w, 'om_code', topic, { text: code })
  const claimed = await w.via.inbound.claim(sent)
  assert.deepEqual(claimed, { outcome: 'pair-failed', reason: '配置文件当前有错，先在电脑上改对' })
  assert.deepEqual(
    p.writes.map((write) => [write.changes, write.row]),
    [[[{ path: ['security', 'allowlist'], value: [SENDER] }], 'handled']],
  )
  assert.deepEqual(w.config.security.allowlist, [SENDER])
  assert.deepEqual(w.pairing.ask(code), { state: 'failed', reason: '配置文件当前有错，先在电脑上改对' })
  const commits = w.commits.length
  assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'seen', state: 'handled' })
  assert.deepEqual([rows(w), w.commits.length, w.claims, p.writes.length], [1, commits, [], 1])
  assert.deepEqual(w.via.delivery.listable('s1'), [], 'not sent to the session it was in')
  const other = message(w, 'om_other', topic, { text: code })
  assert.deepEqual(
    await w.via.inbound.claim(other),
    { outcome: 'first', state: 'sent' },
    'voided: now a message as any',
  )
  assert.equal(p.writes.length, 1)
})

test('the write-back throws: pair-failed in the error’s words, the error logged; the code voided', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  const thrown = new Error("EACCES: permission denied, open '.config.yaml.tmp-1'")
  p.answer = () => {
    throw thrown
  }
  const { code } = w.pairing.issue()
  const claimed = await w.via.inbound.claim(message(w, 'om_code', null, { sender: STRANGER, text: code }))
  assert.deepEqual(claimed, { outcome: 'pair-failed', reason: thrown.message })
  const [line] = w.logs
  assert.ok(line)
  assert.deepEqual(
    [line.level, line.event, line.extra?.detail],
    ['error', 'pair.failed', { key: 'om_code', sender: STRANGER, reason: thrown.message }],
  )
  assert.equal(line.extra?.error, thrown, 'the error itself, so the log keeps its stack')
  assert.deepEqual(w.pairing.ask(code), { state: 'failed', reason: thrown.message })
  assert.deepEqual([stateIn(w.db, 'om_code'), w.config.security.allowlist], ['handled', [SENDER]])
})

test('the code with a space before or after it is no code, and no try; exactly the code still pairs', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  const { code } = w.pairing.issue()
  for (const [n, text] of [` ${code}`, `${code} `, `${code}\n`].entries()) {
    const sent = message(w, `om_spaced_${String(n)}`, null, { sender: STRANGER, text })
    assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'refused' })
  }
  const mine = await w.via.inbound.claim(message(w, 'om_mine', null, { text: `${code} ` }))
  assert.deepEqual(mine, { outcome: 'first', state: 'awaiting_pick' })
  assert.deepEqual([p.writes, w.pairing.ask(code)], [[], { state: 'waiting' }])
  for (let n = 0; n < PAIR_TRIES - 1; n++) {
    const tried = message(w, `om_try_${String(n)}`, null, { sender: STRANGER, text: notCode(code, n + 1) })
    assert.deepEqual(await w.via.inbound.claim(tried), { outcome: 'refused' })
  }
  assert.deepEqual(w.pairing.ask(code), { state: 'waiting' }, 'the spaced ones were no tries: four tries so far')
  const sent = message(w, 'om_code', null, { sender: STRANGER, text: code })
  assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'paired' })
})

test('four wrong tries by strangers, then the code: paired', async (t) => {
  const { w } = await pairWorld(t)
  const { code } = w.pairing.issue()
  for (let n = 0; n < PAIR_TRIES - 1; n++) {
    const tried = message(w, `om_try_${String(n)}`, null, { sender: `ou_s${String(n)}`, text: notCode(code, n + 1) })
    assert.deepEqual(await w.via.inbound.claim(tried), { outcome: 'refused' })
  }
  assert.deepEqual(w.pairing.ask(code), { state: 'waiting' })
  assert.deepEqual(
    w.logs.map((line) => line.event),
    ['inbound.refused', 'inbound.refused', 'inbound.refused', 'inbound.refused'],
  )
  assert.equal(rows(w), 0, 'tries are not registered')
  const sent = message(w, 'om_code', null, { sender: STRANGER, text: code })
  assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'paired' })
  assert.deepEqual(w.pairing.ask(code), { state: 'paired', openId: STRANGER })
})

test('the fifth wrong try voids the code: exhausted, logged; the code is then a stranger’s message like any other, refused', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  const { code } = w.pairing.issue()
  for (let n = 0; n < PAIR_TRIES; n++) {
    const tried = message(w, `om_try_${String(n)}`, null, { sender: STRANGER, text: notCode(code, n + 1) })
    assert.deepEqual(await w.via.inbound.claim(tried), { outcome: 'refused' })
  }
  assert.deepEqual(w.pairing.ask(code), { state: 'exhausted' })
  assert.deepEqual(
    w.logs.filter((line) => line.event === 'pair.exhausted'),
    [{ level: 'warn', event: 'pair.exhausted', extra: { detail: { messageId: 'om_try_4', sender: STRANGER } } }],
  )
  const late = message(w, 'om_code', null, { sender: STRANGER, text: code })
  assert.deepEqual(await w.via.inbound.claim(late), { outcome: 'refused' })
  const mine = await w.via.inbound.claim(message(w, 'om_mine', null, { text: code }))
  assert.deepEqual(mine, { outcome: 'first', state: 'awaiting_pick' }, 'an allowlisted sender’s is a message')
  assert.deepEqual([p.writes, w.config.security.allowlist], [[], [SENDER]])
  w.clock.advance(PAIR_CODE_MS)
  assert.deepEqual(w.pairing.ask(code), { state: 'exhausted' }, 'how it ended outlasts its expiry')
})

test('a try is a message: one Feishu sends again tries the code once', async (t) => {
  const { w } = await pairWorld(t)
  const { code } = w.pairing.issue()
  const tried = message(w, 'om_try', null, { sender: STRANGER, text: notCode(code) })
  for (let n = 0; n < PAIR_TRIES; n++) assert.deepEqual(await w.via.inbound.claim(tried), { outcome: 'refused' })
  assert.deepEqual(w.pairing.ask(code), { state: 'waiting' })
  for (let n = 1; n < PAIR_TRIES; n++) {
    const more = message(w, `om_try_${String(n)}`, null, { sender: STRANGER, text: notCode(code, n + 1) })
    await w.via.inbound.claim(more)
  }
  assert.deepEqual(w.pairing.ask(code), { state: 'exhausted' })
})

test('an allowlisted sender’s six digits are no try: each registered and routed as any message', async (t) => {
  const { w } = await pairWorld(t)
  const topic = await readySession(w)
  const { code } = w.pairing.issue()
  for (let n = 0; n < PAIR_TRIES + 1; n++) {
    const sent = message(w, `om_digits_${String(n)}`, n === 0 ? topic : null, { text: notCode(code, n + 1) })
    const claimed = await w.via.inbound.claim(sent)
    assert.deepEqual(claimed, { outcome: 'first', state: n === 0 ? 'sent' : 'awaiting_pick' })
  }
  assert.deepEqual(w.pairing.ask(code), { state: 'waiting' })
  assert.equal(rows(w), PAIR_TRIES + 1)
})

test('a stranger’s five or seven digits, or six characters not all digits, are no try', async (t) => {
  const { w } = await pairWorld(t)
  const { code } = w.pairing.issue()
  const texts = [code.slice(1), `${code}0`, `0${code}`, `${code.slice(1)}a`, '１２３４５６']
  for (let round = 0; round < 2; round++) {
    for (const [n, text] of texts.entries()) {
      const sent = message(w, `om_${String(round)}_${String(n)}`, null, { sender: STRANGER, text })
      assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'refused' })
    }
  }
  assert.deepEqual(w.pairing.ask(code), { state: 'waiting' })
  const sent = message(w, 'om_code', null, { sender: STRANGER, text: code })
  assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'paired' })
})

test('a millisecond before its 10 minutes the code pairs; at 10 minutes it pairs nothing and is expired, and no try counts', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  const before = w.pairing.issue()
  w.clock.advance(PAIR_CODE_MS - 1)
  const inTime = message(w, 'om_in_time', null, { sender: STRANGER, text: before.code })
  assert.deepEqual(await w.via.inbound.claim(inTime), { outcome: 'paired' })
  w.config = { ...w.config, security: { allowlist: [SENDER], dirs: ['/'] } }
  const { code } = w.pairing.issue()
  w.clock.advance(PAIR_CODE_MS - 1)
  assert.deepEqual(w.pairing.ask(code), { state: 'waiting' })
  w.clock.advance(1)
  assert.deepEqual(w.pairing.ask(code), { state: 'expired' })
  const late = message(w, 'om_late', null, { sender: STRANGER, text: code })
  assert.deepEqual(await w.via.inbound.claim(late), { outcome: 'refused' })
  for (let n = 0; n < PAIR_TRIES; n++) {
    const tried = message(w, `om_try_${String(n)}`, null, { sender: STRANGER, text: notCode(code, n + 1) })
    await w.via.inbound.claim(tried)
  }
  assert.deepEqual(w.pairing.ask(code), { state: 'expired' }, 'no try counted, so it is not exhausted')
  const mine = await w.via.inbound.claim(message(w, 'om_mine', null, { text: code }))
  assert.deepEqual(mine, { outcome: 'first', state: 'awaiting_pick' })
  assert.equal(p.writes.length, 1, 'the first code’s alone')
})

test('offline: the code sent before the long connection was established pairs all the same, on the live path; a wrong try sent offline counts', async (t) => {
  const { w } = await pairWorld(t)
  const { code } = w.pairing.issue()
  const offline = { sender: STRANGER, createTime: CONNECTED_AT - 1000 }
  for (let n = 0; n < PAIR_TRIES - 1; n++) {
    const tried = message(w, `om_try_${String(n)}`, null, { ...offline, text: notCode(code, n + 1) })
    await w.via.inbound.claim(tried)
  }
  const sent = message(w, 'om_code', null, { ...offline, text: code })
  assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'paired' })
  assert.deepEqual([w.via.inbound.get('om_code')?.path, stateIn(w.db, 'om_code')], ['live', 'handled'])
  const next = w.pairing.issue()
  for (let n = 0; n < PAIR_TRIES; n++) {
    const tried = message(w, `om_next_${String(n)}`, null, {
      ...offline,
      sender: 'ou_other',
      text: notCode(next.code, n + 1),
    })
    await w.via.inbound.claim(tried)
  }
  assert.deepEqual(w.pairing.ask(next.code), { state: 'exhausted' }, 'five tries sent offline void it')
})

test('the store refuses to register the message that brings the code: claim throws, nothing changed, the code still in effect', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  const { code } = w.pairing.issue()
  w.db.exec(`CREATE TEMP TRIGGER refuse BEFORE INSERT ON main.inbound BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  const commits = w.commits.length
  const sent = message(w, 'om_code', null, { sender: STRANGER, text: code })
  await assert.rejects(w.via.inbound.claim(sent), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(String(error.cause), /refused/)
    return true
  })
  assert.deepEqual([rows(w), w.commits.length, p.writes, w.logs], [0, commits, [], []])
  assert.deepEqual(w.pairing.ask(code), { state: 'waiting' })
  w.db.exec('DROP TRIGGER temp.refuse')
  assert.deepEqual(await w.via.inbound.claim(sent), { outcome: 'paired' }, 'Feishu sends it again: it pairs')
})

test('a message registered before pairs nothing, even when its text is the code: seen, and the code stays in effect', async (t) => {
  const p = await pairWorld(t)
  const { w } = p
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', null)), { outcome: 'first', state: 'awaiting_pick' })
  const { code } = w.pairing.issue()
  const commits = w.commits.length
  const again = await w.via.inbound.claim(message(w, 'om_1', null, { sender: STRANGER, text: code }))
  assert.deepEqual(again, { outcome: 'seen', state: 'awaiting_pick' })
  assert.deepEqual([rows(w), w.commits.length, p.writes, w.pairing.ask(code)], [1, commits, [], { state: 'waiting' }])
  assert.equal(w.via.inbound.get('om_1')?.text, 'text of om_1')
})

test('a restart loses the code: the bridge that comes back answers that it is gone, and it pairs nothing', async (t) => {
  const { w } = await pairWorld(t)
  const { code } = w.pairing.issue()
  const after = await w.reopen()
  assert.deepEqual(after.pairing.ask(code), { state: 'gone' })
  const sent = message(after, 'om_code', null, { sender: STRANGER, text: code })
  assert.deepEqual(await after.via.inbound.claim(sent), { outcome: 'refused' })
})
