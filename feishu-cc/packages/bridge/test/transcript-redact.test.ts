// The redaction of the transcript fixtures (dev/transcript-redact.ts; spec §7.4 "夹具"): by a list of fields, so that
// a field it does not list is dropped, local paths read /work and session IDs their stand-ins; and the fixtures it
// wrote (test/fixtures/transcripts/) hold only what the list keeps and no local path.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  ATTACHMENT_KEPT,
  KEPT,
  parseArguments,
  type Redaction,
  redactEntry,
  redactTranscript,
  sanitized,
} from '../dev/transcript-redact.ts'

const FIXTURES = new URL('fixtures/transcripts/', import.meta.url)
const REAL = '11111111-2222-4333-8444-555555555555'
const STAND_IN = '00000000-0000-4000-8000-000000000001'
const REDACTION: Redaction = {
  paths: ['/home/someone/probe', '/home/someone'],
  sessions: new Map([[REAL, STAND_IN]]),
  refuse: ['someone'],
}

test('an entry with a uuid keeps only the listed fields: a field Claude Code adds is dropped', () => {
  const entry = {
    type: 'user',
    uuid: 'u1',
    parentUuid: null,
    promptId: 'p1',
    turnOrigin: 'human',
    message: { role: 'user', content: 'hi' },
    timestamp: '2026-12-18T00:00:00.000Z',
    cwd: '/somewhere',
    sessionId: REAL,
    gitBranch: 'main',
    version: '2.1.353',
    userType: 'external',
    entrypoint: 'cli',
    accountUuid: 'a',
    aFieldOfLaterVersions: true,
  }
  assert.deepEqual(redactEntry(entry, REDACTION), {
    type: 'user',
    uuid: 'u1',
    parentUuid: null,
    promptId: 'p1',
    turnOrigin: 'human',
    message: { role: 'user', content: 'hi' },
    timestamp: '2026-12-18T00:00:00.000Z',
  })
})

test("an attachment keeps its type, its chain and its attachment's type; another entry without uuid only its type", () => {
  const attachment = {
    type: 'attachment',
    uuid: 'a1',
    parentUuid: 'u1',
    attachment: { type: 'skill_listing', content: 'tools of the user' },
    cwd: '/somewhere',
  }
  assert.deepEqual(redactEntry(attachment, REDACTION), {
    type: 'attachment',
    uuid: 'a1',
    parentUuid: 'u1',
    attachment: { type: 'skill_listing' },
  })
  assert.deepEqual(redactEntry({ type: 'api-request-shape', body: { x: 1 }, sessionId: REAL }, REDACTION), {
    type: 'api-request-shape',
  })
  assert.deepEqual(redactEntry({ noType: true }, REDACTION), {})
})

test('a derived-from keeps of each session its type, id (its stand-in) and via', () => {
  const entry = {
    type: 'derived-from',
    v: 1,
    sessionId: 'x',
    sessions: [{ type: 'claude_code_session', id: REAL, via: 'clear', started: 'y' }, 'not a session'],
  }
  assert.deepEqual(redactEntry(entry, REDACTION), {
    type: 'derived-from',
    sessions: [{ type: 'claude_code_session', id: STAND_IN, via: 'clear' }],
  })
  assert.deepEqual(redactEntry({ type: 'derived-from' }, REDACTION), { type: 'derived-from', sessions: [] })
})

test('paths read /work, the longest first, and project folder names -work; session IDs their stand-ins, keys too', () => {
  const entry = {
    type: 'user',
    uuid: 'u1',
    toolUseResult: {
      file: { filePath: '/home/someone/probe/note.txt' },
      [`/home/someone/${REAL}`]: 1,
      list: [`/config/projects/${sanitized('/home/someone/probe')}/${REAL}.jsonl`, 3, null, false],
    },
  }
  assert.deepEqual(redactEntry(entry, { ...REDACTION, refuse: [] }), {
    type: 'user',
    uuid: 'u1',
    toolUseResult: {
      file: { filePath: '/work/note.txt' },
      [`/work/${STAND_IN}`]: 1,
      list: [`/config/projects/-work/${STAND_IN}.jsonl`, 3, null, false],
    },
  })
})

test('a refused word left after redaction stops it, naming the entry', () => {
  const entry = { type: 'user', uuid: 'u1', message: { content: 'ask someone' } }
  assert.throws(() => redactEntry(entry, REDACTION), /a redacted "user" entry still holds "someone"/)
  assert.doesNotThrow(() => redactEntry(entry, { ...REDACTION, refuse: [''] }), 'an empty word refuses nothing')
})

test('a transcript is redacted line by line; blank lines and lines that are not objects are dropped', () => {
  const text = `{"type":"mode","x":1}\n\n[1]\n{"type":"user","uuid":"u1","cwd":"/home/someone"}\n`
  assert.equal(redactTranscript(text, REDACTION), '{"type":"mode"}\n{"type":"user","uuid":"u1"}\n')
})

test('the command line: paths, then --session and --refuse', () => {
  const parsed = parseArguments(['/a', '--session', `${REAL}=${STAND_IN}`, '/b', '--refuse', 'me'])
  assert.deepEqual(parsed, { paths: ['/a', '/b'], sessions: new Map([[REAL, STAND_IN]]), refuse: ['me'] })
})

test('the fixtures hold only the listed fields, and no local path or real session ID', () => {
  const files = readdirSync(FIXTURES).filter((file) => file.endsWith('.jsonl'))
  assert.deepEqual(files.sort(), ['cleared.jsonl', 'rewind.jsonl', 'sdk.jsonl', 'terminal.jsonl'])
  for (const file of files) {
    const text = readFileSync(new URL(file, FIXTURES), 'utf8')
    assert.doesNotMatch(text, /\/Users\/|\/home\/|\/private\/|\/tmp\/|-Users-|-private-/, file)
    for (const line of text.trimEnd().split('\n')) {
      const entry = JSON.parse(line) as Record<string, unknown>
      const keys = Object.keys(entry)
      const allowed =
        entry['type'] === 'attachment'
          ? [...ATTACHMENT_KEPT, 'attachment']
          : typeof entry['uuid'] === 'string'
            ? KEPT
            : entry['type'] === 'derived-from'
              ? ['type', 'sessions']
              : ['type']
      assert.deepEqual(
        keys.filter((key) => !allowed.includes(key)),
        [],
        `${file}: ${String(entry['type'])}`,
      )
      if (entry['type'] !== 'derived-from') continue
      for (const session of entry['sessions'] as { id: string }[]) {
        assert.match(session.id, /^00000000-0000-4000-8000-0000000000\d\d$/, `${file}: a stand-in`)
      }
    }
  }
})
