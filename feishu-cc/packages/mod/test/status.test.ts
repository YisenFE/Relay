// The status line's words for what stands in the way, and what /feishu prints when the bridge did not answer it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { failureText, markedLine, nextTrouble, STATUS, StatusLine, statusLine } from '../src/status.ts'

test('a process the bridge cannot read, and a newest load shut out, each say so at once, over the takeover', () => {
  assert.equal(statusLine(nextTrouble(undefined, 'unverified'), true), STATUS.unverified)
  assert.equal(statusLine(nextTrouble(undefined, 'replaced'), true), STATUS.replaced)
  assert.equal(statusLine(nextTrouble({ kind: 'unverified' }, 'registered'), false), STATUS.notTakenOver)
})

test("the mark stands on a row of its own above the person's line, at its head where there is no row left, and alone without one", () => {
  const on = '\u001B[22;32m● 飞书已接管\u001B[39;2m'
  assert.equal(markedLine({ text: '飞书已接管', takenOver: true }, '74k | main', 5), `${on}\n74k | main`)
  assert.equal(markedLine({ text: '飞书已接管', takenOver: true }, '74k | main', 1), `${on} │ 74k | main`)
  assert.equal(markedLine({ text: '飞书未接管', takenOver: false }, 'a\nb', 3), '○ 飞书未接管\na\nb')
  assert.equal(markedLine({ text: '飞书未接管', takenOver: false }, null, 5), '○ 飞书未接管')
})

test('/feishu answered by none of the bridge says what stood in the way', () => {
  assert.equal(failureText('unverified', 'x'), STATUS.unverified)
  assert.equal(failureText('unreachable', 'x'), STATUS.bridgeDown)
  assert.equal(failureText('refused', 'it broke'), `${STATUS.bridgeFaulty}：it broke`)
  assert.equal(failureText('incompatible', 'x'), STATUS.reinstall)
})

test('taken over, the mark opens the topic in Feishu and says so; an address that is not of the web is left out', () => {
  const url = 'https://applink.feishu.cn/client/thread/open?open_chat_id=oc_1&open_thread_id=omt_1'
  const drawn = markedLine({ text: '飞书已接管', takenOver: true, topicUrl: url }, null, 5)
  assert.ok(drawn.includes(`\u001B]8;;${url}\u001B\\飞书已接管 · 打开话题 ↗\u001B]8;;\u001B\\`), JSON.stringify(drawn))
  for (const bad of ['javascript:alert(1)', 'https://a\u001B\\b', 'https://a b'])
    assert.ok(!markedLine({ text: '飞书已接管', takenOver: true, topicUrl: bad }, null, 5).includes('\u001B]8'), bad)
  assert.equal(markedLine({ text: '飞书未接管', takenOver: false, topicUrl: url }, null, 5), '○ 飞书未接管')
})

test('the status line is drawn again when only the link of the topic changed; trouble shows without it', () => {
  const drawn: unknown[] = []
  const line = new StatusLine((...all) => drawn.push(all))
  line.takeover(true)
  line.takeover(true, 'https://a/1')
  line.takeover(true, 'https://a/1')
  line.takeover(false, 'https://a/1')
  assert.deepEqual(drawn, [
    [STATUS.takenOver, true, undefined],
    [STATUS.takenOver, true, 'https://a/1'],
    [STATUS.notTakenOver, false, undefined],
  ])
})
