// The core seam for what `inbound.click` hands back of a `card.action` handler's answer, a `CardAnswer` (ticket 19; spec
// §5.4 `card.action`, §4.3 "M5 的改动"): a toast and a card come back handled, as the very object the handler returned,
// unchanged; `{}`, handled with that `{}`; undefined, and null, which the kernel's first hook takes as no answer too,
// unhandled, as a click no handler taps. A handler that throws is test/core-wiring.test.ts's ("inbound.click past the
// entry"). What tsc refuses as an answer is pinned at the end of this file.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type CardAction, type CardAnswer, host } from '../src/host/contract.ts'
import { coreWorld, SENDER } from './core-world.ts'

/** What the action `full` answers: a toast and a card. */
const FULL: CardAnswer = {
  toast: { kind: 'success', text: 'taken over' },
  card: { schema: '2.0', body: { elements: [{ tag: 'markdown', content: 'taken over' }] } },
}

/** What the action `empty` answers: handled, with nothing to show. */
const EMPTY: CardAnswer = {}

/** Taps `card.action`: `full` answers FULL, `empty` answers EMPTY, `nothing` returns undefined and `none` null. */
const answering = host.plugin({
  name: 'answering',
  version: '1.0.0',
  'card.action': {
    full: () => FULL,
    empty: () => EMPTY,
    nothing: () => undefined,
    none: () => null,
  },
})

/** A click on the button of `action`, its value written as every button's is (spec §8.7 "按钮的动作名"). */
function click(action: string): CardAction {
  return { operator: SENDER, cardId: 'om_card', action, value: { action } }
}

test('a card.action handler that answers a toast and a card: inbound.click gives back handled, with the very object it returned, unchanged', async (t) => {
  const w = await coreWorld(t, { plugins: [answering] })
  const clicked = await w.via.inbound.click(click('full'))
  assert.ok(clicked.outcome === 'handled', JSON.stringify(clicked))
  assert.equal(clicked.result, FULL)
  assert.deepEqual(clicked.result, {
    toast: { kind: 'success', text: 'taken over' },
    card: { schema: '2.0', body: { elements: [{ tag: 'markdown', content: 'taken over' }] } },
  })
})

test('a card.action handler with nothing to show answers {}: handled, with that {}', async (t) => {
  const w = await coreWorld(t, { plugins: [answering] })
  const clicked = await w.via.inbound.click(click('empty'))
  assert.ok(clicked.outcome === 'handled', JSON.stringify(clicked))
  assert.equal(clicked.result, EMPTY)
  assert.deepEqual(clicked.result, {})
})

test('a card.action handler that returns undefined has not handled the click: unhandled, as a click no handler taps; null alike', async (t) => {
  const w = await coreWorld(t, { plugins: [answering] })
  assert.deepEqual(await w.via.inbound.click(click('nothing')), { outcome: 'unhandled' })
  assert.deepEqual(await w.via.inbound.click(click('none')), { outcome: 'unhandled' })
  assert.deepEqual(await w.via.inbound.click(click('nobody')), { outcome: 'unhandled' })
  assert.deepEqual(w.logs, [], 'no failure: nothing logged')
})

// What a `card.action` handler may answer, and what tsc refuses (ticket 19): the typecheck step of the gate fails once a
// marked line is no longer a type error, since tsc reports an @ts-expect-error with nothing to expect. Never installed:
// host.plugin only types the plugin.
host.plugin({
  name: 'shapes',
  version: '1.0.0',
  'card.action': {
    toast: () => ({ toast: { kind: 'error', text: 'refused' } }),
    card: () => ({ card: { schema: '2.0' } }),
    later: () => Promise.resolve(FULL),
    // @ts-expect-error a string is no CardAnswer
    text: () => 'clicked',
    // @ts-expect-error a toast has its text
    untold: () => ({ toast: { kind: 'success' } }),
    // @ts-expect-error a toast is of the kind info, success, warning or error
    alarm: () => ({ toast: { kind: 'alarm', text: 'look' } }),
    // @ts-expect-error a card is the object itself, not its JSON text
    json: () => ({ card: '{"schema":"2.0"}' }),
  },
})
