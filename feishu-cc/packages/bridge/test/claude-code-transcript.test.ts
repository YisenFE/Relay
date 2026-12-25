// The transcript's parse and translation (brief seam 1, "转录的解析和翻译"; spec §7.4 items 2–4, 7–9, §6.1 "M6 交出的那一层"):
// pure functions over the fixtures of test/fixtures/transcripts/, made in disposable sessions of Claude Code 2.1.353
// and redacted (README there). One test per kind of entry; the cases no fixture holds (a subagent's entry, an older
// transcript's `origin.kind: human`, another plugin's prompt, a turn with no `turnOrigin`, a line that is not JSON)
// are written from an entry of a fixture.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Json } from '../src/host/contract.ts'
import { lookOf } from '../src/plugins/claude-code/look.ts'
import {
  clearedFrom,
  MOD_NAME,
  opensTurn,
  parseLine,
  sourceOf,
  Transcript,
  type TranscriptEntry,
  translate,
  userText,
} from '../src/plugins/claude-code/transcript.ts'

const FIXTURES = new URL('fixtures/transcripts/', import.meta.url)

function lines(name: string): string[] {
  return readFileSync(new URL(`${name}.jsonl`, FIXTURES), 'utf8')
    .split('\n')
    .filter((line) => line !== '')
}

function entries(name: string): TranscriptEntry[] {
  return lines(name).map((line) => parseLine(line) ?? {})
}

/** The fixture read whole, line by line, as following reads it. */
function read(name: string): Transcript {
  const transcript = new Transcript()
  for (const line of lines(name)) transcript.addLine(line)
  return transcript
}

/** Every update of the fixture, in file order. */
function updates(name: string): ReturnType<Transcript['add']>[number][] {
  const transcript = new Transcript()
  return lines(name).flatMap((line) => transcript.addLine(line) ?? [])
}

/** The first entry of the fixture that `pick` matches. */
function first(name: string, pick: (entry: TranscriptEntry) => boolean): TranscriptEntry {
  const found = entries(name).find(pick)
  assert.ok(found, `${name} holds the entry`)
  return found
}

/** The entry's field, which must be a string. */
function field(entry: TranscriptEntry | undefined, name: string): string {
  const value = entry?.[name]
  assert.equal(typeof value, 'string', `${name} is a string`)
  return typeof value === 'string' ? value : ''
}

/** When the entry was written, as its timestamp says, in ms. */
function writtenAt(entry: TranscriptEntry): number {
  return Date.parse(field(entry, 'timestamp'))
}

/** The field of an update's content. */
function said(update: { readonly content: unknown } | undefined, name: string): unknown {
  return (update?.content as Record<string, unknown> | undefined)?.[name]
}

function opener(name: string, turnOrigin: string): TranscriptEntry {
  return first(name, (entry) => entry['type'] === 'user' && entry['turnOrigin'] === turnOrigin)
}

test('a turn typed in the terminal is a user message_chunk from the terminal, with its own promptId and parentUuid', () => {
  const entry = opener('terminal', 'human')
  assert.deepEqual(translate(entry, 'ignored'), [
    {
      kind: 'message_chunk',
      uuid: entry['uuid'],
      promptId: 'ignored',
      committed: true,
      content: {
        role: 'user',
        text: 'Run the Bash command `echo hi`, then reply with exactly the word: done',
        source: 'terminal',
        parentUuid: entry['parentUuid'],
        sentAtMs: entry['sentAtMs'],
        at: writtenAt(entry),
      },
    },
  ])
  const update = updates('terminal').find((item) => item.uuid === entry['uuid'])
  assert.equal(update?.promptId, entry['promptId'], 'read in the file, a turn takes its own promptId')
})

test('a prompt the mod submitted is from feishu; one of another plugin gives its turnOrigin, system', () => {
  const entry = opener('terminal', 'system')
  assert.deepEqual(entry['origin'], { kind: 'plugin', name: MOD_NAME, asUser: true })
  const [update] = translate(entry, 'p')
  assert.deepEqual(update?.content, {
    role: 'user',
    text: 'Reply with exactly the word: feishu',
    source: 'feishu',
    parentUuid: null,
    sentAtMs: entry['sentAtMs'],
    at: writtenAt(entry),
  })
  assert.equal(typeof entry['sentAtMs'], 'number', 'what the mod submits says when it was sent')
  const other = { ...entry, origin: { kind: 'plugin', name: 'another-mod', asUser: true } }
  assert.equal(sourceOf(other), 'system')
})

test('a claude -p prompt gives its turnOrigin as the source: sdk', () => {
  const [update] = translate(opener('sdk', 'sdk'), 'p')
  assert.equal(update?.kind, 'message_chunk')
  assert.equal(said(update, 'source'), 'sdk')
})

test('an older transcript: origin.kind human is the terminal, and another origin kind with no turnOrigin is given as it is', () => {
  const { turnOrigin: _, ...typed } = opener('terminal', 'human')
  assert.equal(sourceOf({ ...typed, origin: { kind: 'human' } }), 'terminal')
  const [update] = translate({ ...typed, origin: { kind: 'task-notification' } }, 'p')
  assert.equal(said(update, 'source'), 'task-notification')
  const marked = { ...typed, origin: { kind: 'task-notification' }, turnOrigin: 'task_notification' }
  assert.equal(said(translate(marked, 'p')[0], 'source'), 'task-notification')
})

test("an assistant's text block is a message_chunk with its message's id, in the latest turn before it", () => {
  const all = updates('sdk')
  const entry = first('sdk', (item) => JSON.stringify(item['message'] ?? '').includes('"text":"1 2 3 4 5"'))
  const message = entry['message'] as { id: string }
  assert.deepEqual(
    all.find((item) => item.uuid === entry['uuid']),
    {
      kind: 'message_chunk',
      uuid: entry['uuid'],
      promptId: secondSdkTurn(),
      committed: true,
      content: {
        role: 'assistant',
        text: '1 2 3 4 5',
        messageId: message.id,
        stopReason: 'end_turn',
        parentUuid: entry['parentUuid'],
        at: writtenAt(entry),
      },
    },
  )
})

/** The promptId of the sdk fixture's second turn, the count. */
function secondSdkTurn(): string {
  const turns = entries('sdk').filter((entry) => entry['type'] === 'user' && entry['turnOrigin'] === 'sdk')
  return field(turns[1], 'promptId')
}

test('a tool_use block is a tool_call with its id, name and input as they are', () => {
  const entry = first('sdk', (item) => JSON.stringify(item['message'] ?? '').includes('"name":"Read"'))
  const block = (entry['message'] as { content: { id: string; input: unknown }[] }).content[0]
  assert.deepEqual(translate(entry, 'p'), [
    {
      kind: 'tool_call',
      uuid: entry['uuid'],
      promptId: 'p',
      committed: true,
      content: {
        toolUseId: block?.id,
        name: 'Read',
        input: block?.input,
        look: lookOf('Read', block?.input as Json, ''),
        parentUuid: entry['parentUuid'],
        at: writtenAt(entry),
      },
    },
  ])
})

test('a tool result is a tool_call_update: failed when is_error, else completed, with toolUseResult as it is', () => {
  const results = entries('sdk').filter((entry) => entry['toolUseResult'] !== undefined)
  const status = results.map((entry) => {
    const [update] = translate(entry, 'p')
    const content = update?.content as { status: string; result: unknown; toolUseId: string; parentUuid: unknown }
    assert.deepEqual(content.result, entry['toolUseResult'])
    assert.equal(content.parentUuid, entry['parentUuid'])
    const block = (entry['message'] as { content: { tool_use_id: string }[] }).content[0]
    assert.equal(content.toolUseId, block?.tool_use_id)
    return content.status
  })
  assert.deepEqual(status, ['completed', 'failed', 'completed'], 'the Read, then `exit 3`, then `echo hi`')
  assert.equal(results[1]?.['toolUseResult'], 'Error: Exit code 3')
})

test('a tool result’s output is its text: the content as it is when a string, its text blocks one per line when a list, empty without any', () => {
  const outputs = updates('sdk').flatMap((update) =>
    update.kind === 'tool_call_update' ? [said(update, 'output')] : [],
  )
  assert.deepEqual(outputs, ['1\tThe note says: blue\n2\t', 'Exit code 3', 'hi'])
  const output = (content: unknown): unknown => {
    const message = { content: [{ type: 'tool_result', tool_use_id: 't', content }] }
    return said(translate({ type: 'user', uuid: 'u1', message } as TranscriptEntry, 'p')[0], 'output')
  }
  assert.equal(output([{ type: 'text', text: 'one' }, { type: 'image' }, { type: 'text', text: 'two' }]), 'one\ntwo')
  assert.equal(output([{ type: 'image' }]), '')
  assert.equal(output(undefined), '')
})

test('every update says when its entry was written, and an assistant’s text why its message stopped; an unreadable time is null', () => {
  for (const name of ['sdk', 'terminal', 'cleared'])
    for (const update of updates(name)) {
      const entry = first(name, (item) => item['uuid'] === update.uuid)
      assert.equal(said(update, 'at'), writtenAt(entry), `${name}: ${update.kind}`)
    }
  const message = { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Reading it.' }] }
  const [update] = translate({ type: 'assistant', uuid: 'a1', timestamp: 'no time', message }, 'p')
  assert.equal(said(update, 'stopReason'), 'tool_use')
  assert.equal(said(update, 'at'), null)
})

test('a compact_boundary is a compact notice with its logicalParentUuid', () => {
  const entry = first('sdk', (item) => item['subtype'] === 'compact_boundary')
  assert.equal(entry['parentUuid'], null)
  assert.deepEqual(translate(entry, 'p'), [
    {
      kind: 'notice',
      uuid: entry['uuid'],
      promptId: 'p',
      committed: true,
      content: { notice: 'compact', logicalParentUuid: entry['logicalParentUuid'], at: writtenAt(entry) },
    },
  ])
})

test('nothing is handed over for entries without uuid, attachments, isMeta, compaction summaries, thinking, other system entries and a subagent', () => {
  const all = [...entries('sdk'), ...entries('cleared')]
  const none = (pick: (entry: TranscriptEntry) => boolean, what: string): void => {
    const picked = all.filter(pick)
    assert.ok(picked.length > 0, `the fixtures hold ${what}`)
    for (const entry of picked) assert.deepEqual(translate(entry, 'p'), [], what)
  }
  none((entry) => entry['uuid'] === undefined, 'entries without uuid')
  none((entry) => entry['type'] === 'attachment', 'attachments')
  none((entry) => entry['isMeta'] === true, 'isMeta entries')
  none((entry) => entry['isCompactSummary'] === true, 'the compaction summary')
  none((entry) => JSON.stringify(entry['message'] ?? '').includes('"type":"thinking"'), 'thinking blocks')
  none((entry) => entry['type'] === 'system' && entry['subtype'] !== 'compact_boundary', 'other system entries')
  const typed = opener('terminal', 'human')
  assert.equal(translate(typed, 'p').length, 1)
  assert.deepEqual(translate({ ...typed, isSidechain: true }, 'p'), [], "a subagent's entry")
})

/** A user entry as Claude Code 2.1.358 writes it for a slash command the mod ran, with `more` of its fields. */
function commandEntry(uuid: string, content: string, more: TranscriptEntry = {}): TranscriptEntry {
  const origin = { kind: 'plugin', name: MOD_NAME }
  return {
    type: 'user',
    uuid,
    promptId: 'p-effort',
    parentUuid: null,
    origin,
    message: { role: 'user', content },
    ...more,
  }
}

test('a command Claude Code ran by itself opens no turn, though the mod sent it: it and what it printed are told as such', () => {
  const typed =
    '<command-name>/effort</command-name>\n   <command-message>effort</command-message>\n   <command-args>medium</command-args>'
  const entries = [
    commandEntry('u-1', typed),
    commandEntry('u-2', '<local-command-stdout>Set effort level to medium</local-command-stdout>', {
      rowSource: 'local',
    }),
    commandEntry('u-3', '<local-command-stdout></local-command-stdout>', { rowSource: 'local' }),
  ]
  assert.deepEqual(
    entries.flatMap((entry) => translate(entry, 'p').map(({ kind, content }) => [kind, content])),
    [
      ['command', { text: '/effort medium', at: null }],
      ['command_output', { text: 'Set effort level to medium', at: null }],
    ],
  )
  assert.deepEqual(entries.map(opensTurn), [false, false, false])
})

test('a skill of a slash command opens a turn, whose input reads as it was typed', () => {
  const written =
    '<command-message>code-review</command-message>\n<command-name>/code-review</command-name>\n<command-args>https://x.test/1</command-args>'
  const [update] = translate(commandEntry('u-1', written, { turnOrigin: 'system' }), 'p')
  assert.deepEqual(
    [update?.kind, said(update, 'text'), said(update, 'source')],
    ['message_chunk', '/code-review https://x.test/1', 'feishu'],
  )
})

test('the terminal transcript reads as its two turns, the tool call between, in order', () => {
  const summary = updates('terminal').map((update) => {
    const content = update.content as { role?: string; source?: string; status?: string; name?: string }
    return [update.kind, content.source ?? content.role ?? content.status ?? content.name]
  })
  assert.deepEqual(summary, [
    ['message_chunk', 'feishu'],
    ['message_chunk', 'assistant'],
    ['turn_ended', undefined],
    ['message_chunk', 'terminal'],
    ['tool_call', 'Bash'],
    ['tool_call_update', 'completed'],
    ['message_chunk', 'assistant'],
    ['turn_ended', undefined],
  ])
  const [feishu, , , terminal, ...rest] = updates('terminal')
  assert.equal(updates('terminal')[1]?.promptId, feishu?.promptId, "the answer to the mod's prompt is in its turn")
  for (const update of rest) assert.equal(update.promptId, terminal?.promptId, 'the rest is in the typed turn')
  assert.notEqual(feishu?.promptId, terminal?.promptId)
})

test('parentUuid is handed over as it is, the forked one after /rewind included', () => {
  const rewound = updates('rewind')
  const original = updates('terminal')
  assert.equal(rewound.length, original.length)
  const index = original.findIndex((update) => (update.content as { source?: string }).source === 'terminal')
  assert.notEqual(said(original[index], 'parentUuid'), null)
  assert.equal(said(rewound[index], 'parentUuid'), null)
})

test('derived-from counts only via clear: /clear names the old session; subprocess and compact do not', () => {
  assert.equal(read('cleared').clearedFrom, '00000000-0000-4000-8000-000000000002')
  const derived = entries('sdk').filter((entry) => entry['type'] === 'derived-from')
  const vias = derived.flatMap((entry) => (entry['sessions'] as { via: string }[]).map((session) => session.via))
  assert.deepEqual([...new Set(vias)].sort(), ['compact', 'subprocess'])
  for (const entry of derived) assert.equal(clearedFrom(entry), undefined)
  assert.equal(read('sdk').clearedFrom, undefined)
  assert.equal(read('terminal').clearedFrom, undefined)
  assert.equal(clearedFrom(opener('terminal', 'human')), undefined, 'nor any other entry')
})

test('the index finds an entry by uuid, its position and turn, and hands over the updates after it', () => {
  const transcript = read('terminal')
  const all = entries('terminal')
  const positionOf = (uuid: string): number => all.findIndex((entry) => entry['uuid'] === uuid)
  const typed = opener('terminal', 'human')
  const uuid = field(typed, 'uuid')
  assert.deepEqual(transcript.find(uuid), { position: positionOf(uuid), promptId: typed['promptId'] })
  assert.equal(transcript.size, all.length)
  const after = transcript.after(uuid)
  assert.ok(after)
  assert.deepEqual(
    after.map((update) => update.kind),
    ['tool_call', 'tool_call_update', 'message_chunk', 'turn_ended'],
  )
  const answer = all.filter((entry) => entry['type'] === 'assistant').at(-1)
  assert.equal(field(answer, 'uuid'), after.at(-2)?.uuid, 'the last answer, before the end of its turn')
  assert.deepEqual(transcript.after(after.at(-1)?.uuid ?? ''), [], 'nothing after the last')
  const hook = first('terminal', (entry) => entry['type'] === 'attachment')
  const hookUuid = field(hook, 'uuid')
  assert.equal(transcript.find(hookUuid)?.position, positionOf(hookUuid), 'an attachment is on the index')
  assert.equal(transcript.find('no-such-uuid'), undefined)
  assert.equal(transcript.after('no-such-uuid'), undefined, 'not found is said')
})

test('a line that is not a JSON object is said, and not counted', () => {
  const transcript = new Transcript()
  assert.equal(transcript.addLine('{"type":"user","uuid":'), undefined)
  assert.equal(transcript.addLine('[1, 2]'), undefined)
  assert.equal(transcript.addLine('null'), undefined)
  assert.equal(transcript.size, 0)
  assert.deepEqual(transcript.addLine('{"type":"mode"}'), [])
  assert.equal(transcript.size, 1)
})

test('before any turn, an assistant entry has an empty promptId', () => {
  const answer = first('terminal', (entry) => entry['type'] === 'assistant')
  const transcript = new Transcript()
  const [update] = transcript.add(answer)
  assert.equal(update?.promptId, '')
})

test('a user entry that opens no turn keeps its own promptId, and does not move the turn of the assistant after it', () => {
  const transcript = read('sdk')
  const summary = first('sdk', (entry) => entry['isCompactSummary'] === true)
  assert.notEqual(summary['promptId'], secondSdkTurn(), '/compact writes a promptId no turn opened')
  assert.equal(transcript.find(field(summary, 'uuid'))?.promptId, summary['promptId'])
  const answer = first('sdk', (entry) => JSON.stringify(entry['message'] ?? '').includes('"text":"1 2 3 4 5"'))
  const [update] = transcript.add({ ...answer, uuid: 'after-the-compaction' })
  assert.equal(update?.promptId, secondSdkTurn())
})

test('a note Claude writes between two calls is handed over, by what the entry says of its thinking; other thinking is not', () => {
  const thinking = (thinkingDisplay: string | undefined, said: string): TranscriptEntry => ({
    type: 'assistant',
    uuid: 'u1',
    parentUuid: 'u0',
    ...(thinkingDisplay === undefined ? {} : { thinkingDisplay }),
    message: { content: [{ type: 'thinking', thinking: said }] },
  })
  assert.deepEqual(
    translate(thinking('updates', '看过了，接下来实测。\n\n'), 'p').map(({ kind, content }) => [kind, content]),
    [['progress_note', { text: '看过了，接下来实测。', parentUuid: 'u0', at: null }]],
  )
  assert.deepEqual(translate(thinking('updates', ''), 'p'), [], 'its own thinking, which comes empty')
  assert.deepEqual(translate(thinking('omitted', 'The user wants'), 'p'), [], 'another model gives its thinking whole')
  assert.deepEqual(translate(thinking(undefined, 'The user wants'), 'p'), [])
})

test('a field an entry or block lacks is handed over as null, an empty text as empty; a block that is no object shows nothing', () => {
  const at = { uuid: 'u1', promptId: 'p' }
  const assistant = (content: unknown[]): TranscriptEntry =>
    ({ type: 'assistant', uuid: 'u1', message: { content } }) as TranscriptEntry
  const kinds = (entry: TranscriptEntry): unknown[] => translate(entry, 'p').map((update) => update.content)
  assert.deepEqual(kinds(assistant([{ type: 'text' }])), [
    { role: 'assistant', text: '', messageId: null, stopReason: null, parentUuid: null, at: null },
  ])
  assert.deepEqual(kinds(assistant([{ type: 'tool_use' }, 'not a block', { type: 'thinking', thinking: '' }])), [
    { toolUseId: null, name: null, input: null, look: { name: '', rest: '', tally: null }, parentUuid: null, at: null },
  ])
  assert.deepEqual(kinds({ type: 'user', ...at, message: { content: [{ type: 'tool_result' }] } }), [
    { toolUseId: null, status: 'completed', result: null, output: '', came: '', parentUuid: null, at: null },
  ])
  assert.deepEqual(kinds({ type: 'system', subtype: 'compact_boundary', uuid: 'u1' }), [
    { notice: 'compact', logicalParentUuid: null, at: null },
  ])
  assert.deepEqual(kinds({ type: 'user', ...at, turnOrigin: 'human', message: { content: [{ type: 'text' }] } }), [
    { role: 'user', text: '', source: 'terminal', parentUuid: null, sentAtMs: null, at: null },
  ])
  assert.deepEqual(kinds({ type: 'user', ...at, turnOrigin: 'human' }), [
    { role: 'user', text: '', source: 'terminal', parentUuid: null, sentAtMs: null, at: null },
  ])
})

test('a user entry whose content is text blocks reads as their text, one per line, images left out', () => {
  const entry = {
    type: 'user',
    uuid: 'u1',
    turnOrigin: 'human',
    message: { content: [{ type: 'text', text: 'one' }, { type: 'image' }, { type: 'text', text: 'two' }] },
  } as TranscriptEntry
  assert.equal(userText(entry), 'one\ntwo')
})

test('once its index is let go, a transcript keeps reading turns and counting entries, but finds no entry and hands over nothing after one', () => {
  const transcript = read('terminal')
  const all = entries('terminal')
  const uuid = field(opener('terminal', 'human'), 'uuid')
  transcript.letGoIndex()
  assert.equal(transcript.find(uuid), undefined)
  assert.equal(transcript.after(uuid), undefined)
  const typed = { ...opener('terminal', 'human'), uuid: 'u-later', promptId: 'p-later' }
  transcript.add(typed)
  const answer = transcript.add({
    type: 'assistant',
    uuid: 'a-later',
    message: { content: [{ type: 'text', text: 'ok' }] },
  })
  assert.equal(answer[0]?.promptId, 'p-later', 'the turn is still followed')
  assert.equal(transcript.size, all.length + 2)
  assert.equal(transcript.find('u-later'), undefined, 'nothing is indexed any more')
})

test('a field an entry or block has is handed over as it is, an empty string, 0 or false included: only one it lacks is null', () => {
  const at = { uuid: 'u1', promptId: 'p', parentUuid: '', at: null }
  const kinds = (entry: TranscriptEntry): unknown[] => translate(entry, 'p').map((update) => update.content)
  const message = {
    id: '',
    content: [
      { type: 'text', text: '' },
      { type: 'tool_use', id: '', name: '', input: 0 },
    ],
  }
  assert.deepEqual(kinds({ type: 'assistant', ...at, message }), [
    { role: 'assistant', text: '', messageId: '', stopReason: null, parentUuid: '', at: null },
    { toolUseId: '', name: '', input: 0, look: { name: '', rest: '', tally: null }, parentUuid: '', at: null },
  ])
  const result = {
    type: 'user',
    ...at,
    toolUseResult: '',
    message: { content: [{ type: 'tool_result', tool_use_id: '' }] },
  }
  assert.deepEqual(kinds(result), [
    { toolUseId: '', status: 'completed', result: '', output: '', came: '', parentUuid: '', at: null },
  ])
  assert.deepEqual(kinds({ type: 'system', subtype: 'compact_boundary', uuid: 'u1', logicalParentUuid: false }), [
    { notice: 'compact', logicalParentUuid: false, at: null },
  ])
  assert.deepEqual(kinds({ type: 'user', ...at, turnOrigin: 'human', sentAtMs: 0 }), [
    { role: 'user', text: '', source: 'terminal', parentUuid: '', sentAtMs: 0, at: null },
  ])
})

test('an isMeta entry and a compaction summary hand nothing over and open no turn, even with a turnOrigin or a tool result', () => {
  const transcript = new Transcript()
  transcript.add({ type: 'user', uuid: 'u1', promptId: 'p1', turnOrigin: 'human', message: { content: 'go' } })
  const said = { turnOrigin: 'human', message: { content: [{ type: 'text', text: 'note' }, { type: 'tool_result' }] } }
  for (const note of [{ isMeta: true }, { isCompactSummary: true }]) {
    const entry = { type: 'user', uuid: 'u2', promptId: 'p2', ...said, ...note }
    assert.deepEqual(translate(entry, 'p'), [], JSON.stringify(note))
    transcript.add(entry)
    const [answer] = transcript.add({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text' }] } })
    assert.equal(answer?.promptId, 'p1', `${JSON.stringify(note)} opens no turn`)
  }
})

test('what Claude Code put in itself opens a turn when its turnOrigin says that nobody typed it', () => {
  const transcript = new Transcript()
  for (const turnOrigin of ['scheduled', 'peer']) {
    const entry = { type: 'user', uuid: turnOrigin, promptId: turnOrigin, isMeta: true, turnOrigin }
    const [opened] = transcript.add({ ...entry, message: { content: 'go' } })
    assert.equal(opened?.kind, 'message_chunk')
    const [answer] = transcript.add({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text' }] } })
    assert.equal(answer?.promptId, turnOrigin)
  }
})

test('the words Claude Code writes where a turn was given no answer are not shown; an error it writes so is', () => {
  const written = (text: string, model: string): TranscriptEntry => ({
    type: 'assistant',
    uuid: 'a',
    message: { model, content: [{ type: 'text', text }] },
  })
  assert.deepEqual(translate(written('No response requested.', '<synthetic>'), 'p'), [])
  assert.equal(translate(written('No response requested.', 'claude'), 'p').length, 1)
  assert.equal(translate(written('API Error: 529', '<synthetic>'), 'p').length, 1)
})

test("a subagent's entry and one without uuid open no turn, whatever they carry", () => {
  const transcript = new Transcript()
  transcript.add({ type: 'user', uuid: 'u1', promptId: 'p1', turnOrigin: 'human', message: { content: 'go' } })
  const typed = { type: 'user', promptId: 'p2', turnOrigin: 'human', message: { content: 'go' } }
  for (const outside of [{ uuid: 'u2', isSidechain: true }, {}]) {
    transcript.add({ ...typed, ...outside })
    const [answer] = transcript.add({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text' }] } })
    assert.equal(answer?.promptId, 'p1', JSON.stringify(outside))
  }
})

test('only a derived-from entry with a list of sessions names the session it was cleared from', () => {
  const sessions = [{ type: 'claude_code_session', id: 's-old', via: 'clear' }]
  assert.equal(clearedFrom({ type: 'derived-from', sessions }), 's-old')
  assert.equal(clearedFrom({ type: 'user', uuid: 'u1', sessions }), undefined, 'another entry with the field')
  assert.equal(clearedFrom({ type: 'derived-from' }), undefined, 'no sessions')
  assert.equal(clearedFrom({ type: 'derived-from', sessions: { via: 'clear', id: 's-old' } }), undefined, 'not a list')
})

test('a result says what came of its call, whose entry is before it, unless the call failed', () => {
  const transcript = new Transcript()
  const call = (id: string): TranscriptEntry => ({
    type: 'assistant',
    uuid: `a-${id}`,
    cwd: '/work',
    message: {
      content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: '/work/b.txt', content: 'x\n' } }],
    },
  })
  const result = (id: string, failed = false): TranscriptEntry => ({
    type: 'user',
    uuid: `u-${id}`,
    toolUseResult: { type: 'create' },
    message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed }] },
  })
  transcript.add({ type: 'user', uuid: 'u0', promptId: 'p', turnOrigin: 'human', message: { content: 'x' } })
  for (const id of ['1', '2']) transcript.add(call(id))
  assert.equal(said(transcript.add(result('1'))[0], 'came'), 'Wrote 1 line to b.txt')
  assert.equal(said(transcript.add(result('2', true))[0], 'came'), '', 'its output says why')
  assert.equal(said(transcript.add(result('unknown'))[0], 'came'), '')
})

test('the advisor asked is a tool_call with its model, and its answer, which nobody is shown, says only that it came', () => {
  const block = (own: Record<string, unknown>): TranscriptEntry =>
    ({ type: 'assistant', uuid: 'a', advisorModel: 'claude-opus-5-6', message: { content: [own] } }) as TranscriptEntry
  const asked = translate(block({ type: 'server_tool_use', id: 's', name: 'advisor', input: {} }), 'p')
  const answered = (type: string): unknown[] => {
    const own = { type: 'advisor_tool_result', tool_use_id: 's', content: { type, text: 'SECRET' } }
    return translate(block(own), 'p').map(({ kind, content }) => [kind, content])
  }
  assert.equal(asked[0]?.kind, 'tool_call')
  assert.deepEqual(said(asked[0], 'look'), { name: 'Advising', rest: ' using Opus 5.6', tally: null })
  const update = (status: string, came: string): unknown[] => [
    ['tool_call_update', { toolUseId: 's', status, result: null, output: '', came, parentUuid: null, at: null }],
  ]
  assert.deepEqual(answered('advisor_redacted_result'), update('completed', 'Advisor has reviewed the conversation'))
  assert.deepEqual(answered('advisor_tool_result_error'), update('failed', 'Advisor unavailable'))
  assert.deepEqual(translate(block({ type: 'server_tool_use', id: 's', name: 'web_search' }), 'p'), [])
})

test('an advisor the conversation goes on without is a call that failed, in the turn that asked, with nothing to say', () => {
  const said = (id: string, block: Record<string, Json>, more = {}): TranscriptEntry => ({
    type: 'assistant',
    uuid: `a-${id}`,
    message: { id, content: [block] },
    ...more,
  })
  const asks = (id: string, call: string): TranscriptEntry =>
    said(id, { type: 'server_tool_use', id: call, name: 'advisor', input: {} })
  const answer = { type: 'advisor_tool_result', content: { type: 'advisor_redacted_result' } }
  const opens = (promptId: string): TranscriptEntry => ({
    type: 'user',
    uuid: promptId,
    promptId,
    turnOrigin: 'human',
    message: { content: 'x' },
  })
  const transcript = new Transcript()
  const failures = (entry: TranscriptEntry): unknown[] =>
    transcript.add(entry).flatMap(({ kind, promptId, content }) => {
      const { toolUseId, status, came } = content as Record<string, Json>
      return kind === 'tool_call_update' && status === 'failed' ? [[promptId, toolUseId, came]] : []
    })
  assert.deepEqual(failures(opens('p-1')), [])
  assert.deepEqual(failures(asks('m-1', 's-1')), [])
  assert.deepEqual(
    failures(said('m-1', { type: 'tool_use', id: 't-1', name: 'Bash', input: {} })),
    [],
    'its own message',
  )
  assert.deepEqual(failures({ type: 'system', uuid: 'n', subtype: 'informational' }), [])
  assert.deepEqual(failures(said('m-9', { type: 'text', text: 'x' }, { isSidechain: true })), [], 'a subagent’s')
  const result = { type: 'user', uuid: 'r', message: { content: [{ type: 'tool_result', tool_use_id: 't-1' }] } }
  assert.deepEqual(failures(result), [['p-1', 's-1', null]])
  assert.deepEqual(failures(asks('m-2', 's-2')), [], 'said once')
  assert.deepEqual(failures(said('m-2', { ...answer, tool_use_id: 's-2' })), [])
  assert.deepEqual(failures(asks('m-3', 's-3')), [], 'the one before was answered')
  assert.deepEqual(failures(asks('m-4', 's-4')), [['p-1', 's-3', null]], 'another message of Claude’s')
  assert.deepEqual(failures(opens('p-2')), [['p-1', 's-4', null]], 'the turn that asked, not the one that opens')
})

test('background tasks that ended: what the terminal says of each, and whether one went wrong', () => {
  const task = (summary: string, status: string, usage = ''): string =>
    `<task-notification>\n<status>${status}</status>\n<summary>${summary}</summary>\n${usage}</task-notification>`
  const usage = '<usage><duration_ms>65000</duration_ms></usage>\n'
  const prompt = `${task('Agent "a" finished', 'completed', usage)}\n${task('Background command "b" failed', 'failed')}`
  const entry = { type: 'attachment', uuid: 'u', attachment: { commandMode: 'task-notification', prompt } }
  assert.deepEqual(
    translate(entry, 'p').map(({ kind, content }) => [kind, content]),
    [['event', { text: 'Agent "a" finished · 1m 5s\nBackground command "b" failed', failed: true, at: null }]],
  )
  assert.deepEqual(translate({ ...entry, attachment: { commandMode: 'prompt', prompt: 'x' } }, 'p'), [])
  const event = (told: string): unknown =>
    translate({ ...entry, attachment: { commandMode: 'task-notification', prompt: told } }, 'p')[0]?.content
  const monitor =
    '<task-notification>\n<summary>Monitor event: "tests"</summary>\n<event>x</event>\n</task-notification>'
  assert.deepEqual(event(monitor), { text: 'Monitor event: "tests"', failed: false, at: null }, 'nothing went wrong')
  const quoting = task('Agent "a" finished', 'completed', `<result>it said ${prompt}</result>\n${usage}`)
  assert.deepEqual(event(quoting), { text: 'Agent "a" finished · 1m 5s', failed: false, at: null }, 'a note it quotes')
  const answered = `<result>done</result>\n${usage}`
  const both = `${task('Agent "a" finished', 'completed', answered)}\n${task('Agent "b" failed', 'failed', answered)}`
  assert.deepEqual(event(both), {
    text: 'Agent "a" finished · 1m 5s\nAgent "b" failed · 1m 5s',
    failed: true,
    at: null,
  })
  for (const status of ['killed', 'stopped'])
    assert.equal((event(task('b', status)) as { failed: boolean }).failed, true, status)
  assert.deepEqual(translate({ ...entry, attachment: { commandMode: 'task-notification', prompt: 'x' } }, 'p'), [])
})
