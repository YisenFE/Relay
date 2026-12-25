// The pieces of a card (src/ui/card.ts): what Feishu gets for each.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { brief, button, card, cardContent, divider, exact, folded, markdown, note, plain, row } from '../src/ui/card.ts'

test("a button's click carries its action's name beside its arguments", () => {
  assert.deepEqual(button('中断', 'render.cancel', { promptId: 'p' }, 'danger')['behaviors'], [
    { type: 'callback', value: { action: 'render.cancel', promptId: 'p' } },
  ])
})

test('a card holds its elements, with a header only when it has a title and a summary only when given', () => {
  assert.deepEqual(card([markdown('hi')]), {
    schema: '2.0',
    config: { update_multi: true },
    body: { elements: [{ tag: 'markdown', content: 'hi' }] },
  })
  const made = card([divider(), row(button('a', 'x')), folded('工具', [note('n')])], { title: 't', summary: 's' })
  assert.deepEqual(made['header'], { title: { tag: 'plain_text', content: 't' }, template: 'blue' })
  assert.deepEqual(made['config'], { update_multi: true, summary: { content: 's' } })
  assert.deepEqual(cardContent(made), { card: made })
  assert.deepEqual(markdown('hi', 't0'), { tag: 'markdown', content: 'hi', element_id: 't0' }, 'named, for a stream')
})

test('plain text loses its Markdown and tags; brief text is one line, cut with an ellipsis', () => {
  assert.equal(plain('a*b <at id=all>'), 'a&#42;b &#60;at id=all&#62;')
  assert.equal(brief('一\n二  三', 5), '一 二 三')
  assert.equal(brief('一二三四五六', 4), '一二三…')
})

test('exact text goes as plain text, its marks and line breaks as they are', () => {
  assert.deepEqual(exact('**a**\nb'), { tag: 'div', text: { tag: 'plain_text', content: '**a**\nb' } })
})
