// What `feishu-cc install` says of the sessions open meanwhile (src/cli/reloads.ts): which run the mod it just wrote, as
// the running bridge says when each loaded its own. The bridge is a server that answers as POST /admin/status does.

import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import type { Load } from '../src/cli/bridge-view.ts'
import { sayReloads, type Written } from '../src/cli/reloads.ts'
import { type Clock, systemClock } from '../src/host/clock.ts'
import { runFiles } from '../src/host/paths.ts'
import { atEnd, scratch } from './helpers.ts'

type Loads = readonly Load[]

const DIR = '/u/.claude'
const AT_1000: Written = { isNew: false, at: new Map([[DIR, 1000]]) }

/**
 * What is printed when the bridge answers with each of `answers` in turn, then the last for ever; and how often asked. An
 * undefined one is a `claude-code` plugin that reported nothing; 'cut' drops the request.
 */
async function said(t: TestContext, written: Written, ...answers: (Loads | 'cut' | undefined)[]) {
  const files = runFiles(join(scratch(t, '/s/run/bridge.sock'), 's'))
  mkdirSync(files.dir, { recursive: true })
  writeFileSync(files.token, 'x')
  let asked = 0
  const server = createServer((request, response) => {
    const loads = answers[Math.min(asked, answers.length - 1)]
    asked += 1
    if (loads === 'cut') {
      request.socket.destroy()
      return
    }
    const report = loads === undefined ? null : { message: 'x', loads }
    const plugin = { name: 'claude-code', state: 'active', reason: null, held: null, report }
    const status = { bridge: { pid: 1, stalled: null }, config: { rejected: null }, plugins: [plugin] }
    response.end(JSON.stringify(status))
  })
  atEnd(t, () => new Promise((resolve) => server.close(resolve)))
  await new Promise<void>((resolve) => server.listen(files.socket, resolve))
  const waits: number[] = []
  const clock: Clock = {
    now: () => systemClock.now(),
    setTimeout: (fn, ms) => {
      waits.push(ms)
      return systemClock.setTimeout(fn, 0)
    },
  }
  const lines: string[] = []
  await sayReloads({ files, clock, print: (line) => lines.push(line) }, written)
  return { lines, asked, waited: waits.reduce((sum, ms) => sum + ms, 0) }
}

const OLD = { session: '改登录', configDir: DIR, loadedAt: 999 }
const ALSO_OLD = { session: 'app', configDir: DIR, loadedAt: 1 }
const NEW = { session: '改登录', configDir: DIR, loadedAt: 1000 }

test('sessions that load the new mod while it waits are counted, and it waits no longer than they take', async (t) => {
  const { lines, asked } = await said(t, AT_1000, [OLD], [OLD], [NEW])
  assert.equal(asked, 3)
  assert.equal(lines.length, 2)
  assert.match(lines[0] ?? '', /等开着的会话自己换上新的 mod/)
  assert.equal(lines[1], '✓ 开着的 Claude Code：1 个换上了新的 mod')
})

test('those that have not after 45 s are named, with what to type in them', async (t) => {
  const { lines, waited } = await said(t, AT_1000, [NEW, OLD, ALSO_OLD, ALSO_OLD])
  assert.equal(waited, 45_000)
  assert.equal(lines[1], '✓ 开着的 Claude Code：1 个换上了新的 mod')
  assert.match(lines[2] ?? '', /^- 还没换上的：改登录、app（2 个）。.*\/reload-plugins/)
})

test('a mod that did not change, or no session open: nothing is said; a mod new there: what to type in the sessions open', async (t) => {
  const same = await said(t, { isNew: false, at: new Map() }, [OLD])
  assert.deepEqual([same.lines, same.asked], [[], 0])
  assert.deepEqual((await said(t, AT_1000, [])).lines, [])
  const first = await said(t, { ...AT_1000, isNew: true }, [])
  assert.equal(first.lines.length, 1)
  assert.match(first.lines[0] ?? '', /已经开着的 Claude Code 会话：在里面敲一次 \/reload-plugins/)
})

test('a bridge that cannot be asked, or whose claude-code plugin does not run: said so, and the install goes on', async (t) => {
  const cut = await said(t, AT_1000, [OLD], 'cut')
  assert.match(cut.lines[1] ?? '', /^- 问不到开着的会话换上新的 mod 没有：桥接程序在，但问到一半断了/)
  const silent = await said(t, AT_1000, undefined)
  assert.match(silent.lines.join('\n'), /^- 问不到.*claude-code 插件没在运行/)
  const files = runFiles(scratch(t))
  const lines: string[] = []
  await sayReloads({ files, clock: systemClock, print: (line) => lines.push(line) }, AT_1000)
  assert.match(lines.join('\n'), /^- 问不到.*桥接程序没在运行/)
})
