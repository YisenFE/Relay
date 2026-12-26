import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { type Answers, type Batch, NO_ANSWERS } from '../src/batch.ts'
import { show, type Shown } from '../src/serve.ts'

const batch: Batch = {
  title: '一批 <b>', asked: [1], delivered: { repo: '/r', commit: 'new', paths: [] }, how: '拍的',
  items: [{ n: 1, said: '</script><script>alert(1)</script>', now: '好了', after: { code: 'new', pictures: ['secret-name.png'] } }],
}

async function open(t: TestContext, saved: Answers[] = [], answers = NO_ANSWERS): Promise<Shown> {
  const dir = mkdtempSync(join(tmpdir(), 'receiving-'))
  writeFileSync(join(dir, 'secret-name.png'), 'PICTURE')
  const shown = await show({ batch, dir, answers, save: value => saved.push(value) })
  t.after(() => shown.close())
  return shown
}

const post = (shown: Shown, way: string, body: unknown, origin = new URL(shown.url).origin): Promise<Response> =>
  fetch(shown.url + way, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('the page has the words as text and its pictures under names that say nothing of this machine', async t => {
  const shown = await open(t)
  const page = await (await fetch(shown.url)).text()
  assert.ok(!page.includes('<script>alert') && !page.includes('一批 <b>') && !page.includes('secret-name'))
  assert.equal(await (await fetch(`${shown.url}picture/0`)).text(), 'PICTURE')
  assert.equal((await fetch(`${shown.url}picture/1`)).status, 404)
  assert.equal((await fetch(`${shown.url}../../etc/passwd`)).status, 404)
})

test('taking the batch settles with the answers, every press before it was saved', async t => {
  const saved: Answers[] = []
  const shown = await open(t, saved)
  assert.equal((await post(shown, 'save', { returned: { 1: '不对' } })).status, 204)
  assert.equal((await post(shown, 'take', { returned: { 1: '还是不对' } })).status, 204)
  assert.deepEqual((await shown.taken).returned, { 1: '还是不对' })
  assert.deepEqual(saved.map(({ returned }) => returned[1]), ['不对', '还是不对'])
})

test('a page shown again has what was written before', async t => {
  const shown = await open(t, [], { ...NO_ANSWERS, returned: { 1: '上次写的' } })
  assert.match(await (await fetch(shown.url)).text(), /上次写的/)
})

test('another page in the browser gets nothing and can press nothing', async t => {
  const saved: Answers[] = []
  const shown = await open(t, saved)
  const { origin, port, pathname } = new URL(shown.url)
  assert.equal((await fetch(`${origin}/`)).status, 404)
  assert.equal((await post(shown, 'take', {}, 'https://example.com')).status, 403)
  const status = await new Promise(resolve => request({ host: '127.0.0.1', port, path: pathname, headers: { host: `evil.example:${port}` } }, reply => resolve(reply.statusCode)).end())
  assert.equal(status, 404, 'a name that was made to point here')
  assert.equal((await post(shown, 'save', 'x'.repeat(300_000))).status, 400)
  assert.deepEqual(saved, [])
})
