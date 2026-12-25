// The `claude-code` plugin following the transcripts of the sessions taken over (M6 ticket 31; brief seam 1; spec §7.4
// items 1, 7–9, §6.1 "M6 交出的那一层", §10.5): the bridge started on the plugin's fixture (test/claude-code-world.ts)
// with the fake transcripts of test/fixtures/transcript-files.ts, the takeover switched and the sync progress set
// through the core's services, and what the plugin handed over read from `session.update` as the core raised it. The
// lines are ticket 24's fixtures; what each line becomes is test/claude-code-transcript.test.ts's, so here the updates
// are compared with what `Transcript` makes of the same lines.

import assert from 'node:assert/strict'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { type SessionUpdate, sessions, takeover } from '../src/host/contract.ts'
import { Followers } from '../src/plugins/claude-code/follow.ts'
import { AGENT, type ClaudeCodeCtx } from '../src/plugins/claude-code/generation.ts'
import type { FollowTranscript } from '../src/plugins/claude-code/plugin.ts'
import { parseLine, Transcript } from '../src/plugins/claude-code/transcript.ts'
import { FOLLOW_POLL_MS } from '../src/plugins/claude-code/transcript-file.ts'
import { CONFIG_DIR, realRoot, registrationOf, type World, world } from './claude-code-world.ts'
import { transcripts } from './fixtures/transcript-files.ts'
import { scratch } from './helpers.ts'

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** The transcript path a registration of `sessionId` gives (`registrationOf`). */
function pathOf(sessionId: string): string {
  return `${CONFIG_DIR}/projects/p/${sessionId}.jsonl`
}

/** The lines of ticket 24's fixture `name`. */
function fixture(name: string): string[] {
  return readFileSync(new URL(`fixtures/transcripts/${name}.jsonl`, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line !== '')
}

/** The uuids of `lines` that some update is made of, in order. */
function uuidsShown(lines: readonly string[]): string[] {
  const transcript = new Transcript()
  return lines.flatMap((line) => (transcript.addLine(line) ?? []).map((update) => update.uuid))
}

/** What `Transcript` hands over of `lines` after the entry `uuid`, or of all of them without one. */
function expected(lines: readonly string[], uuid?: string): readonly SessionUpdate[] {
  const transcript = new Transcript()
  const all = lines.flatMap((line) => transcript.addLine(line) ?? [])
  return uuid === undefined ? all : (transcript.after(uuid) ?? [])
}

/** What the plugin handed over for `sessionId`, as `session.update` was raised, in order. */
function handed(sessionId = 's-1'): readonly SessionUpdate[] {
  return transcripts.updates.filter((heard) => heard.sessionId === sessionId).map((heard) => heard.update)
}

/** Registers `sessionId` from process `pid`, and turns its takeover on. */
async function taken(w: World, sessionId = 's-1', pid = 101): Promise<void> {
  await w.register(registrationOf(`i-${sessionId}`, pid, T, { sessionId }))
  w.via().takeover.set(sessionId, true, 'test')
  await w.idle()
}

/** The sync progress of `sessionId` set to `uuid`, as M7's rendering would. */
function synced(sessionId: string, uuid: string): void {
  assert.ok(transcripts.sync, 'the updates fixture is set up')
  transcripts.sync.advance(sessionId, uuid, null)
}

/** The followings started, each as its path and whether it was stopped. */
function followings(): [string, boolean][] {
  return transcripts.followed.map((followed) => [followed.path, followed.stopped])
}

test("turning a session's takeover on follows its transcript at the path its registration gave; turning it off stops that, and nothing appended after is handed over", async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  assert.deepEqual(followings(), [], 'a session not taken over is not followed')
  w.via().takeover.set('s-1', true, 'test')
  await w.idle()
  assert.deepEqual(followings(), [[pathOf('s-1'), false]])
  w.via().takeover.set('s-1', false, 'test')
  await w.idle()
  assert.deepEqual(followings(), [[pathOf('s-1'), true]])
  transcripts.append(pathOf('s-1'), ...fixture('terminal'))
  await w.idle()
  assert.deepEqual(handed(), [])
})

test("a session taken over that never registered has no transcript to follow, and another agent's session is not the plugin's to follow", async (t) => {
  const w = world(t)
  await w.start()
  w.via().takeover.set('s-9', true, 'test')
  w.via().sessions.upsert({
    sessionId: 's-other',
    agent: 'other-agent',
    configDir: CONFIG_DIR,
    cwd: '/work',
    transcriptPath: pathOf('s-other'),
    kind: 'terminal',
    name: null,
    capabilities: [],
  })
  w.via().takeover.set('s-other', true, 'test')
  await w.idle()
  await w.restart()
  assert.deepEqual(followings(), [])
})

test('setup() follows each session the core holds taken over, and dispose() stops what the generation followed: across a restart, the old following stops and the new one starts', async (t) => {
  const w = world(t)
  await w.start()
  await taken(w, 's-1', 101)
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2' }))
  await w.restart()
  assert.deepEqual(followings(), [
    [pathOf('s-1'), true],
    [pathOf('s-1'), false],
  ])
})

test('with no sync progress, following starts at the end of the file: what it held is not handed over, and each entry appended after is, in a sessions.update of its own, committed', async (t) => {
  const w = world(t)
  await w.start()
  const lines = fixture('terminal')
  const cut = 30
  transcripts.append(pathOf('s-1'), ...lines.slice(0, cut))
  await taken(w)
  assert.deepEqual(handed(), [])
  transcripts.append(pathOf('s-1'), ...lines.slice(cut))
  await w.idle()
  const after = expected(lines).filter((update) => !uuidsShown(lines.slice(0, cut)).includes(update.uuid))
  assert.ok(after.length > 3, 'the second half shows several entries')
  assert.deepEqual(handed(), after)
  assert.ok(handed().every((update) => update.committed))
})

test('with sync progress the file holds, following hands over the entries after it at once, in file order, and then each entry appended', async (t) => {
  const w = world(t)
  await w.start()
  const lines = fixture('sdk')
  const cut = 80
  const shown = uuidsShown(lines.slice(0, cut))
  const progress = shown[Math.floor(shown.length / 2)] ?? ''
  transcripts.append(pathOf('s-1'), ...lines.slice(0, cut))
  await w.register(registrationOf('i-1', 101, T))
  synced('s-1', progress)
  w.via().takeover.set('s-1', true, 'test')
  await w.idle()
  const before = expected(lines.slice(0, cut), progress)
  assert.ok(before.length > 0 && before.every((update) => shown.includes(update.uuid)))
  assert.deepEqual(handed(), before)
  transcripts.append(pathOf('s-1'), ...lines.slice(cut))
  await w.idle()
  assert.deepEqual(handed(), expected(lines, progress))
})

test('sync progress the file does not hold counts as none: following starts at its end', async (t) => {
  const w = world(t)
  await w.start()
  const lines = fixture('terminal')
  transcripts.append(pathOf('s-1'), ...lines.slice(0, 30))
  await w.register(registrationOf('i-1', 101, T))
  synced('s-1', 'not-in-this-file')
  w.via().takeover.set('s-1', true, 'test')
  await w.idle()
  assert.deepEqual(handed(), [])
})

test('a transcript not there yet counts as empty: every entry it gets later is handed over', async (t) => {
  const w = world(t)
  await w.start()
  await taken(w)
  const lines = fixture('terminal')
  transcripts.append(pathOf('s-1'), ...lines)
  await w.idle()
  assert.deepEqual(handed(), expected(lines))
})

test('a line that is no JSON object is logged and skipped; the entries around it are handed over', async (t) => {
  const w = world(t)
  await w.start()
  await taken(w)
  const lines = fixture('terminal')
  transcripts.append(pathOf('s-1'), ...lines.slice(0, 20), 'not json', '[1]', ...lines.slice(20))
  await w.idle()
  assert.deepEqual(handed(), expected(lines))
  assert.deepEqual(
    w.lines('transcript.line-skipped').map((line) => line['detail']),
    [{ sessionId: 's-1' }, { sessionId: 's-1' }],
  )
})

test('a transcript that shrank is indexed anew: from the sync progress when the new content holds it, else from its end', async (t) => {
  const w = world(t)
  await w.start()
  const lines = fixture('sdk')
  const shown = uuidsShown(lines)
  const progress = shown[5] ?? ''
  await w.register(registrationOf('i-1', 101, T))
  synced('s-1', progress)
  transcripts.append(pathOf('s-1'), ...lines)
  w.via().takeover.set('s-1', true, 'test')
  await w.idle()
  const first = handed().length
  assert.deepEqual(handed(), expected(lines, progress))
  const cut = lines.findIndex((line) => parseLine(line)?.['uuid'] === shown[10])
  transcripts.shrink(pathOf('s-1'), lines.slice(0, cut))
  await w.idle()
  assert.deepEqual(handed().slice(first), expected(lines.slice(0, cut), progress))
  const second = handed().length
  const other = fixture('terminal')
  const head = 30
  transcripts.shrink(pathOf('s-1'), other.slice(0, head))
  await w.idle()
  assert.equal(handed().length, second, 'the new content does not hold the sync progress: nothing of it is handed over')
  transcripts.append(pathOf('s-1'), ...other.slice(head))
  await w.idle()
  const shownBefore = uuidsShown(other.slice(0, head))
  assert.deepEqual(
    handed().slice(second),
    expected(other).filter((update) => !shownBefore.includes(update.uuid)),
  )
})

test('after a move to a new session, the new session taken over is followed at its own new file, and its entries are handed over as its own', async (t) => {
  const w = world(t)
  await w.start()
  await taken(w, 's-1', 101)
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2' }))
  w.via().takeover.set('s-1', false, 'test')
  w.via().takeover.set('s-2', true, 'test')
  await w.idle()
  assert.deepEqual(followings(), [
    [pathOf('s-1'), true],
    [pathOf('s-2'), false],
  ])
  const lines = fixture('cleared')
  transcripts.append(pathOf('s-2'), ...lines)
  await w.idle()
  assert.deepEqual(handed('s-2'), expected(lines))
  assert.deepEqual(handed('s-1'), [])
})

test("the plugin on its real ports follows the real file on the bridge's clock: an entry appended is handed over by the next poll at the latest", async (t) => {
  const dir = scratch(t, '/p')
  const w = world(t, {}, [realRoot(dir, ['reach', 'updates'])])
  await w.start()
  const lines = fixture('terminal')
  const transcriptPath = join(dir, 's-1.jsonl')
  writeFileSync(transcriptPath, `${lines.slice(0, 30).join('\n')}\n`)
  await w.register(registrationOf('i-1', process.pid, T, { transcriptPath }))
  w.via().takeover.set('s-1', true, 'test')
  await w.idle()
  appendFileSync(transcriptPath, `${lines.slice(30).join('\n')}\n`)
  w.clock.advance(FOLLOW_POLL_MS)
  await w.idle()
  const after = expected(lines).filter((update) => !uuidsShown(lines.slice(0, 30)).includes(update.uuid))
  assert.deepEqual(handed(), after)
  w.via().takeover.set('s-1', false, 'test')
  await w.idle()
})

test('a session that registers again with another transcript path is followed there, from the sync progress as any start, and at the old path no longer; one with the same path is followed on', async (t) => {
  const w = world(t)
  await w.start()
  await taken(w)
  const lines = fixture('terminal')
  transcripts.append(pathOf('s-1'), ...lines.slice(0, 30))
  await w.idle()
  const before = handed()
  synced('s-1', before.at(-1)?.uuid ?? '')
  await w.register(registrationOf('i-1b', 101, T, { loadSeq: 2 }))
  await w.idle()
  assert.deepEqual(followings(), [[pathOf('s-1'), false]])
  const moved = `${CONFIG_DIR}/projects/other/s-1.jsonl`
  transcripts.append(moved, ...lines.slice(0, 40))
  await w.register(registrationOf('i-1c', 101, T, { loadSeq: 3, transcriptPath: moved }))
  await w.idle()
  assert.deepEqual(followings(), [
    [pathOf('s-1'), true],
    [moved, false],
  ])
  transcripts.append(moved, ...lines.slice(40))
  await w.idle()
  assert.ok(handed().length > before.length)
  assert.deepEqual(handed(), expected(lines), 'nothing missed, nothing twice')
})

test('a session taken over before it ever registered is followed once it registers', async (t) => {
  const w = world(t)
  await w.start()
  w.via().takeover.set('s-1', true, 'test')
  await w.idle()
  assert.deepEqual(followings(), [])
  await w.register(registrationOf('i-1', 101, T))
  await w.idle()
  assert.deepEqual(followings(), [[pathOf('s-1'), false]])
})

test('a session followed already is not followed twice, should its takeover be told on again (a takeover.changed raised before setup() and heard after it)', () => {
  const started: string[] = []
  const core = {
    [sessions.id]: { get: (sessionId: string) => ({ agent: AGENT, transcriptPath: pathOf(sessionId) }) },
    [takeover.id]: { list: () => [] },
  }
  const ctx = { use: (token: { readonly id: string }) => core[token.id] } as unknown as ClaudeCodeCtx
  const follow: FollowTranscript = (path) => {
    started.push(path)
    return { stop: () => undefined }
  }
  const followers = new Followers({ ctx, log: { write: () => undefined }, follow })
  const on = { sessionId: 's-1', enabled: true, since: T, source: 'test' }
  followers.changed('s-1', on)
  followers.changed('s-1', on)
  assert.deepEqual(started, [pathOf('s-1')])
})

test('a session not taken over is called what the end of its transcript says as it registers and as a turn ends; a title Claude Code made up never replaces a name', async (t) => {
  const w = world(t)
  await w.start()
  const nameOf = (): string | null | undefined => w.via().sessions.get('s-1')?.name
  transcripts.append(pathOf('s-1'), JSON.stringify({ type: 'ai-title', aiTitle: ' 修导出 ' }), 'no JSON of a -title"')
  await w.register(registrationOf('i-1', 101, T))
  await w.idle()
  assert.equal(nameOf(), '修导出')
  transcripts.append(pathOf('s-1'), JSON.stringify({ type: 'custom-title', customTitle: 'mine' }))
  const state = { waitingFor: null, promptId: null }
  w.via().sessions.setState('s-1', { ...state, state: 'busy' })
  await w.idle()
  assert.equal(nameOf(), '修导出')
  w.via().sessions.setState('s-1', { ...state, state: 'idle' })
  await w.idle()
  assert.equal(nameOf(), 'mine')
  transcripts.append(pathOf('s-1'), JSON.stringify({ type: 'custom-title', customTitle: '' }))
  await w.register(registrationOf('i-1', 101, T))
  await w.idle()
  assert.equal(nameOf(), 'mine')
})
