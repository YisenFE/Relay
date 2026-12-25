// The `claude-code` adapter's classification of a slash command from Feishu (M6 ticket 29; spec §7.5 "谁认这些命令",
// "大小写不对的命令名一律拒绝", "会在终端弹出选择框的斜杠命令" the first line; protocol rule 9): the pure function case by
// case, its refusals in the words of spec §7.5, and the op through the real core's routing and the real
// `agent.adapter`.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DIALOG_WITHOUT_ARGUMENTS, RESUME_ALIASES, SESSION_MOVING } from '@feishu-cc/mod/protocol'
import {
  caseRefusal,
  classified,
  DIALOG_REFUSAL,
  RESUME_REFUSAL,
  slashCommand,
} from '../src/plugins/claude-code/classify.ts'
import { registrationOf, type World, world } from './claude-code-world.ts'

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

test("the refusals are spec §7.5's words: /resume's, the dialog's, and the case's naming the command as Claude Code knows it", () => {
  assert.equal(
    RESUME_REFUSAL,
    '/resume 会让终端换到另一个会话，飞书里不支持。要继续那个会话，请到它的话题里发消息；要让这个终端切过去，请在电脑上操作',
  )
  assert.equal(DIALOG_REFUSAL, '还不知道这个会话能选哪些，请把要换成的一起发，比如 /model sonnet')
  assert.equal(caseRefusal('clear'), 'Claude Code 的命令区分大小写，请发 /clear')
})

test('a slash command is its name up to the first space and its arguments after, the spaces around each and one leading / dropped', () => {
  assert.deepEqual(slashCommand('/model sonnet'), { name: 'model', args: 'sonnet' })
  assert.deepEqual(slashCommand('  /compact  keep the plan  '), { name: 'compact', args: 'keep the plan' })
  assert.deepEqual(slashCommand('/clear'), { name: 'clear', args: '' })
  assert.deepEqual(slashCommand('/review\nthe diff'), { name: 'review', args: 'the diff' })
  assert.deepEqual(slashCommand('/'), { name: '', args: '' })
  assert.deepEqual(slashCommand('//etc/hosts'), { name: '/etc/hosts', args: '' }, 'one / only')
  assert.deepEqual(slashCommand('compact now'), { name: 'compact', args: 'now' }, 'rewritten without its /')
})

test('/resume is refused from Feishu with or without arguments, and /continue, its alias, too, in the words of spec §7.5', () => {
  for (const text of ['/resume', '/resume s-2', '/continue', '/continue s-2']) {
    assert.deepEqual(classified(text), { refuse: RESUME_REFUSAL }, text)
  }
  assert.deepEqual(RESUME_ALIASES, ['continue'], 'the aliases this test covers')
})

test('/model or /effort without arguments is refused, as it would open a dialog in the terminal; with arguments it goes, moving nothing', () => {
  assert.deepEqual(classified('/model'), { refuse: DIALOG_REFUSAL })
  assert.deepEqual(classified('/model   '), { refuse: DIALOG_REFUSAL })
  assert.deepEqual(classified('/model sonnet'), { movesSession: false })
  assert.deepEqual(classified('/effort'), { refuse: DIALOG_REFUSAL })
  assert.deepEqual(classified('/effort high'), { movesSession: false })
  assert.deepEqual(DIALOG_WITHOUT_ARGUMENTS, ['model', 'effort'], 'the list this test covers')
})

test('/clear, its aliases /reset and /new, and /branch move the session, with arguments or without', () => {
  for (const name of ['clear', 'reset', 'new', 'branch']) {
    assert.deepEqual(classified(`/${name}`), { movesSession: true }, name)
    assert.deepEqual(classified(`/${name} again`), { movesSession: true }, name)
  }
  assert.deepEqual(SESSION_MOVING, ['clear', 'reset', 'new', 'branch'], 'the list this test covers')
})

test('/fork and /compact go and move nothing; nor does a command of its own with capitals, which is on no list', () => {
  assert.deepEqual(classified('/fork'), { movesSession: false })
  assert.deepEqual(classified('/compact'), { movesSession: false })
  assert.deepEqual(classified('/compact keep the plan'), { movesSession: false })
  assert.deepEqual(classified('/MyReview'), { movesSession: false })
  assert.deepEqual(classified('/deploy:Prod now'), { movesSession: false })
})

test('a name in the wrong case that the lists know, and that would go in lower case, is refused naming it as Claude Code knows it', () => {
  assert.deepEqual(classified('/Clear'), { refuse: caseRefusal('clear') })
  assert.deepEqual(classified('/BRANCH'), { refuse: caseRefusal('branch') })
  assert.deepEqual(classified('/Model sonnet'), { refuse: caseRefusal('model') })
})

test('a name in the wrong case whose lower case is refused too is refused for that, in its own words, so the person learns the reason at once', () => {
  assert.deepEqual(classified('/RESUME'), { refuse: RESUME_REFUSAL })
  assert.deepEqual(classified('/Continue s-2'), { refuse: RESUME_REFUSAL })
  assert.deepEqual(classified('/Model'), { refuse: DIALOG_REFUSAL })
})

test('spaces around the command change nothing: refused, moving or going as without them', () => {
  assert.deepEqual(classified('  /clear  '), { movesSession: true })
  assert.deepEqual(classified(' /resume '), { refuse: RESUME_REFUSAL })
  assert.deepEqual(classified(' /model  '), { refuse: DIALOG_REFUSAL })
  assert.deepEqual(classified(' /Clear '), { refuse: caseRefusal('clear') })
  assert.deepEqual(classified(' /fork '), { movesSession: false })
})

/** Registers `s-1` from a running process, takes it over and binds its topic; returns the topic. */
async function ready(w: World): Promise<string> {
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  w.via().takeover.set('s-1', true, 'test')
  return w.bind('s-1')
}

test("through the real core and the real agent.adapter: /resume is rejected with the adapter's words (agent-refused), /clear is sent marked as moving the session", async (t) => {
  const w = world(t)
  const topic = await ready(w)
  const resume = await w.via().inbound.claim({ ...w.message('om_resume', topic), text: '/resume' })
  assert.deepEqual(resume, { outcome: 'first', state: 'rejected' })
  assert.deepEqual(w.via().inbound.get('om_resume')?.reason, { code: 'agent-refused', text: RESUME_REFUSAL })
  const clear = await w.via().inbound.claim({ ...w.message('om_clear', topic), text: '/clear' })
  assert.deepEqual(clear, { outcome: 'first', state: 'sent' })
  assert.equal(w.moveOf('om_clear'), 'pending')
  const fork = await w.via().inbound.claim({ ...w.message('om_fork', topic), text: '/fork' })
  assert.deepEqual(fork.outcome, 'first')
  assert.equal(w.moveOf('om_fork'), null)
})
