import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Answers, answersOf, type Batch, type Item, NO_ANSWERS, problemsOf, report } from '../src/batch.ts'

const item = (n: number, more: Partial<Item> = {}): Item => ({
  n,
  said: `第 ${n} 条原话`,
  now: '改好了',
  before: { code: 'old', pictures: [`${n}-before.png`] },
  after: { code: 'new', pictures: [`${n}-after.png`] },
  ...more,
})
const batch = (items: readonly Item[], asked = items.map(({ n }) => n)): Batch => ({
  title: '一批', asked, delivered: { repo: '/r', commit: 'new', paths: ['src'] }, how: '拍的', items,
})
const problems = (own: Batch, lost: readonly string[] = []): string[] =>
  problemsOf(own, picture => !lost.includes(picture), commit => commit === 'new')

test('a batch with every item, its pictures and the delivered code may be shown', () => {
  assert.deepEqual(problems(batch([item(1), item(2)])), [])
})

test('an item the user wrote and nobody answers for is said, as is one they never wrote and one given twice', () => {
  assert.deepEqual(problems(batch([item(1), item(3), item(3)], [1, 2])), [
    '第 2 条没有结果，做没做都要写上',
    '第 3 条不在用户写的里面',
    '第 3 条不在用户写的里面',
    '第 3 条出现了两次',
  ])
})

test('evidence of other code than the user gets, or that is not there, keeps the page closed', () => {
  assert.deepEqual(problems(batch([item(1, { after: { code: 'older', pictures: ['a.png'] } })])), ['第 1 条拍的是 older，不是交付的那份代码'])
  assert.deepEqual(problems(batch([item(1)]), ['1-after.png']), ['第 1 条缺图 1-after.png'])
})

test('an item without a picture is let through only when it says what was not tried', () => {
  const { before: _, after: __, ...bare } = item(1)
  assert.deepEqual(problems(batch([bare])), ['第 1 条没有改之后的样子，也没写没试过什么'])
  assert.deepEqual(problems(batch([{ ...bare, untried: '要两台手机，没试' }])), [])
  assert.deepEqual(problems(batch([{ ...bare, after: { code: 'new', terminal: '● 好了' } }])), ['第 1 条没有改之前的样子，也没写为什么'])
})

test('more than three versions to pick from are too many', () => {
  const choices = ['甲', '乙', '丙', '丁'].map(name => ({ name, picture: `${name}.png` }))
  assert.deepEqual(problems(batch([item(1, { choices })])), ['第 1 条给了 4 个选项，最多 3 个'])
})

test('what comes from the page is kept only as far as it fits the batch', () => {
  const own = batch([item(1), item(2, { choices: [{ name: '甲', picture: 'a.png' }] }), item(3, { needs: '新邮箱' })])
  const sent = { returned: { 1: ' 还是不对 ', 2: '  ', 9: 'x', constructor: 'x' }, picked: { 1: 0, 2: 7 }, given: { 1: 'x', 3: 'a@b.c' }, lookedMs: 1200.4 }
  assert.deepEqual(answersOf(own, sent), { returned: { 1: '还是不对' }, picked: {}, given: { 3: 'a@b.c' }, lookedMs: 1200 })
  for (const nonsense of [null, 'x', [], { returned: 4, lookedMs: -1 }]) assert.deepEqual(answersOf(own, nonsense), NO_ANSWERS)
})

test('the session reads what was taken, the words of what was not, and what is still open', () => {
  const own = batch([item(10), item(11), item(12, { choices: [{ name: '原来的', picture: 'a.png' }, { name: '加高的', picture: 'b.png' }] }), item(13, { needs: '新邮箱' })])
  const answers: Answers = { returned: { 11: '手机上还是重叠' }, picked: { 12: 1 }, given: {}, lookedMs: 150_000 }
  assert.equal(
    report(own, answers),
    ['用户看完了「一批」。', '收下 3 条：10、12、13', '退回 1 条，用户的原话：', '  第 11 条「手机上还是重叠」', '第 12 条挑了「加高的」', '第 13 条还缺：新邮箱', '页面在眼前的时间：3 分钟'].join('\n'),
  )
})
