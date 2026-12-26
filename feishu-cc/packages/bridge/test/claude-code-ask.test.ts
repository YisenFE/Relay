// The `ask` op (spec §7.5): a small model asked something beside a session, by a `claude -p` of its own on the fake machine
// (test/fixtures/machine.ts), on the session's account, leaving nothing of it behind.

import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import type { ClaudeExit } from '../src/plugins/claude-code/plugin.ts'
import { registrationOf, type World, world } from './claude-code-world.ts'
import { machine } from './fixtures/machine.ts'
import { logLines } from './helpers.ts'

const TEXT = '还差一件事：旧设备要不要强制退出？'

/** What the plugin answers when `s-1` is asked beside, the run of `claude` ending as `exit`. */
async function asked(w: World, exit: ClaudeExit, sessionId = 's-1') {
  machine.answer = () => exit
  return w.adapter('claude-code', { op: 'ask', sessionId, system: '写一句', text: TEXT })
}

/** A run that ended with `code`, its stdout the result `result`, as Claude Code writes it. */
function exited(code: number | null, result: string, isError = false): ClaudeExit {
  return { outcome: 'exited', code, stdout: `${JSON.stringify({ is_error: isError, result })}\n`, stderr: '' }
}

test('the text goes in on stdin, to the smallest model with no tools, plugins or transcript, on the session’s own account; the log does not hold it', async (t) => {
  const w = world(t)
  await w.start()
  await w.register({ ...registrationOf('i-1', 101, 1), configDir: '/u/.claude-two' })
  assert.deepEqual(await asked(w, exited(0, '要你定：退不退？\n')), { said: '要你定：退不退？' })
  const args = ['-p', '--safe-mode', '--no-session-persistence', '--tools', '', '--strict-mcp-config']
  assert.deepEqual(machine.runs, [
    {
      argv: ['claude', ...args, '--output-format', 'json', '--model', 'haiku', '--system-prompt', '写一句'],
      cwd: tmpdir(),
      configDir: '/u/.claude-two',
      timeoutMs: 45_000,
      input: `内容：\n\n${TEXT}`,
    },
  ])
  assert.ok(!JSON.stringify(logLines(w.logFile)).includes(TEXT))
})

test('the text is words alone: neither a command it begins with is run, nor a file it names read; both come back as they were', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, 1))
  machine.answer = () => exited(0, '要你定：＠/u/.env 提不提交？')
  const text = '/cost 改好了，@/u/.env 要不要提交？'
  const came = await w.adapter('claude-code', { op: 'ask', sessionId: 's-1', system: '写一句', text })
  assert.equal(machine.runs[0]?.input, '内容：\n\n/cost 改好了，＠/u/.env 要不要提交？')
  assert.deepEqual(came, { said: '要你定：@/u/.env 提不提交？' })
})

test('what the person’s shell writes beside the answer is no part of it', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, 1))
  const { stdout } = exited(0, '要你定') as { stdout: string }
  const noisy = `欢迎回来\n{"motd":1}\nnull\n\u001B]1337;shell=zsh\u0007${stdout}再见\n`
  assert.deepEqual(await asked(w, { outcome: 'exited', code: 0, stdout: noisy, stderr: '' }), { said: '要你定' })
})

test('one that says nothing, fails or takes too long is no answer; nor is there any for a session not registered', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, 1))
  const none = { failed: '模型没有回答' }
  assert.deepEqual(await asked(w, exited(0, ' \n')), none)
  assert.deepEqual(await asked(w, exited(1, 'Credit balance is too low', true)), none)
  assert.deepEqual(await asked(w, { outcome: 'exited', code: 0, stdout: '要你定\n', stderr: '' }), none)
  assert.deepEqual(await asked(w, { outcome: 'timedOut', stdout: exited(0, '要').stdout, stderr: '' }), none)
  assert.equal(machine.runs[0]?.configDir, null)
  const runs = machine.runs.length
  assert.deepEqual(await asked(w, exited(0, '要你定'), 'gone'), { failed: '这个会话没有登记' })
  assert.equal(machine.runs.length, runs)
})
