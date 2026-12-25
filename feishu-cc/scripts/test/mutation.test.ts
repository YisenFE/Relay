import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseEdn } from '../src/edn.ts'
import { noMigration, type EntryDirective, type WorkspaceMigration } from '../src/migration.ts'
import type { Command, Outcome, Run } from '../src/mutants.ts'
import {
  identify,
  judgeMutations,
  killedListed,
  parseMutationBaseline,
  planSecondLook,
  readMutations,
  readSecondLook,
  serializeMutationBaseline,
  siteId,
  unknownEntries,
  type MutationEntry,
  type Site,
  type SiteOutcome,
} from '../src/mutation.ts'
import type { Mutation } from '../src/survivor.ts'
import { fixtureEdn } from './fixture.ts'

// mutator's snapshots of the sample: isAdult's `>=` survives, unused is uncovered, everything else is killed.
const SNAPSHOTS = [readMutations(fixtureEdn('sample.edn')), readMutations(fixtureEdn('sample.Counter.edn'))]
const SOURCE = readFileSync(new URL('../fixtures/sample/src/sample.ts', import.meta.url))
const read = (file: string): Buffer | undefined => (file === 'src/sample.ts' ? SOURCE : undefined)
const SITES = identify(SNAPSHOTS, read).sites
const ISADULT: Mutation = {
  file: 'src/sample.ts',
  function: 'isAdult',
  from: '>=',
  to: '>',
  line: 'return age >= 18',
  nth: 1,
}
const UNCOVERED = SNAPSHOTS.flatMap((s) => s.uncovered)
const survivors = (sites: readonly Site[]): Mutation[] => sites.filter((s) => s.survived)
const baseline = (entries: MutationEntry[]) => ({ survivors: entries })

test('every site mutator ran reads back named by its place: function, mutation, line text and number', () => {
  assert.equal(SITES.length, SNAPSHOTS.flatMap((s) => s.outcomes).length)
  const isAdult = SITES.find((s) => s.function === 'isAdult')
  assert.ok(isAdult)
  assert.deepEqual(
    {
      file: isAdult.file,
      function: isAdult.function,
      from: isAdult.from,
      to: isAdult.to,
      line: isAdult.line,
      nth: isAdult.nth,
      survived: isAdult.survived,
    },
    { ...ISADULT, survived: true },
  )
  assert.ok(SITES.some((s) => s.function === 'Counter.next'))
  assert.deepEqual(UNCOVERED, [{ file: 'src/sample.ts', form: 'defn/unused', sites: 1 }])
})

test('equal sites on one line are numbered left to right, whatever order mutator lists them in', () => {
  const source = Buffer.from('export function f(a?: number, b?: number) {\n  return a ?? b ?? 0\n}\n')
  const site = (start: number): SiteOutcome => ({
    file: 'src/f.ts',
    namespace: 'f',
    form: 'defn/f',
    start,
    end: start + 2,
    from: '??',
    to: '||',
    survived: start === source.indexOf('??'),
  })
  const first = source.indexOf('??')
  const second = source.indexOf('??', first + 1)
  const { sites } = identify([{ outcomes: [site(second), site(first)], uncovered: [] }], () => source)
  assert.deepEqual(
    sites.map((s) => [s.start, s.nth, s.survived]),
    [
      [first, 1, true],
      [second, 2, false],
    ],
  )
})

test('a site whose bytes are not where mutator read them cannot be named', () => {
  const moved = Buffer.concat([Buffer.from('// a new first line\n'), SOURCE])
  const { sites, problems } = identify(SNAPSHOTS, (file) => (file === 'src/sample.ts' ? moved : undefined))
  assert.equal(sites.length, 0)
  assert.match(problems[0] ?? '', /^src\/sample\.ts > -> >= at byte \d+: the source changed since mutator read it$/)
})

test('survivors and uncovered sites fail when there is no baseline; an entry excuses its survivor', () => {
  assert.deepEqual(
    judgeMutations({ survivors: survivors(SITES), killed: [], uncovered: UNCOVERED }, baseline([]), noMigration())
      .worse,
    [
      'survived: src/sample.ts isAdult >= -> > in `return age >= 18`',
      'uncovered: src/sample.ts defn/unused, 1 site(s)',
    ],
  )
  const excused = judgeMutations(
    { survivors: survivors(SITES), killed: [], uncovered: [] },
    baseline([{ ...ISADULT, class: 'gap', catalog: ['K-1'], note: 'probe UB1' }]),
    noMigration(),
  )
  assert.deepEqual(excused, {
    worse: [],
    stale: [],
    tightened: { survivors: [{ ...ISADULT, class: 'gap', catalog: ['K-1'], note: 'probe UB1' }] },
    migrated: [],
  })
})

const SAYS = 'm.json survivors[0]'
const NAMED = 'src/a.ts Runtime.explain ?? -> ||'
const at = (line: string, nth = 1): Mutation => ({
  file: 'src/a.ts',
  function: 'Runtime.explain',
  from: '??',
  to: '||',
  line,
  nth,
})

test('entries of one function are not interchangeable: killing one while another appears is stale plus worse', () => {
  const recorded = baseline([at('return a ?? b'), at('return c ?? d')])
  const swapped = judgeMutations(
    { survivors: [at('return a ?? b'), at('const e = f ?? g')], killed: [at('return c ?? d')], uncovered: [] },
    recorded,
    noMigration(),
  )
  assert.deepEqual(swapped.worse, ['survived: src/a.ts Runtime.explain ?? -> || in `const e = f ?? g`'])
  assert.deepEqual(swapped.stale, [
    'src/a.ts Runtime.explain ?? -> || in `return c ?? d`: killed now, drop it from the baseline',
  ])
  const sameLine = judgeMutations(
    { survivors: [at('x ?? y ?? z', 2)], killed: [], uncovered: [] },
    baseline([at('x ?? y ?? z', 1)]),
    noMigration(),
  )
  assert.deepEqual([sameLine.worse.length, sameLine.stale.length], [1, 1])
})

test('a stale entry says whether its mutant is killed now or no mutant has its name any more', () => {
  const recorded = baseline([at('return a ?? b'), at('return c ?? d'), at('x ?? y ?? z', 2)])
  // `a ?? b` is killed; the line of `c ?? d` is gone; of the two on one line only the first is left, and it is killed.
  const verdict = judgeMutations(
    { survivors: [], killed: [at('return a ?? b'), at('x ?? y ?? z', 1)], uncovered: [] },
    recorded,
    noMigration(),
  )
  assert.deepEqual(verdict.stale, [
    `${NAMED} in \`return a ?? b\`: killed now, drop it from the baseline`,
    `${NAMED} in \`return c ?? d\`: gone, no mutant of this run has this name (its code was removed or changed); drop it from the baseline`,
    `${NAMED} (#2) in \`x ?? y ?? z\`: gone, no mutant of this run has this name (its code was removed or changed); drop it from the baseline`,
  ])
})

test('a migration pairs an entry with the same mutation where its function went, keeping its class; adopt records the rest', () => {
  const migration: WorkspaceMigration = {
    moves: [
      {
        from: { file: 'src/a.ts', function: 'Runtime.explain' },
        to: [{ file: 'src/explain.ts', function: 'explain' }],
      },
    ],
    adopt: false,
    survivors: [],
  }
  const moved = { ...at('return a ?? b'), file: 'src/explain.ts', function: 'explain', line: 'return a ?? fallback' }
  const verdict = judgeMutations(
    { survivors: [moved], killed: [], uncovered: [] },
    baseline([{ ...at('return a ?? b'), class: 'equivalent' }]),
    migration,
  )
  assert.deepEqual(verdict.worse, [])
  assert.deepEqual(verdict.tightened.survivors, [{ ...moved, class: 'equivalent' }])
  assert.deepEqual(verdict.migrated, [
    'src/a.ts Runtime.explain ?? -> || in `return a ?? b` -> src/explain.ts explain ?? -> || in `return a ?? fallback`',
  ])
  const otherMutation = judgeMutations(
    { survivors: [{ ...moved, to: '&&', from: '||' }], killed: [], uncovered: [] },
    baseline([at('return a ?? b')]),
    migration,
  )
  assert.equal(otherMutation.worse.length, 1)
  const adopted = judgeMutations({ survivors: [moved], killed: [], uncovered: UNCOVERED }, baseline([]), {
    ...noMigration(),
    adopt: true,
  })
  assert.deepEqual(adopted.worse, ['uncovered: src/sample.ts defn/unused, 1 site(s)'])
  assert.deepEqual(adopted.tightened.survivors, [moved])
})

const WITHIN: WorkspaceMigration = {
  moves: [
    {
      from: { file: 'src/a.ts', function: 'Runtime.explain' },
      to: [{ file: 'src/a.ts', function: 'Runtime.explain' }],
    },
  ],
  adopt: false,
  survivors: [],
}

test('a directive says which survivor an entry is now where the moves leave a choice, and the labels go with it', () => {
  // The first `??` of the line is deleted: the survivor left is the old second one, which by itself pairs with either.
  const first: MutationEntry = { ...at('x ?? y ?? z', 1), class: 'dead' }
  const second: MutationEntry = { ...at('x ?? y ?? z', 2), class: 'equivalent', catalog: ['K-2'] }
  const left = at('y ?? z')
  const unsaid = judgeMutations({ survivors: [left], killed: [], uncovered: [] }, baseline([first, second]), WITHIN)
  assert.deepEqual(unsaid.tightened.survivors, [{ ...left, class: 'dead' }])
  const said = judgeMutations({ survivors: [left], killed: [], uncovered: [] }, baseline([first, second]), {
    ...WITHIN,
    survivors: [{ where: SAYS, entry: at('x ?? y ?? z', 2), now: left, labels: {} }],
  })
  assert.deepEqual(said, {
    worse: [],
    stale: [
      `${NAMED} in \`x ?? y ?? z\`: gone, no mutant of this run has this name (its code was removed or changed); drop it from the baseline`,
    ],
    tightened: { survivors: [{ ...left, class: 'equivalent', catalog: ['K-2'] }] },
    migrated: [`${NAMED} (#2) in \`x ?? y ?? z\` -> ${NAMED} in \`y ?? z\` (${SAYS})`],
  })
  // The line keeps its text, so the survivor has the name of the other entry: what the directive says goes first.
  const renumbered = judgeMutations(
    { survivors: [at('x ?? y ?? z', 1)], killed: [], uncovered: [] },
    baseline([first, second]),
    {
      ...WITHIN,
      survivors: [{ where: SAYS, entry: at('x ?? y ?? z', 2), now: at('x ?? y ?? z', 1), labels: { note: 'was #2' } }],
    },
  )
  assert.deepEqual(renumbered.worse, [])
  assert.deepEqual(renumbered.tightened.survivors, [
    { ...at('x ?? y ?? z', 1), class: 'equivalent', catalog: ['K-2'], note: 'was #2' },
  ])
  assert.equal(renumbered.stale.length, 1)
  // The survivors and entries no directive names pair as before.
  const others = judgeMutations(
    { survivors: [left, at('return a ?? b')], killed: [], uncovered: [] },
    baseline([second, at('return a ?? b')]),
    {
      ...WITHIN,
      survivors: [{ where: SAYS, entry: at('x ?? y ?? z', 2), now: left, labels: {} }],
    },
  )
  assert.deepEqual([others.worse, others.stale, others.tightened.survivors.length], [[], [], 2])
})

test('a directive changes the labels of an entry and lists each change; null removes a label', () => {
  const entry: MutationEntry = { ...at('return a ?? b'), class: 'dead', catalog: ['K-1', 'K-2'] }
  const relabel = (labels: EntryDirective['labels']) =>
    judgeMutations({ survivors: [at('return a ?? b')], killed: [], uncovered: [] }, baseline([entry]), {
      ...noMigration(),
      survivors: [{ where: SAYS, entry: at('return a ?? b'), labels }],
    })
  const changed = relabel({ class: 'equivalent', catalog: ['K-2'], note: 'probe 7' })
  assert.deepEqual(changed.worse, [])
  assert.deepEqual(changed.tightened.survivors, [
    { ...at('return a ?? b'), class: 'equivalent', catalog: ['K-2'], note: 'probe 7' },
  ])
  assert.deepEqual(changed.migrated, [
    `relabelled: ${NAMED} in \`return a ?? b\`: class "dead" -> "equivalent"; catalog ["K-1","K-2"] -> ["K-2"]; note none -> "probe 7" (${SAYS})`,
  ])
  const removed = relabel({ class: null, catalog: null })
  assert.deepEqual(removed.tightened.survivors, [at('return a ?? b')])
  assert.deepEqual(removed.migrated, [
    `relabelled: ${NAMED} in \`return a ?? b\`: class "dead" -> none; catalog ["K-1","K-2"] -> none (${SAYS})`,
  ])
  // Labels as they already are change nothing, and nothing is listed.
  const same = relabel({ class: 'dead', catalog: ['K-1', 'K-2'], note: null })
  assert.deepEqual([same.tightened.survivors, same.migrated], [[entry], []])
})

test('a directive the baseline or the run does not bear out fails the rewrite, saying which', () => {
  const entry: MutationEntry = { ...at('return a ?? b'), class: 'dead' }
  const elsewhere = { ...at('return a ?? b'), file: 'src/b.ts', function: 'other' }
  const judge = (survivors: Mutation[], directive: Omit<EntryDirective, 'where'>) =>
    judgeMutations({ survivors: survivors, killed: [], uncovered: [] }, baseline([entry]), {
      ...WITHIN,
      survivors: [{ where: SAYS, ...directive }],
    })
  const unknown = { entry: at('return c ?? d'), labels: { class: 'gap' } } as const
  assert.deepEqual(judge([at('return a ?? b')], unknown).worse, [
    `${SAYS}.entry: quality/mutation-baseline.json has no entry ${NAMED} in \`return c ?? d\``,
  ])
  assert.deepEqual(unknownEntries(baseline([entry]), { ...WITHIN, survivors: [{ where: SAYS, ...unknown }] }), [
    `${SAYS}.entry: quality/mutation-baseline.json has no entry ${NAMED} in \`return c ?? d\``,
  ])
  assert.deepEqual(unknownEntries(baseline([entry]), WITHIN), [])
  const gone = judge([at('return a ?? b')], { entry, now: at('return a ?? c'), labels: {} })
  assert.deepEqual(gone.worse, [`${SAYS}.now: no survivor of this run is ${NAMED} in \`return a ?? c\``])
  // The entry and the survivor of a directive that fails pair as if it were not there.
  assert.deepEqual(gone.stale, [])
  const far = judge([elsewhere], { entry, now: elsewhere, labels: {} })
  assert.deepEqual(far.worse, [
    `${SAYS}: no move takes src/a.ts Runtime.explain to src/b.ts other, and an entry pairs only where moves say its code went`,
    'survived: src/b.ts other ?? -> || in `return a ?? b`',
  ])
  const killed = judge([], { entry, labels: { class: 'gap' } })
  assert.deepEqual(killed.worse, [
    `${SAYS}.entry: no survivor answers to ${NAMED} in \`return a ?? b\` now, so it leaves the baseline and has nothing to label`,
  ])
  assert.equal(killed.stale.length, 1)
})

test('a directive lists a new survivor with its class and reason; one that names no unexcused survivor fails', () => {
  const old: MutationEntry = { ...at('return a ?? b'), class: 'dead' }
  const fresh = at('return c ?? d')
  const labels = { class: 'equivalent', note: 'c is an array' } as const
  const admit = (survivors: Mutation[], name: Mutation) =>
    judgeMutations({ survivors: survivors, killed: [], uncovered: [] }, baseline([old]), {
      ...WITHIN,
      survivors: [{ where: SAYS, new: name, labels }],
    })
  assert.deepEqual(admit([at('return a ?? b'), fresh, at('return e ?? f')], fresh), {
    worse: [`survived: ${NAMED} in \`return e ?? f\``],
    stale: [],
    tightened: { survivors: [old, { ...fresh, ...labels }] },
    migrated: [
      `new: ${NAMED} in \`return c ?? d\`: class none -> "equivalent"; note none -> "c is an array" (${SAYS})`,
    ],
  })
  assert.deepEqual(admit([at('return a ?? b')], fresh).worse, [
    `${SAYS}.new: no survivor of this run is ${NAMED} in \`return c ?? d\``,
  ])
  // Killed: by then mutator and its recheck both killed it (killedListed), so the rewrite fails and says so.
  const killed = judgeMutations({ survivors: [], killed: [fresh], uncovered: [] }, baseline([]), {
    ...noMigration(),
    adopt: true,
    survivors: [{ where: SAYS, new: fresh, labels }],
  })
  assert.deepEqual(killed.worse, [
    `${SAYS}.new: ${NAMED} in \`return c ?? d\` is killed, by mutator and again in its recheck in a full copy: a test kills it, so it is no survivor`,
  ])
  assert.deepEqual(admit([at('return a ?? b')], at('return a ?? b')).worse, [
    `${SAYS}.new: ${NAMED} in \`return a ?? b\` is not new: an entry of the baseline excuses it`,
  ])
  // A survivor an entry pairs with through a move is not new either: the entry keeps its labels.
  const moved = admit([fresh], fresh)
  assert.deepEqual(moved.worse, [
    `${SAYS}.new: ${NAMED} in \`return c ?? d\` is not new: an entry of the baseline excuses it`,
  ])
  assert.deepEqual(moved.tightened.survivors, [{ ...fresh, class: 'dead' }])
})

test('the baseline round-trips sorted, writing nth only past 1; a class must be one of the five', () => {
  const entries: MutationEntry[] = [{ ...at('b', 2), class: 'dead', catalog: ['K-2'], note: 'probe' }, at('a')]
  const text = serializeMutationBaseline(baseline(entries)) ?? ''
  assert.deepEqual(parseMutationBaseline(text).survivors, [entries[1], entries[0]])
  assert.equal((text.match(/"nth"/g) ?? []).length, 1)
  assert.equal(serializeMutationBaseline(baseline([])), undefined)
  const { nth: _, ...written } = at('a')
  assert.throws(
    () => parseMutationBaseline(JSON.stringify({ survivors: [{ ...written, class: 'fine' }] })),
    /class: must be one of equivalent, defensive, dead, unspecified, gap/,
  )
  assert.throws(
    () => parseMutationBaseline(JSON.stringify({ survivors: [{ ...written, nth: 1 }] })),
    /nth: must be an integer of at least 2/,
  )
  assert.throws(
    () => parseMutationBaseline(JSON.stringify({ survivors: [{ ...written, namespace: 'x' }] })),
    /"namespace": not a key/,
  )
  // A label is there or it is not: only a migration says null, to remove one.
  assert.throws(
    () => parseMutationBaseline(JSON.stringify({ survivors: [{ ...written, note: null }] })),
    /survivors\[0\]\.note: must not be null: leave the key out/,
  )
  assert.throws(
    () => parseMutationBaseline(JSON.stringify({ survivors: [{ ...written, catalog: [] }] })),
    /survivors\[0\]\.catalog: must name at least one catalog mutant/,
  )
  assert.throws(() => readMutations(parseEdn('{:outcomes {"[1]" :killed} :forms []}')), /snapshot outcomes\[0\]/)
  const snapshot = (key: unknown[]): string => `{:outcomes {${JSON.stringify(JSON.stringify(key))} :killed} :forms []}`
  const atStart = readMutations(parseEdn(snapshot(['src/a.ts', 'a', 'defn/f', 0, 0, '', 'x'])))
  assert.deepEqual([atStart.outcomes[0]?.start, atStart.outcomes[0]?.end], [0, 0])
  assert.throws(
    () => readMutations(parseEdn(snapshot([1, 'a', 'defn/f', 0, 0, '', 'x']))),
    /outcomes\[0\]\[0\]: must be a string/,
  )
  assert.throws(
    () => readMutations(parseEdn(snapshot(['a', 1, 'defn/f', 0, 0, '', 'x']))),
    /outcomes\[0\]\[1\]: must be a string/,
  )
})

const RUN: Command = { argv: ['node', '--test', 'test/a.test.ts'], timeoutMs: 1000, events: '.e' }
const CONFIRM: Command = {
  argv: ['node', '--test', 'test/a.test.ts', 'test/types.test.ts'],
  timeoutMs: 1000,
  events: '.e',
}
const TYPES: Command = { argv: ['node', '--test', 'test/types.test.ts'], timeoutMs: 1000, events: '.e' }
const COMMANDS = { run: RUN, runFiles: ['test/a.test.ts'], confirm: TYPES, recheck: CONFIRM, canaries: 2 }
function found(site: Site | undefined): Site {
  assert.ok(site)
  return site
}
const SURVIVOR = found(SITES.find((s) => s.survived))
const KILLED = found(SITES.find((s) => s.function === 'sumOdd'))
const failed = (...failing: string[]): Run => ({ status: 'failed', why: ['✖ t'], failing })
const PASSED: Run = { status: 'passed' }

test('the second look runs the canaries first, then each survivor with the confirm tests the worker did not run, then each recheck with them all', () => {
  const mutants = planSecondLook([SURVIVOR], [KILLED], read, COMMANDS)
  assert.deepEqual(
    mutants.map((m) => [m.id, m.command, m.retryWhenKilled, m.files.length]),
    [
      ['canary 1', RUN, false, 0],
      ['canary 2', RUN, false, 0],
      [siteId(SURVIVOR), TYPES, true, 1],
      [siteId(KILLED), CONFIRM, true, 1],
    ],
  )
  const text = mutants[2]?.files[0]?.text ?? ''
  assert.equal(text, `${SOURCE.subarray(0, SURVIVOR.start).toString()}>${SOURCE.subarray(SURVIVOR.end).toString()}`)
  const noConfirm = planSecondLook([SURVIVOR], [KILLED], read, { ...COMMANDS, confirm: undefined, recheck: RUN })
  assert.deepEqual(
    noConfirm.map((m) => [m.id, m.command]),
    [
      ['canary 1', RUN],
      ['canary 2', RUN],
      [siteId(KILLED), RUN],
    ],
  )
})

const look = (survivorRun: Run, recheckRun: Run, canary: Run = PASSED) => {
  const outcomes: Outcome[] = [
    { id: 'canary 1', run: PASSED },
    { id: 'canary 2', run: canary },
    { id: siteId(SURVIVOR), run: survivorRun },
    { id: siteId(KILLED), run: recheckRun },
  ]
  return readSecondLook([SURVIVOR], [KILLED], outcomes, COMMANDS)
}

test('a survivor is killed in a copy only by a test file the worker did not run; a failure where it passed is load', () => {
  assert.deepEqual(look(failed('test/types.test.ts', 'test/a.test.ts'), failed()).survivors, [])
  const load = look(failed('test/a.test.ts'), failed())
  assert.deepEqual(load.survivors, [SURVIVOR])
  assert.match(
    load.notes[0] ?? '',
    /failed in a full copy only in tests mutator's worker passed \(test\/a\.test\.ts\); kept/,
  )
  assert.deepEqual(look(PASSED, failed()).survivors, [SURVIVOR])
})

test('a baseline survivor mutator killed is killed only when its recheck fails too', () => {
  assert.deepEqual(look(PASSED, PASSED).survivors, [SURVIVOR, KILLED])
  assert.match(
    look(PASSED, PASSED).notes.join('\n'),
    /killed by mutator, but it passed its recheck in a full copy; still a survivor/,
  )
  assert.deepEqual(look(PASSED, failed('test/a.test.ts')).survivors, [SURVIVOR])
})

test('a red canary, or a mutant timing out twice, leaves the step without a verdict', () => {
  const red = look(PASSED, failed(), failed('test/a.test.ts'))
  assert.match(
    red.undecided[0] ?? '',
    /^the unmutated tests failed 1 of 2 runs at once \(✖ t\): under this load a kill proves nothing/,
  )
  const slow: Run = { status: 'timed out', why: ['timed out after 1 s'] }
  assert.match(
    look(slow, failed()).undecided[0] ?? '',
    /isAdult .*: timed out twice in a full copy, so whether it survives is not known/,
  )
  assert.match(look(PASSED, slow).undecided[0] ?? '', /sumOdd .*: timed out twice in its recheck/)
  assert.deepEqual(look(PASSED, failed()).undecided, [])
})

test('the second look counts what it changed, and refuses to judge a site it has no outcome or source for', () => {
  const other = found(SITES.find((s) => s.function === 'grade'))
  const outcomes: Outcome[] = [
    { id: 'canary 1', run: PASSED },
    { id: siteId(SURVIVOR), run: failed('test/types.test.ts') },
    { id: siteId(other), run: PASSED },
    { id: siteId(KILLED), run: failed('test/a.test.ts') },
  ]
  const look = readSecondLook([SURVIVOR, other], [KILLED], outcomes, COMMANDS)
  assert.deepEqual(look.survivors, [other])
  assert.equal(
    look.notes.at(-1),
    'second look: 1 of 2 survivors killed in a full copy, 0 of 1 rechecked kills survived',
  )
  assert.throws(
    () => readSecondLook([SURVIVOR], [], outcomes.slice(0, 1), COMMANDS),
    /the second look has no outcome for src\/sample\.ts isAdult/,
  )
  assert.throws(
    () => planSecondLook([SURVIVOR], [], () => undefined, COMMANDS),
    /src\/sample\.ts is gone since mutator read it/,
  )
})

test('a baseline survivor mutator killed is rechecked by its key, or where a migration says its code went', () => {
  const site = (m: Mutation, survived = false): Site => ({
    ...m,
    namespace: 'x',
    form: 'defn/x',
    start: 0,
    end: 2,
    survived,
  })
  const entry = at('return a ?? b')
  const moved = { ...entry, file: 'src/explain.ts', function: 'explain', line: 'return a ?? fallback' }
  const migration: WorkspaceMigration = {
    moves: [
      {
        from: { file: 'src/a.ts', function: 'Runtime.explain' },
        to: [{ file: 'src/explain.ts', function: 'explain' }],
      },
    ],
    adopt: false,
    survivors: [],
  }
  const listed = site(entry)
  const movedSite = site(moved)
  const sites = [listed, movedSite, site({ ...moved, to: '&&' })]
  assert.deepEqual(killedListed(sites, baseline([entry]), noMigration()), [listed])
  assert.deepEqual(killedListed(sites.slice(1), baseline([entry]), migration), [movedSite])
  assert.deepEqual(killedListed([site(entry, true), movedSite], baseline([entry]), migration), [])
})

test('a kill a migration lists as a new survivor is rechecked too, and with adopt only that kill', () => {
  const site = (m: Mutation, survived = false): Site => ({
    ...m,
    namespace: 'x',
    form: 'defn/x',
    start: 0,
    end: 2,
    survived,
  })
  const listedNew = site(at('return c ?? d'))
  const other = site(at('return e ?? f'))
  const migration: WorkspaceMigration = {
    ...noMigration(),
    adopt: true,
    survivors: [{ where: SAYS, new: at('return c ?? d'), labels: { class: 'equivalent', note: 'never falsy' } }],
  }
  assert.deepEqual(killedListed([other, listedNew], baseline([]), migration), [listedNew])
  assert.deepEqual(killedListed([other, site(at('return c ?? d'), true)], baseline([]), migration), [])
  assert.deepEqual(killedListed([other, listedNew], baseline([]), noMigration()), [])
})
