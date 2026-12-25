// The real shell of the `claude-code` plugin's port that follows a transcript (M6 ticket 31; brief seam 2; spec §7.4
// item 1), on files in a temporary directory: whole lines read from the start and as they are appended, a half line
// kept until it is whole, the file read every 2 s when the watch tells nothing, a file that shrank read anew, a line
// that is no JSON handed over as it is, a file that appears later. The poll runs on a fake clock; the watch is the
// real one, or one a test holds, which never fires unless the test fires it. Every following a test starts is stopped
// at its end.

import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import type { PluginLog } from '../src/host/contract.ts'
import type { Following, TranscriptListener } from '../src/plugins/claude-code/plugin.ts'
import {
  FOLLOW_POLL_MS,
  lastLines,
  transcriptFollower,
  type Watch,
  type Watcher,
} from '../src/plugins/claude-code/transcript-file.ts'
import { atEnd, FakeClock, scratch, sleep, until } from './helpers.ts'

/** What a following told, in order: each read's lines as one entry, a shrink as `reset`. */
type Told = (readonly string[] | 'reset')[]

/** A watch a test holds: the paths it was attached to, and a way to fire or fail the latest one. */
class HeldWatch {
  readonly attached: string[] = []
  readonly closed: string[] = []
  private latest: { path: string; changed: () => void; failed: ((error: Error) => void) | undefined } | undefined

  readonly watch: Watch = (path, changed) => this.attach(path, changed)

  fire(): void {
    this.latest?.changed()
  }

  fail(): void {
    this.latest?.failed?.(new Error('the watch broke'))
  }

  /** Attaches as `fs.watch` does: throwing when the file is not there. */
  private attach(path: string, changed: () => void): Watcher {
    if (!existsSync(path)) throw new Error(`ENOENT: ${path}`)
    this.attached.push(path)
    const held = { path, changed, failed: undefined as ((error: Error) => void) | undefined }
    this.latest = held
    return {
      close: () => {
        this.closed.push(path)
      },
      on: (_event, listener) => {
        held.failed = listener
      },
    }
  }
}

/** The events a following logged, in order. */
type Logged = string[]

/** A log that keeps the events written to it. */
function logTo(logged: Logged): PluginLog {
  return {
    write: (_level, event) => {
      logged.push(event)
    },
  }
}

/**
 * Follows `path` with `watch` (the real one when undefined) on `clock`, the listener throwing at each read `throwing`
 * says (after telling); what it tells and logs, and the following.
 */
function follow(
  t: TestContext,
  path: string,
  clock: FakeClock,
  watch?: Watch,
  throwing: (lines: readonly string[]) => boolean = () => false,
): { told: Told; logged: Logged; following: Following } {
  const told: Told = []
  const logged: Logged = []
  const listener: TranscriptListener = {
    lines: (lines) => {
      told.push(lines)
      if (throwing(lines)) throw new Error('the listener broke')
    },
    reset: () => {
      told.push('reset')
    },
  }
  const following = transcriptFollower(clock, logTo(logged), watch)(path, listener)
  atEnd(t, () => {
    following.stop()
  })
  return { told, logged, following }
}

/** The lines told, flat, a shrink as `reset`. */
function flat(told: Told): string[] {
  return told.flatMap((item) => (item === 'reset' ? ['reset'] : item))
}

function transcript(t: TestContext): string {
  return join(scratch(t, '/t.jsonl'), 't.jsonl')
}

test('following reads the whole lines the file has before it returns, then each whole line appended, in order, the poll every 2 s finding them', (t) => {
  const path = transcript(t)
  writeFileSync(path, '{"n":1}\n{"n":2}\n')
  const clock = new FakeClock()
  const held = new HeldWatch()
  const { told } = follow(t, path, clock, held.watch)
  assert.deepEqual(told, [['{"n":1}', '{"n":2}']])
  appendFileSync(path, '{"n":3}\n{"n":4}\n')
  clock.advance(FOLLOW_POLL_MS - 1)
  assert.deepEqual(flat(told), ['{"n":1}', '{"n":2}'])
  clock.advance(1)
  assert.deepEqual(flat(told), ['{"n":1}', '{"n":2}', '{"n":3}', '{"n":4}'])
  appendFileSync(path, '{"n":5}\n')
  clock.advance(FOLLOW_POLL_MS)
  assert.deepEqual(flat(told), ['{"n":1}', '{"n":2}', '{"n":3}', '{"n":4}', '{"n":5}'])
})

test('a read that finds nothing new still tells, with no lines', (t) => {
  const path = transcript(t)
  writeFileSync(path, '{"n":1}\n')
  const clock = new FakeClock()
  const { told } = follow(t, path, clock, new HeldWatch().watch)
  clock.advance(FOLLOW_POLL_MS)
  assert.deepEqual(told, [['{"n":1}'], []])
})

test('a half line is kept until it is whole, a character split between reads included', (t) => {
  const path = transcript(t)
  const line = '{"text":"中文"}'
  const bytes = Buffer.from(`${line}\n`)
  const cut = bytes.indexOf(Buffer.from('中')) + 1
  writeFileSync(path, bytes.subarray(0, cut))
  const clock = new FakeClock()
  const held = new HeldWatch()
  const { told } = follow(t, path, clock, held.watch)
  assert.deepEqual(flat(told), [])
  appendFileSync(path, bytes.subarray(cut, bytes.length - 1))
  held.fire()
  assert.deepEqual(flat(told), [])
  appendFileSync(path, '\n{"n":2}')
  held.fire()
  assert.deepEqual(flat(told), [line])
  appendFileSync(path, '\n')
  held.fire()
  assert.deepEqual(flat(told), [line, '{"n":2}'])
})

test('with no poll due, the real watch alone finds appended lines', async (t) => {
  const path = transcript(t)
  writeFileSync(path, '{"n":0}\n')
  const clock = new FakeClock()
  const { told } = follow(t, path, clock)
  // A write in the same turn of the event loop as the attach goes unreported on macOS (as M4 ticket 46 saw for the
  // configuration), so a line is appended every 50 ms until the watch has told one.
  const appended = ['{"n":0}']
  while (flat(told).length < 2) {
    if (appended.length > 100) assert.fail('the watch never told an append')
    const line = `{"n":${String(appended.length)}}`
    appendFileSync(path, `${line}\n`)
    appended.push(line)
    await sleep(50)
  }
  await until(() => flat(told).length === appended.length)
  assert.deepEqual(flat(told), appended)
})

test('a file that shrank is read anew from its start, after a reset', (t) => {
  const path = transcript(t)
  writeFileSync(path, '{"n":1}\n{"n":2}\n')
  const clock = new FakeClock()
  const held = new HeldWatch()
  const { told } = follow(t, path, clock, held.watch)
  writeFileSync(path, '{"m":1}\n')
  clock.advance(FOLLOW_POLL_MS)
  assert.deepEqual(told, [['{"n":1}', '{"n":2}'], 'reset', ['{"m":1}']])
  assert.deepEqual(held.attached, [path, path], 'the watch is attached again, to whatever file is there now')
  assert.deepEqual(held.closed, [path])
})

test('a file gone for a moment tells nothing, and is read on from where it was once it is back, its watch attached to the file there then', (t) => {
  const path = transcript(t)
  writeFileSync(path, '{"n":1}\n')
  const clock = new FakeClock()
  const held = new HeldWatch()
  const { told } = follow(t, path, clock, held.watch)
  renameSync(path, `${path}.away`)
  clock.advance(FOLLOW_POLL_MS)
  assert.deepEqual(told, [['{"n":1}']])
  assert.deepEqual(held.closed, [path])
  renameSync(`${path}.away`, path)
  appendFileSync(path, '{"n":2}\n')
  clock.advance(FOLLOW_POLL_MS)
  assert.deepEqual(told, [['{"n":1}'], ['{"n":2}']])
  assert.deepEqual(held.attached, [path, path])
})

test('a file there that cannot be read tells nothing until it can: its first lines told are then what it held as following started', (t) => {
  const dir = scratch(t, '/d/t.jsonl')
  const folder = join(dir, 'd')
  const path = join(folder, 't.jsonl')
  mkdirSync(folder)
  writeFileSync(path, '{"n":1}\n')
  chmodSync(path, 0)
  const clock = new FakeClock()
  const { told } = follow(t, path, clock, new HeldWatch().watch)
  assert.deepEqual(told, [], 'it cannot be opened')
  chmodSync(folder, 0)
  clock.advance(FOLLOW_POLL_MS)
  chmodSync(folder, 0o700)
  assert.deepEqual(told, [], 'nor even found')
  chmodSync(path, 0o600)
  clock.advance(FOLLOW_POLL_MS)
  assert.deepEqual(told, [['{"n":1}']])
})

test('a line that is no JSON is handed over as it is, and an empty line not at all', (t) => {
  const path = transcript(t)
  writeFileSync(path, '{"n":1}\nnot json\n\n{"n":2}\n')
  const { told } = follow(t, path, new FakeClock(), new HeldWatch().watch)
  assert.deepEqual(flat(told), ['{"n":1}', 'not json', '{"n":2}'])
})

test('a file that is not there yet counts as empty; once it appears the poll reads it whole, and the watch is attached then', (t) => {
  const path = transcript(t)
  const clock = new FakeClock()
  const held = new HeldWatch()
  const { told } = follow(t, path, clock, held.watch)
  assert.deepEqual(told, [[]])
  assert.deepEqual(held.attached, [])
  writeFileSync(path, '{"n":1}\n')
  clock.advance(FOLLOW_POLL_MS)
  assert.deepEqual(told, [[], ['{"n":1}']])
  assert.deepEqual(held.attached, [path])
  appendFileSync(path, '{"n":2}\n')
  held.fire()
  assert.deepEqual(flat(told), ['{"n":1}', '{"n":2}'])
})

test('a watch that fails is closed, and attached again at the next poll', (t) => {
  const path = transcript(t)
  writeFileSync(path, '{"n":1}\n')
  const clock = new FakeClock()
  const held = new HeldWatch()
  follow(t, path, clock, held.watch)
  held.fail()
  assert.deepEqual(held.closed, [path])
  clock.advance(FOLLOW_POLL_MS)
  assert.deepEqual(held.attached, [path, path])
})

test('stopped, a following reads nothing more: its watch is closed, its poll cancelled, and a late event is ignored', (t) => {
  const path = transcript(t)
  writeFileSync(path, '{"n":1}\n')
  const clock = new FakeClock()
  const held = new HeldWatch()
  const { told, following } = follow(t, path, clock, held.watch)
  following.stop()
  assert.deepEqual(held.closed, [path])
  assert.equal(clock.pending(FOLLOW_POLL_MS), 0)
  appendFileSync(path, '{"n":2}\n')
  held.fire()
  clock.advance(FOLLOW_POLL_MS)
  assert.deepEqual(told, [['{"n":1}']])
})

test('a listener that throws is logged as transcript.listener-failed, and following goes on: the poll is scheduled again, and the watch’s read throws nothing', (t) => {
  const path = transcript(t)
  writeFileSync(path, '{"n":1}\n')
  const clock = new FakeClock()
  const held = new HeldWatch()
  const { told, logged } = follow(t, path, clock, held.watch, (lines) => lines.length > 0)
  assert.deepEqual(logged, ['transcript.listener-failed'], 'the first read, before following returned')
  appendFileSync(path, '{"n":2}\n')
  clock.advance(FOLLOW_POLL_MS)
  appendFileSync(path, '{"n":3}\n')
  clock.advance(FOLLOW_POLL_MS)
  appendFileSync(path, '{"n":4}\n')
  held.fire()
  assert.deepEqual(flat(told), ['{"n":1}', '{"n":2}', '{"n":3}', '{"n":4}'])
  assert.equal(logged.length, 4)
  assert.equal(clock.pending(FOLLOW_POLL_MS), 1)
})

test('the last lines of a transcript: all of a short one, the whole lines of the last 64 KB of a long one, none of one not there', (t) => {
  const path = join(scratch(t, ''), 's.jsonl')
  assert.deepEqual(lastLines(path), [])
  writeFileSync(path, 'a\nb\n')
  assert.deepEqual(lastLines(path), ['a', 'b', ''])
  writeFileSync(path, `${'x'.repeat(70_000)}\n${'y'.repeat(60_000)}\nz\n`)
  assert.deepEqual(lastLines(path), ['y'.repeat(60_000), 'z', ''])
})
