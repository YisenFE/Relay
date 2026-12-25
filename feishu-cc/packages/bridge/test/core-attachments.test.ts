// The core seam for a message's attachments (M5 ticket 20, spec §4.3 "M5 的改动", §4.2 `inbound.attachments`): the
// list `claim` is given is registered with the message, and `inbound.get` gives it back as it came, in its order; a
// message of a picture alone, its text empty, is registered and routed as any other; "重新发送" sends it again with
// its attachments; a form's message that `claimSpawn` registers has none, and a session selector's message a form takes
// keeps its own; a column changed behind the core's back is refused when the row is read, naming the column. Each call
// goes through the kernel tokens, as the fake adapter plugin makes it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BadColumn } from '../src/core/columns.ts'
import type { Attachment, Inbound, SpawnForm } from '../src/host/contract.ts'
import { AGENT, coreWorld, message, readySession, thrownCause, type World } from './core-world.ts'

const PICTURE: Attachment = { kind: 'image', key: 'img_v3_picture', name: null }
const REPORT: Attachment = { kind: 'file', key: 'file_v3_report', name: 'report.pdf' }

/** The `attachments` column of `key`'s row, as the store holds it. */
function stored(w: World, key: string): unknown {
  return w.db.prepare('SELECT attachments FROM inbound WHERE key = ?').get(key)?.['attachments']
}

test('a message with a picture and a named file is registered with both: inbound.get gives them as they came, in order; one with none, an empty list', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const claimed = await w.via.inbound.claim(message(w, 'om_1', topic, { attachments: [PICTURE, REPORT] }))
  assert.deepEqual(claimed, { outcome: 'first', state: 'sent' })
  await w.via.inbound.claim(message(w, 'om_2', topic))
  assert.deepEqual(w.via.inbound.get('om_1')?.attachments, [PICTURE, REPORT])
  assert.deepEqual(w.via.inbound.get('om_2')?.attachments, [])
  assert.deepEqual(
    w.via.inbound.list('s1', 'sent').map((row) => [row.key, row.attachments]),
    [
      ['om_1', [PICTURE, REPORT]],
      ['om_2', []],
    ],
  )
  assert.equal(stored(w, 'om_1'), JSON.stringify([PICTURE, REPORT]), 'in the attachments column')
  assert.equal(stored(w, 'om_2'), '[]')
})

test('a message of a picture alone, its text empty, is registered and routed as any other: sent in a taken-over topic, waiting for a pick in the main chat', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const alone = { text: '', attachments: [PICTURE] }
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic, alone)), { outcome: 'first', state: 'sent' })
  const row = w.via.inbound.get('om_1')
  assert.deepEqual([row?.kind, row?.text, row?.attachments], ['prompt', '', [PICTURE]])
  assert.deepEqual(w.via.delivery.listable('s1'), [{ id: 'om_1~1', key: 'om_1', attempt: 1, kind: 'prompt', text: '' }])
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_2', null, alone)), {
    outcome: 'first',
    state: 'awaiting_pick',
  })
  assert.deepEqual(w.via.inbound.get('om_2')?.attachments, [PICTURE])
})

test('a message with attachments that failed, sent again by 重新发送: the new attempt carries the same attachments', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic, { attachments: [PICTURE, REPORT] }))
  assert.deepEqual(w.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
  w.via.delivery.report('om_1~1', { outcome: 'unsupported', reason: 'this mod cannot run it' })
  assert.equal(w.via.inbound.get('om_1')?.state, 'failed')
  assert.deepEqual(await w.via.delivery.resend('om_1', 1), { outcome: 'done', state: 'sent' })
  const row = w.via.inbound.get('om_1')
  assert.deepEqual([row?.attempt, row?.attachments], [2, [PICTURE, REPORT]])
  assert.equal(stored(w, 'om_1'), JSON.stringify([PICTURE, REPORT]))
})

test('a form’s message that claimSpawn registers has no attachments; a selector’s message a form takes keeps those it came with', async (t) => {
  const w = await coreWorld(t)
  const form: SpawnForm = { cardId: 'om_form', messageId: null, path: 'new', agent: AGENT, cwd: '/w', text: 'hello' }
  assert.deepEqual(await w.via.inbound.claimSpawn(form), { outcome: 'started', state: 'queued' })
  assert.deepEqual(w.via.inbound.get('spawn:om_form')?.attachments, [])
  assert.equal(stored(w, 'spawn:om_form'), '[]')
  const picture = message(w, 'om_hi', null, { attachments: [PICTURE] })
  assert.deepEqual(await w.via.inbound.claim(picture), { outcome: 'first', state: 'awaiting_pick' })
  const fromSelector = { ...form, cardId: 'om_form_2', messageId: 'om_hi', text: 'look at this' }
  assert.deepEqual(await w.via.inbound.claimSpawn(fromSelector), { outcome: 'started', state: 'queued' })
  const row = w.via.inbound.get('om_hi')
  assert.deepEqual([row?.path, row?.text, row?.attachments], ['new', 'look at this', [PICTURE]])
})

test('an attachments column changed behind the core’s back to anything but a list of attachments: reading the row throws, naming inbound.attachments', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  const readWith = (attachments: string): (() => Inbound | undefined) => {
    w.db.prepare('UPDATE inbound SET attachments = ? WHERE key = ?').run(attachments, 'om_1')
    return () => w.via.inbound.get('om_1')
  }
  const each: Attachment[] = [
    { kind: 'video', key: 'file_v3_clip', name: 'clip.mp4' },
    { kind: 'audio', key: 'file_v3_voice', name: null },
    PICTURE,
    REPORT,
  ]
  assert.deepEqual(readWith(JSON.stringify(each))()?.attachments, each, 'every kind, a name or none')
  assert.deepEqual(readWith('[]')()?.attachments, [])
  /** What reading the row with `bad` in the column threw, through the kernel: a BadColumn naming the column. */
  const refusal = (bad: string): string => {
    const cause = thrownCause(readWith(bad))
    assert.ok(cause instanceof BadColumn, `${bad}: ${String(cause)}`)
    return cause.message
  }
  assert.ok(refusal('not json').startsWith('inbound.attachments holds not json, not JSON it reads ('))
  /** A list of PICTURE with `item`'s fields over its own. */
  const one = (item: Record<string, unknown>): string => JSON.stringify([{ ...PICTURE, ...item }])
  const refused: [string, string][] = [
    ['null', 'not a list'],
    ['{}', 'not a list'],
    ['"image"', 'not a list'],
    ['[1]', 'not an object'],
    ['[null]', 'not an object'],
    [JSON.stringify([PICTURE, 5]), 'not an object'],
    [one({ kind: 'sticker' }), 'not an attachment'],
    [JSON.stringify([{ key: 'img_v3_picture', name: null }]), 'not an attachment'],
    [one({ key: 5 }), 'not an attachment'],
    [JSON.stringify([{ kind: 'image', name: null }]), 'not an attachment'],
    [one({ name: 7 }), 'not an attachment'],
    [JSON.stringify([{ kind: 'image', key: 'img_v3_picture' }]), 'not an attachment'],
  ]
  for (const [bad, why] of refused)
    assert.equal(refusal(bad), `inbound.attachments holds ${bad}, not JSON it reads (${why})`)
})
