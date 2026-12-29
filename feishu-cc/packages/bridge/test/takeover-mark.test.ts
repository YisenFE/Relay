// `/feishu mark` and `/feishu unmark` (spec §9.8): what they answer in the terminal, on the real core; and what they run, by a real shell on a `lark-cli` that answers as Feishu was measured to.

import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runClaude } from '../src/plugins/claude-code/claude-run.ts'
import { RUN_LIMIT_MS } from '../src/plugins/claude-code/launch.ts'
import { STILL_WORKING_MS } from '../src/plugins/claude-code/terminal.ts'
import { ANSWER_MS, larkMarker } from '../src/plugins/takeover/mark.ts'
import { chatWorld, registration } from './chat-world.ts'
import { marks } from './fixtures/marks.ts'
import { scratch } from './helpers.ts'

const TAKEOVER = fileURLToPath(new URL('fixtures/takeover-plugins/takeover', import.meta.url))

test('/feishu mark and unmark: the first message of the session’s topic is handed on; without a topic, or when it fails, a line says so', async (t) => {
  marks.asked = []
  Object.assign(marks, { trouble: undefined, under: undefined })
  const w = await chatWorld(t, { takeover: TAKEOVER })
  const typed = async (args: string): Promise<unknown> => {
    const outcome = await w.via().inbound.terminalCommand({ sessionId: 's9', args })
    return outcome.outcome === 'handled' ? outcome.result : outcome
  }
  w.via().sessions.upsert(registration('s9', '改登录'))
  assert.match(String(await typed('mark')), /还没有话题，先用 \/feishu on/)
  assert.deepEqual(marks.asked, [])
  await typed('on')
  const root = w.via().bindings.get('s9')?.rootMessageId
  assert.match(String(await typed('mark')), /^飞书：已标记/)
  assert.match(String(await typed('unmark')), /^飞书：已取消标记$/)
  assert.deepEqual(marks.asked, [
    [root, true],
    [root, false],
  ])
  marks.trouble = new Error('not logged in')
  assert.match(String(await typed('mark')), /没有成功.*lark-cli/)
  assert.equal(ANSWER_MS, STILL_WORKING_MS - 2000, 'ahead of the line that would send the person to Feishu')
  marks.trouble = undefined
  let done = (): void => undefined
  marks.under = new Promise((resolve) => {
    done = resolve
  })
  const slow = typed('mark')
  await w.walk(ANSWER_MS)
  assert.match(String(await slow), /还在做/)
  done()
})

/** A home whose shell finds a `lark-cli` that writes down its arguments, then does as `answers` (a shell `case`) says. */
function larkAt(t: TestContext, answers: string) {
  const home = scratch(t, '')
  const script = (name: string, body: string): string => {
    const path = join(home, name)
    writeFileSync(path, `#!/bin/sh\n${body}\n`)
    chmodSync(path, 0o755)
    return path
  }
  const calls = join(home, 'calls')
  script('lark-cli', `echo "$*" >> '${calls}'\ncase "$*" in\n${answers}\nesac`)
  // As the login shell is started, `-i -l -c <script> <name> <arguments>`, but reading nobody's startup files.
  const shell = script('shell', `shift 2\nPATH='${home}':$PATH exec /bin/sh "$@"`)
  return {
    mark: larkMarker(runClaude, { shell, home }),
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []),
  }
}

const CREATE = 'im +flag-create --as user --message-id om_1'
const CANCEL = 'im +flag-cancel --as user --message-id om_1'
const TOPIC = '--flag-type feed --item-type msg_thread'
const OTHER = '--flag-type feed --item-type thread'
const MESSAGE = '--flag-type message'
const REFUSED = `echo '"feed flag user no permission"'; exit 1`

test('a topic the person wrote in is marked as a whole, and both ways are unmarked', async (t) => {
  const { mark, calls } = larkAt(t, '*) ;;')
  await mark('om_1', true)
  await mark('om_1', false)
  assert.deepEqual(calls(), [`${CREATE} ${TOPIC}`, `${CANCEL} ${MESSAGE}`, `${CANCEL} ${TOPIC}`])
})

test('a topic the person has not written in: its first message is marked, and that alone is unmarked', async (t) => {
  const { mark, calls } = larkAt(t, `*feed*) ${REFUSED} ;;`)
  await mark('om_1', true)
  await mark('om_1', false)
  assert.deepEqual(calls(), [
    `${CREATE} ${TOPIC}`,
    `${CREATE} ${OTHER}`,
    `${CREATE} ${MESSAGE}`,
    `${CANCEL} ${MESSAGE}`,
    `${CANCEL} ${TOPIC}`,
    `${CANCEL} ${OTHER}`,
  ])
})

test('a topic of the other type is marked, and unmarked, as that', async (t) => {
  const { mark, calls } = larkAt(t, `*msg_thread*) echo 'feed flag item id is not match type'; exit 1 ;;`)
  await mark('om_1', true)
  await mark('om_1', false)
  assert.deepEqual(calls(), [
    `${CREATE} ${TOPIC}`,
    `${CREATE} ${OTHER}`,
    `${CANCEL} ${MESSAGE}`,
    `${CANCEL} ${TOPIC}`,
    `${CANCEL} ${OTHER}`,
  ])
})

test('its first message staying marked is no success, whether the topic was unmarked or cannot be marked', async (t) => {
  const busy = `*'--flag-type message') echo 'too many requests'; exit 1 ;;`
  await assert.rejects(larkAt(t, busy).mark('om_1', false), /too many requests/)
  await assert.rejects(larkAt(t, `${busy}\n*feed*) ${REFUSED} ;;`).mark('om_1', false), /too many requests/)
})

test('one asked for while another is under way waits for it, however that ends', async (t) => {
  const { mark, calls } = larkAt(t, `*create*) sleep 0.3; echo 'no network'; exit 1 ;;`)
  const marked = assert.rejects(mark('om_1', true), /no network/)
  await mark('om_1', false)
  await marked
  assert.deepEqual(calls().slice(2), [`${CREATE} ${MESSAGE}`, `${CANCEL} ${MESSAGE}`, `${CANCEL} ${TOPIC}`])
})

test('lark-cli failing otherwise, on either way or by taking too long, rejects', async (t) => {
  const none = larkAt(t, `*) echo 'not logged in' >&2; exit 3 ;;`)
  await assert.rejects(none.mark('om_1', true), /exited with 3: not logged in/)
  await assert.rejects(none.mark('om_1', false), /exited with 3: not logged in/)
  const topicOnly = larkAt(t, `*feed*) echo 'no network' >&2; exit 1 ;;`)
  await assert.rejects(topicOnly.mark('om_1', false), /no network/)
  const slow = larkMarker(
    ({ timeoutMs }) => {
      assert.equal(timeoutMs, RUN_LIMIT_MS)
      return Promise.resolve({ outcome: 'timedOut', stdout: '', stderr: '' })
    },
    { shell: '/bin/fake', home: '/home/u' },
  )
  await assert.rejects(slow('om_1', true), /too long/)
})
