// The `settings` plugin (spec §15.2) as the person in the one-to-one chat sees it, on the real core and config.yaml, and
// the fake Feishu (test/chat-world.ts).

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CLICK_REPEAT_MS } from '../src/core/inbound.ts'
import { chatWorld, USER } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'

const beside = [fileURLToPath(new URL('../src/plugins/settings', import.meta.url))]

test('/settings shows what each setting is; a choice pressed is written to config.yaml, shown at once, and in effect after the reload', async (t) => {
  const w = await chatWorld(t, { beside })
  await w.says('/settings', null)
  const card = await w.posted(1)
  const { title, text } = w.shows(card)
  assert.equal(title, '设置')
  assert.match(text, /\*\*显示多少\*\*：显示过程/)
  assert.match(text, /\*\*出错时提醒\*\*：开/)
  assert.match(text, /\*\*离开电脑多久后叫我\*\*：15 分钟/)
  assert.match(text, /\*\*新会话自动接管\*\*：关/)
  assert.match((await w.turns(card, '只看回答')).text, /\*\*显示多少\*\*：只看回答/)
  assert.match(readFileSync(w.configFile, 'utf8'), /display:\n {2}granularity: text_only/)
  assert.match((await w.turns(card, '不响')).text, /\*\*离开电脑多久后叫我\*\*：不响/)
  assert.match(readFileSync(w.configFile, 'utf8'), /reminder:\n {2}away_after: off/)
  await w.walk(CLICK_REPEAT_MS)
  await w.says('/settings', null)
  assert.match(w.shows(await w.posted(2)).text, /\*\*显示多少\*\*：只看回答/)
})

test('a choice the file cannot take, or a button of an older card, changes nothing and says so', async (t) => {
  const w = await chatWorld(t, { beside })
  await w.says('/settings', null)
  const card = await w.posted(1)
  writeFileSync(w.configFile, 'takeover: [')
  const { toast, card: none } = await w.presses(card, '只看回答')
  assert.match(toast ?? '', /没有改成。配置文件当前有错/)
  assert.equal(none, undefined)
  const value = { action: 'settings.set', key: 'display.gone', value: true }
  const answer = await fakeService.click({ operator: USER, messageId: card, value })
  assert.equal(answer?.toast?.content, '这个按钮已失效')
})

test('the bot’s menu shows the same card', async (t) => {
  const w = await chatWorld(t, { beside })
  await fakeService.menu(USER, 'settings')
  assert.equal(w.shows(await w.posted(1)).title, '设置')
})
