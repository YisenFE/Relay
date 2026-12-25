import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  askPath,
  type Activity,
  askResponse,
  commandResult,
  donePath,
  eventsRequest,
  helloResponse,
  leavePath,
  parse,
  pollPath,
  pollRequest,
  pollResponse,
  ProtocolError,
  type Registration,
  registration,
  registrationResponse,
  eventsResponse,
  sessionRoute,
  settledPath,
  startPath,
  startResponse,
  refusedFromFeishu,
  movesSession,
} from '../src/protocol.ts'

const REGISTRATION: Registration = {
  sessionId: 's-1',
  instanceId: 'i-1',
  usedAt: 1_700_000_000_000,
  useSeq: 3,
  fresh: true,
  observedAt: 1_699_999_999_000,
  loadSeq: 1_700_000_000_500,
  transcriptPath: '/u/.claude/projects/p/s-1.jsonl',
  cwd: '/work',
  pid: 4242,
  launch: { kind: 'background', jobId: '1a2b3c4d' },
  configDir: '/u/.claude',
  configDirEnv: null,
  claudeVersion: '2.1.337',
  modVersion: '0.0.0',
  activity: { status: 'waiting', waitingFor: 'input needed' },
  turn: { turnId: 't-1', promptId: 'p-1' },
  seq: 7,
  unfinished: [
    { phase: 'confirming', id: 'c-0' },
    { phase: 'running', id: 'c-1' },
    { phase: 'finished', id: 'c-2', result: { outcome: 'dropped', reason: 'a Stop stands' } },
  ],
}

function rejects(json: string, reader: Parameters<typeof parse>[0], where: RegExp): void {
  assert.throws(
    () => parse(reader, json),
    (error: unknown) => error instanceof ProtocolError && where.test(String(error)),
  )
}

test('a registration the mod writes is what the bridge reads', () => {
  assert.deepEqual(parse(registration, JSON.stringify(REGISTRATION)), REGISTRATION)
})

test('a field the shape does not name is dropped, so a newer peer may add fields', () => {
  const read = parse(helloResponse, JSON.stringify({ protocol: 1, bridgeVersion: '1.0.0', extra: true }))
  assert.deepEqual(read, { protocol: 1, bridgeVersion: '1.0.0' })
})

test('an optional field may be left out but not given the wrong type', () => {
  const { turn: _, observedAt: __, ...minimal } = REGISTRATION
  assert.deepEqual(parse(registration, JSON.stringify(minimal)), minimal)
  rejects(JSON.stringify({ ...minimal, observedAt: 'now' }), registration, /observedAt: expected an integer/)
})

test('a mismatch names where it is', () => {
  rejects(JSON.stringify({ ...REGISTRATION, pid: '4242' }), registration, /pid: expected an integer/)
  rejects(JSON.stringify({ ...REGISTRATION, fresh: 'yes' }), registration, /fresh: expected a boolean/)
  rejects(JSON.stringify({ ...REGISTRATION, useSeq: 1.5 }), registration, /useSeq: expected an integer/)
  rejects(JSON.stringify({ ...REGISTRATION, pid: 1.5 }), registration, /pid: expected an integer/)
  rejects(JSON.stringify({ ...REGISTRATION, configDirEnv: 3 }), registration, /configDirEnv: expected a string/)
  rejects(JSON.stringify({ ...REGISTRATION, launch: { kind: 'tty' } }), registration, /launch.kind: expected terminal/)
  rejects(JSON.stringify({ ...REGISTRATION, launch: { kind: 'background' } }), registration, /launch.jobId/)
  rejects(JSON.stringify({ ...REGISTRATION, unfinished: {} }), registration, /unfinished: expected an array/)
  rejects(JSON.stringify({ ...REGISTRATION, unfinished: [{ phase: 'running' }] }), registration, /unfinished\[0\].id/)
  rejects('[]', registration, /the message: expected an object/)
  rejects('null', registration, /the message: expected an object/)
  rejects('{', registration, /not JSON/)
})

test('a figure may be a fraction, and is a finite number', () => {
  const figures = {
    at: 1,
    model: 'm',
    version: '2.1.358',
    context: { window: 200_000 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 23.5 }],
    costUsd: 0.25,
    startedAt: 1,
  }
  const request = { instanceId: 'i', events: [{ seq: 1, kind: 'figures', figures }] }
  assert.deepEqual(parse(eventsRequest, JSON.stringify(request)), request)
  const wrong = { ...request, events: [{ seq: 1, kind: 'figures', figures: { ...figures, costUsd: null } }] }
  rejects(JSON.stringify(wrong), eventsRequest, /events\[0\].figures.costUsd: expected a number/)
})

test('only waiting says what it waits on', () => {
  const waiting: Activity = { status: 'waiting', waitingFor: 'permission prompt' }
  assert.deepEqual(
    parse(
      eventsRequest,
      JSON.stringify({ instanceId: 'i', events: [{ seq: 1, kind: 'activity', activity: waiting }] }),
    ),
    {
      instanceId: 'i',
      events: [{ seq: 1, kind: 'activity', activity: waiting }],
    },
  )
  rejects(
    JSON.stringify({
      instanceId: 'i',
      events: [{ seq: 1, kind: 'activity', activity: { status: 'waiting', waitingFor: 1 } }],
    }),
    eventsRequest,
    /events\[0\].activity.waitingFor: expected a string/,
  )
  assert.deepEqual(
    parse(
      eventsRequest,
      JSON.stringify({
        instanceId: 'i',
        events: [{ seq: 2, kind: 'activity', activity: { status: 'idle', waitingFor: 'x' } }],
      }),
    ).events,
    [{ seq: 2, kind: 'activity', activity: { status: 'idle' } }],
  )
  rejects(JSON.stringify({ instanceId: 'i', events: [{ kind: 'session.end', reason: 'clear' }] }), eventsRequest, /seq/)
  rejects(JSON.stringify({ instanceId: 'i', events: [{ kind: 'nope' }] }), eventsRequest, /events\[0\].kind/)
})

test('a poll reads each command alone, so one it cannot read holds up nothing', () => {
  const body = {
    kind: 'holder',
    takeover: true,
    commands: [
      { kind: 'submit', id: 'c-1', text: 'hello' },
      { kind: 'teleport', id: 'c-2' },
      { kind: 'abort', turnId: 't' },
      'junk',
      { kind: 'status', text: '飞书：已接管' },
      null,
      { kind: 'teleport', id: 5 },
      { kind: 'teleport', id: '' },
    ],
  }
  assert.deepEqual(parse(pollResponse, JSON.stringify(body)), {
    kind: 'holder',
    takeover: true,
    commands: [
      { ok: true, command: { kind: 'submit', id: 'c-1', text: 'hello' } },
      { ok: false, id: 'c-2', reason: 'commands[1].kind: expected submit | slash | abort' },
      { ok: false, id: undefined, reason: 'commands[2].id: expected a string' },
      { ok: false, id: undefined, reason: 'commands[3]: expected an object' },
      { ok: false, id: undefined, reason: 'commands[4].kind: expected submit | slash | abort' },
      { ok: false, id: undefined, reason: 'commands[5]: expected an object' },
      { ok: false, id: undefined, reason: 'commands[6].kind: expected submit | slash | abort' },
      { ok: false, id: undefined, reason: 'commands[7].kind: expected submit | slash | abort' },
    ],
  })
  const answers = (value: unknown): string => JSON.stringify({ kind: 'answers', answers: value })
  assert.deepEqual(parse(askResponse, answers({ 'Which?': 'A, B' })), {
    kind: 'answers',
    answers: { 'Which?': 'A, B' },
  })
  rejects(answers({ a: 1 }), askResponse, /answers.a: expected a string/)
  rejects(answers([]), askResponse, /answers: expected an object/)
})

test('the poll answers that list no commands, and what a poll says it is', () => {
  assert.deepEqual(parse(pollResponse, '{"kind":"register"}'), { kind: 'register' })
  assert.deepEqual(parse(pollResponse, '{"kind":"replaced"}'), { kind: 'replaced' })
  assert.deepEqual(parse(pollResponse, '{"kind":"standby"}'), { kind: 'standby' })
  assert.deepEqual(parse(pollResponse, '{"kind":"standby","holderPid":4242,"takeover":true}'), {
    kind: 'standby',
    holderPid: 4242,
    takeover: true,
  })
  rejects('{"kind":"standby","holderPid":"4242"}', pollResponse, /holderPid: expected an integer/)
  rejects('{"kind":"holder","takeover":true}', pollResponse, /commands: expected an array/)
  rejects('{"kind":"holder","commands":[]}', pollResponse, /takeover: expected a boolean/)
  const request = { instanceId: 'i', role: 'standby', takeover: false, held: [], running: [] }
  assert.deepEqual(parse(pollRequest, JSON.stringify(request)), request)
  rejects(JSON.stringify({ ...request, role: 'owner' }), pollRequest, /role: expected holder \| standby/)
})

test('a registration is answered holder, standby or replaced; an events request says what use it adopted', () => {
  assert.deepEqual(parse(registrationResponse, '{"kind":"holder","takeover":false,"usedAt":5}'), {
    kind: 'holder',
    takeover: false,
    usedAt: 5,
  })
  assert.deepEqual(parse(registrationResponse, '{"kind":"standby","usedAt":5}'), { kind: 'standby', usedAt: 5 })
  assert.deepEqual(parse(registrationResponse, '{"kind":"replaced"}'), { kind: 'replaced' })
  rejects('{"kind":"holder","takeover":false}', registrationResponse, /usedAt: expected an integer/)
  assert.deepEqual(parse(eventsResponse, '{}'), {})
  assert.deepEqual(parse(eventsResponse, '{"used":{"useSeq":2,"usedAt":9}}'), { used: { useSeq: 2, usedAt: 9 } })
  rejects('{"used":{"useSeq":2}}', eventsResponse, /used.usedAt: expected an integer/)
})

test('a kind names one of the variants, by its own name', () => {
  rejects('{"kind":"toString"}', pollResponse, /kind: expected holder \| standby \| register \| replaced/)
  rejects('{"kind":1}', pollResponse, /kind: expected holder \| standby \| register \| replaced/)
  rejects('{}', pollResponse, /kind: expected holder \| standby \| register \| replaced/)
})

test('start answers execute or void, nothing else', () => {
  assert.deepEqual(parse(startResponse, '{"decision":"void"}'), { decision: 'void' })
  rejects('{"decision":"maybe"}', startResponse, /decision: expected execute \| void/)
})

test('every result reads back as written', () => {
  const results = [
    { outcome: 'accepted' },
    { outcome: 'dropped', reason: 'r' },
    { outcome: 'ran', text: 'done' },
    { outcome: 'ran' },
    { outcome: 'aborted' },
    { outcome: 'stale' },
    { outcome: 'unsupported', reason: 'r' },
    { outcome: 'failed', error: 'e' },
  ]
  for (const result of results) assert.deepEqual(parse(commandResult, JSON.stringify(result)), result)
  rejects('{"outcome":"dropped"}', commandResult, /reason: expected a string/)
})

test('ids are escaped into the paths', () => {
  assert.equal(pollPath('a/b'), '/sessions/a%2Fb/poll')
  assert.equal(leavePath('a/b'), '/sessions/a%2Fb/leave')
  assert.equal(startPath('s', 'k:1#2'), '/sessions/s/commands/k%3A1%232/start')
  assert.equal(donePath('s', 'c'), '/sessions/s/commands/c/done')
  assert.deepEqual(sessionRoute(askPath('s/1', 'q 1')), { endpoint: 'ask', sessionId: 's/1', questionId: 'q 1' })
  assert.deepEqual(sessionRoute(settledPath('s', 'q')), { endpoint: 'settled', sessionId: 's', questionId: 'q' })
})

test('rule 9: the aliases of /resume are refused too, whatever their case and spaces; those of /clear run', () => {
  const refused = refusedFromFeishu
  assert.deepEqual(
    [refused('continue', 's-9'), refused('continue', ''), refused(' Continue ', ''), refused('RESUME', 's-9')],
    [true, true, true, true],
  )
  assert.equal(refused(' Model ', ''), true, 'a dialog command named loosely is still one')
  assert.deepEqual(
    [refused('reset', ''), refused('new', ''), refused('clear', ''), refused('branch', '')],
    [false, false, false, false],
  )
})

test('rule 9: /clear, its aliases reset and new, and /branch move the process to another session, compared as rule 9 compares', () => {
  assert.deepEqual(
    ['clear', 'reset', 'new', 'branch'].map((name) => movesSession(name)),
    [true, true, true, true],
  )
  assert.equal(movesSession(' clear '), true, 'the spaces around the name are not part of it')
  assert.deepEqual(
    [movesSession('Clear'), movesSession('BRANCH')],
    [true, true],
    "in lower case it is on the list; whether to refuse the wrong case is the classification's",
  )
  assert.deepEqual(
    [movesSession('fork'), movesSession('resume'), movesSession('continue'), movesSession('model'), movesSession('')],
    [false, false, false, false, false],
    '/fork copies the conversation and stays; /resume is refused, not moved',
  )
})
