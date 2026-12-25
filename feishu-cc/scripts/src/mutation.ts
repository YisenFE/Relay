// mutator's .metrics/mutate/*.edn judged against quality/mutation-baseline.json.
//
// A mutant is named by its place, not its offsets: the file, the function (functions.ts), the mutation, the text of
// its line, and its number among the same mutation on the same line of that function. Two survivors of one function
// are then told apart, so killing one while another appears is a stale entry and a worse finding, not a swap; and an
// entry survives edits to other lines.
//
// mutator's verdicts get a second look in full copies of the workspace (mutants.ts), because a loaded machine fails a
// test now and then and mutator never retries a kill:
// - a canary: the unmutated tests, as many runs at once as mutator ran mutants. One that fails means the tests fail
//   under this load by themselves, and mutator's kills prove nothing: the step has no verdict.
// - a recheck of each baseline survivor mutator killed, and of each kill a migration lists as a new survivor: only a
//   mutant that fails again is killed; one that passes is still a survivor.
// - with `mutator.confirm`, every survivor runs the tests a mutator worker cannot (gate-config.ts). It is killed only by
//   a failure in a test file the worker did not run: a failure where the worker passed is the load's doing.
// A mutant that times out twice in the second look is undecided, as in the catalog.

import { lineText, numbered, pairUp, serializeList, type Verdict } from './baseline.ts'
import { field, isKeyword, isMap, list, type Edn } from './edn.ts'
import { functionName } from './functions.ts'
import { movedHere, type EntryDirective, type NewSurvivor, type WorkspaceMigration } from './migration.ts'
import type { Command, Mutant, Outcome, Run } from './mutants.ts'
import { array, filled, integer, object, parseJson, text, Where } from './parse.ts'
import {
  LABELS,
  labelDifferences,
  mutationKey,
  named,
  parseLabels,
  relabelled,
  type Labels,
  type Mutation,
} from './survivor.ts'

/** One site mutator ran, where mutator found it: byte offsets into the file as mutator read it. */
export interface SiteOutcome {
  readonly file: string
  /** crapper's namespace: the module, or module.Class for a method. */
  readonly namespace: string
  /** mutator's form id: `defn/<name>`, or `defn-/<name>` for a private one. */
  readonly form: string
  readonly start: number
  readonly end: number
  readonly from: string
  readonly to: string
  readonly survived: boolean
}

export interface MutationSnapshot {
  readonly outcomes: readonly SiteOutcome[]
  readonly uncovered: readonly { readonly file: string; readonly form: string; readonly sites: number }[]
}

/** A site with its name, where it is now. */
export interface Site extends Mutation, SiteOutcome {}

/** A survivor the baseline excuses, with what someone has said of it. */
export interface MutationEntry extends Mutation, Labels {}

/** Each entry excuses one survivor of that name. Uncovered sites are never excused. */
export interface MutationBaseline {
  readonly survivors: readonly MutationEntry[]
}

/** One `.metrics/mutate/<namespace>.edn`. Outcome keys are JSON: [file, namespace, form, start, end, from, to]. */
export function readMutations(edn: Edn): MutationSnapshot {
  const where = new Where('a .metrics/mutate snapshot')
  const outcomes = field(edn, 'outcomes')
  if (!isMap(outcomes)) return where.key('outcomes').fail('must be a map')
  return {
    outcomes: outcomes.entries.map(([key, status], at) => {
      const w = where.key('outcomes').item(at)
      if (!isKeyword(status)) return w.fail('must map to a keyword')
      return { ...outcomeKey(text(key, w), w), survived: status.keyword === 'survived' }
    }),
    uncovered: list(field(edn, 'forms'), where.key('forms'))
      .map((form, at) => {
        const w = where.key('forms').item(at)
        return {
          file: text(field(form, 'file'), w.key('file')),
          form: text(field(form, 'id'), w.key('id')),
          sites: integer(field(form, 'uncovered'), w.key('uncovered'), 0),
        }
      })
      .filter((form) => form.sites > 0),
  }
}

function outcomeKey(key: string, where: Where): Omit<SiteOutcome, 'survived'> {
  const parts = array(parseJson(key, where), where)
  const [file, namespace, form, start, end, from, to] = parts
  return {
    file: text(file, where.item(0)),
    namespace: text(namespace, where.item(1)),
    form: text(form, where.item(2)),
    start: integer(start, where.item(3), 0),
    end: integer(end, where.item(4), 0),
    from: text(from, where.item(5)),
    to: text(to, where.item(6)),
  }
}

/**
 * Every site of a workspace's snapshots, named. `read` gives a file's bytes as they are now, the bytes mutator read;
 * a file it cannot give is a problem.
 */
export function identify(
  snapshots: readonly MutationSnapshot[],
  read: (file: string) => Buffer | undefined,
): { sites: Site[]; problems: string[] } {
  const problems: string[] = []
  const placed = snapshots
    .flatMap((s) => s.outcomes)
    // In source order, so that equal sites on one line are numbered left to right (numbered keys them by file).
    .toSorted((a, b) => a.start - b.start)
    .flatMap((o) => {
      const source = read(o.file)
      if (source === undefined || source.subarray(o.start, o.end).toString('utf8') !== o.from) {
        problems.push(
          `${o.file} ${o.from} -> ${o.to} at byte ${String(o.start)}: the source changed since mutator read it`,
        )
        return []
      }
      const name = functionName(o.file, o.namespace, o.form.replace(/^defn-?\//, ''))
      return [{ ...o, function: name, line: lineText(source, o.start) }]
    })
  const sites = numbered(placed, (s) => [s.file, s.function, s.from, s.to, s.line].join('\n')).map(([s, nth]) => ({
    ...s,
    nth,
  }))
  return { sites, problems }
}

type Pair = readonly [Mutation, MutationEntry]

/** What a workspace's mutants came to, once the second look has had its say. */
export interface MutationResults {
  readonly survivors: readonly Mutation[]
  /** The mutants that ran and did not survive: an entry one of them answers to is stale because a test kills it. */
  readonly killed: readonly Mutation[]
  readonly uncovered: MutationSnapshot['uncovered']
}

/** All of a workspace's survivors at once, so that each baseline entry excuses one survivor in the whole run. */
export function judgeMutations(
  { survivors, killed, uncovered }: MutationResults,
  baseline: MutationBaseline,
  migration: WorkspaceMigration,
): Verdict<MutationBaseline> {
  const moved = movedMutation(migration)
  // What the migration says of single entries goes first: the rest pair among what it leaves.
  const told = toldPairs(survivors, baseline, migration, moved)
  const rest = pairUp(
    survivors.filter((m) => !told.pairs.some(([[paired]]) => paired === m)),
    mutationKey,
    baseline.survivors.filter((e) => !told.pairs.some(([[, paired]]) => paired === e)),
    mutationKey,
    moved,
  )
  const kept = [...told.pairs.map(([pair]) => pair), ...rest.pairs].map((pair) => relabel(pair, migration))
  const fresh = listedNew(rest.unexcused, { survivors, killed }, migration)
  const unexcused = rest.unexcused.filter((m) => !fresh.listed.some(([listed]) => listed === m))
  const adopted = migration.adopt ? unexcused : []
  return {
    worse: [
      ...unknownEntries(baseline, migration),
      ...told.problems,
      ...unlabelled(baseline, migration, kept),
      ...fresh.problems,
      ...unexcused.filter((m) => !adopted.includes(m)).map((m) => `survived: ${named(m)}`),
      ...uncovered.map((f) => `uncovered: ${f.file} ${f.form}, ${String(f.sites)} site(s)`),
    ],
    stale: rest.unused.map((e) => `${named(e)}: ${whyStale(e, killed)}`),
    tightened: {
      survivors: [
        ...kept.map((k) => k.entry),
        ...fresh.listed.map(([m, d]) => entry(m, d.labels)),
        ...adopted.map((m) => entry(m, {})),
      ],
    },
    migrated: [
      ...told.pairs.map(([[m, e], says]) => `${named(e)} -> ${named(m)} (${says})`),
      ...rest.moved.map(([m, e]) => `${named(e)} -> ${named(m)}`),
      ...kept.flatMap((k) => k.listed),
      ...fresh.listed.map(([m, d]) => `new: ${named(m)}: ${labelDifferences({}, d.labels).join('; ')} (${d.where})`),
      ...adopted.map((m) => `adopted: ${named(m)}`),
    ],
  }
}

/**
 * Why no survivor answers to an entry: a test kills its mutant now, or no mutant has its name, because its code was
 * removed or its line edited. The second asks for a look before the commit: was the code meant to go?
 */
function whyStale(e: MutationEntry, killed: readonly Mutation[]): string {
  return killed.some((m) => mutationKey(m) === mutationKey(e))
    ? 'killed now, drop it from the baseline'
    : 'gone, no mutant of this run has this name (its code was removed or changed); drop it from the baseline'
}

/** The entry for survivor `m` with `labels`. */
function entry(m: Mutation, labels: Labels): MutationEntry {
  return { file: m.file, function: m.function, from: m.from, to: m.to, line: m.line, nth: m.nth, ...labels }
}

const listed = (baseline: MutationBaseline, m: Mutation): MutationEntry | undefined =>
  baseline.survivors.find((e) => mutationKey(e) === mutationKey(m))

/** What the migration says of entries of the baseline. */
const ofEntries = (migration: WorkspaceMigration): EntryDirective[] =>
  migration.survivors.flatMap((d) => ('entry' in d ? [d] : []))

/** What the migration lists as new survivors. */
const newSurvivors = (migration: WorkspaceMigration): NewSurvivor[] =>
  migration.survivors.flatMap((d) => ('new' in d ? [d] : []))

/**
 * The directives that name an entry the baseline does not have: known before any mutant runs, so the step can say so
 * then (mutator-step.ts).
 */
export function unknownEntries(baseline: MutationBaseline, migration: WorkspaceMigration): string[] {
  return ofEntries(migration)
    .filter((d) => listed(baseline, d.entry) === undefined)
    .map((d) => `${d.where}.entry: ${SOURCE} has no entry ${named(d.entry)}`)
}

/**
 * The pairs the directives name with `now`, each with the directive's place; and what is wrong with a `now` that
 * names no survivor of this run, or one the moves do not let its entry stand for.
 */
function toldPairs(
  survivors: readonly Mutation[],
  baseline: MutationBaseline,
  migration: WorkspaceMigration,
  moved: (m: Mutation, e: MutationEntry) => boolean,
): { pairs: (readonly [Pair, string])[]; problems: string[] } {
  const pairs: (readonly [Pair, string])[] = []
  const problems: string[] = []
  for (const { where, entry: name, now } of ofEntries(migration)) {
    const e = listed(baseline, name)
    if (e === undefined || now === undefined) continue
    const m = survivors.find((s) => mutationKey(s) === mutationKey(now))
    if (m === undefined) problems.push(`${where}.now: no survivor of this run is ${named(now)}`)
    else if (mutationKey(m) === mutationKey(e) || moved(m, e)) pairs.push([[m, e], where])
    else {
      problems.push(
        `${where}: no move takes ${e.file} ${e.function} to ${m.file} ${m.function}, and an entry pairs only where moves say its code went`,
      )
    }
  }
  return { pairs, problems }
}

/** The entry a pair leaves in the baseline, with the labels a directive gives it, and each label that changed. */
function relabel(
  [m, old]: Pair,
  migration: WorkspaceMigration,
): { old: MutationEntry; entry: MutationEntry; listed: string[] } {
  const before: Labels = relabelled(old, {})
  const directive = ofEntries(migration).find((d) => mutationKey(d.entry) === mutationKey(old))
  const after = directive === undefined ? before : relabelled(before, directive.labels)
  const differences = labelDifferences(before, after)
  return {
    old,
    entry: entry(m, after),
    listed:
      directive === undefined || differences.length === 0
        ? []
        : [`relabelled: ${named(m)}: ${differences.join('; ')} (${directive.where})`],
  }
}

/** The directives whose entry no survivor answers to: it leaves the baseline, so the directive is a mistake. */
function unlabelled(
  baseline: MutationBaseline,
  migration: WorkspaceMigration,
  kept: readonly { readonly old: MutationEntry }[],
): string[] {
  return ofEntries(migration)
    .filter((d) => d.now === undefined)
    .flatMap((d) => {
      const e = listed(baseline, d.entry)
      return e === undefined || kept.some((k) => k.old === e)
        ? []
        : [
            `${d.where}.entry: no survivor answers to ${named(e)} now, so it leaves the baseline and has nothing to label`,
          ]
    })
}

/**
 * The survivors nothing excuses that the migration lists as new, each with its directive; and what is wrong with a
 * directive that names none of them: the survivor is not there, or an entry already excuses it.
 */
function listedNew(
  unexcused: readonly Mutation[],
  { survivors, killed }: Pick<MutationResults, 'survivors' | 'killed'>,
  migration: WorkspaceMigration,
): { listed: (readonly [Mutation, NewSurvivor])[]; problems: string[] } {
  const is = (d: NewSurvivor) => (m: Mutation) => mutationKey(m) === mutationKey(d.new)
  const news = newSurvivors(migration)
  return {
    listed: news.flatMap((d) => unexcused.filter(is(d)).map((m) => [m, d] as const)),
    problems: news
      .filter((d) => !unexcused.some(is(d)))
      .map((d) => notListed(d, survivors.some(is(d)), killed.some(is(d)))),
  }
}

/** Why a directive's new survivor is not one: an entry excuses it, a test kills it (twice: killedListed), or no mutant has its name. */
function notListed(d: NewSurvivor, excused: boolean, killed: boolean): string {
  if (excused) return `${d.where}.new: ${named(d.new)} is not new: an entry of the baseline excuses it`
  if (killed) {
    return `${d.where}.new: ${named(d.new)} is killed, by mutator and again in its recheck in a full copy: a test kills it, so it is no survivor`
  }
  return `${d.where}.new: no survivor of this run is ${named(d.new)}`
}

const SOURCE = 'quality/mutation-baseline.json'

export function parseMutationBaseline(json: string | undefined): MutationBaseline {
  if (json === undefined) return { survivors: [] }
  const where = new Where(SOURCE)
  const whole = object(parseJson(json, where), where, ['survivors'])
  return {
    survivors: array(whole['survivors'], where.key('survivors')).map((value, at) => {
      const w = where.key('survivors').item(at)
      const m = object(value, w, ['file', 'function', 'from', 'to', 'line', 'nth', ...LABELS])
      const place = {
        file: filled(m['file'], w.key('file')),
        function: filled(m['function'], w.key('function')),
        from: text(m['from'], w.key('from')),
        to: text(m['to'], w.key('to')),
        line: filled(m['line'], w.key('line')),
        nth: m['nth'] === undefined ? 1 : integer(m['nth'], w.key('nth'), 2),
      }
      return entry(place, parseLabels(m, w))
    }),
  }
}

/** `nth` is written only when it is not 1. */
export function serializeMutationBaseline(baseline: MutationBaseline): string | undefined {
  // JSON leaves out a key whose value is undefined.
  return serializeList('survivors', baseline.survivors, mutationKey, (m) => ({
    ...m,
    nth: m.nth === 1 ? undefined : m.nth,
  }))
}

// --- the second look ----------------------------------------------------------------------------------------------

/** A site's identity across the second look: where mutator found it. */
export function siteId(s: SiteOutcome): string {
  return JSON.stringify([s.file, s.start, s.end, s.from, s.to])
}

/** The commands of the second look; `confirm` only when the workspace sets `mutator.confirm`. */
export interface SecondLookCommands {
  /** The tests a mutator worker runs, as a plain run in a copy. */
  readonly run: Command
  /** The test files of `run`: a failure only in these is one the worker would have seen. */
  readonly runFiles: readonly string[]
  /** The confirm tests the worker did not run, for each survivor; undefined when there are none. */
  readonly confirm: Command | undefined
  /** All the confirm tests (or `run`, without confirm), for each recheck. */
  readonly recheck: Command
  /** How many unmutated runs at once: as many as mutator ran mutants. */
  readonly canaries: number
}

const CANARY = 'canary '

/**
 * The mutants of the second look: the canaries first, so that they run together; then each survivor (with confirm),
 * then each baseline survivor mutator killed (`rechecks`).
 */
export function planSecondLook(
  survivors: readonly Site[],
  rechecks: readonly Site[],
  read: (file: string) => Buffer | undefined,
  commands: SecondLookCommands,
): Mutant[] {
  const mutated = (s: Site, command: Command): Mutant => {
    const bytes = read(s.file)
    if (bytes === undefined) throw new Error(`${s.file} is gone since mutator read it`)
    const text = Buffer.concat([bytes.subarray(0, s.start), Buffer.from(s.to, 'utf8'), bytes.subarray(s.end)])
    return { id: siteId(s), files: [{ path: s.file, text: text.toString('utf8') }], command, retryWhenKilled: true }
  }
  const canaries = Array.from({ length: commands.canaries }, (_, n) => ({
    id: `${CANARY}${String(n + 1)}`,
    files: [],
    command: commands.run,
    retryWhenKilled: false,
  }))
  const confirm = commands.confirm
  return [
    ...canaries,
    ...(confirm === undefined ? [] : survivors.map((s) => mutated(s, confirm))),
    ...rechecks.map((s) => mutated(s, commands.recheck)),
  ]
}

/**
 * The killed sites a baseline entry names, by its key or, under a migration, where its code went, when no survivor
 * already answers to that entry; and the killed sites a migration lists as new survivors. Each runs again in the
 * second look, so that a kill under load neither drops an entry nor fails the rewrite over a directive.
 */
export function killedListed(
  sites: readonly Site[],
  baseline: MutationBaseline,
  migration: WorkspaceMigration,
): Site[] {
  const surviving = new Set(sites.filter((s) => s.survived).map(mutationKey))
  const open = baseline.survivors.filter((e) => !surviving.has(mutationKey(e)))
  const answers = movedMutation(migration)
  const news = new Set(newSurvivors(migration).map((d) => mutationKey(d.new)))
  return sites.filter(
    (s) =>
      !s.survived && (news.has(mutationKey(s)) || open.some((e) => mutationKey(e) === mutationKey(s) || answers(s, e))),
  )
}

/** Whether a mutation can stand for an entry whose code the migration moved: the same mutation where it went. */
function movedMutation(migration: WorkspaceMigration): (m: Mutation, e: MutationEntry) => boolean {
  return (m, e) => m.from === e.from && m.to === e.to && movedHere(migration, e, m)
}

export interface SecondLook {
  /** The survivors after it. */
  readonly survivors: readonly Site[]
  /** Why there is no verdict: a red canary, a mutant that timed out twice. */
  readonly undecided: readonly string[]
  /** What it changed, for the log. */
  readonly notes: readonly string[]
}

export function readSecondLook(
  survivors: readonly Site[],
  rechecks: readonly Site[],
  outcomes: readonly Outcome[],
  commands: SecondLookCommands,
): SecondLook {
  const of = new Map(outcomes.map((o) => [o.id, o.run]))
  const runOf = (s: Site): Run => {
    const run = of.get(siteId(s))
    if (run === undefined) throw new Error(`the second look has no outcome for ${named(s)}`)
    return run
  }
  const confirms = survivors.map(
    (s) => [s, commands.confirm === undefined ? SURVIVES : confirmed(s, runOf(s), commands.runFiles)] as const,
  )
  const looks = rechecks.map((s) => [s, rechecked(s, runOf(s))] as const)
  const all = [...confirms, ...looks].map(([, look]) => look)
  const kept = confirms.filter(([, look]) => look.verdict === 'survives').map(([s]) => s)
  const revived = looks.filter(([, look]) => look.verdict === 'survives').map(([s]) => s)
  const summary = `second look: ${String(survivors.length - kept.length)} of ${String(survivors.length)} survivors killed in a full copy, ${String(revived.length)} of ${String(rechecks.length)} rechecked kills survived`
  return {
    survivors: [...kept, ...revived],
    undecided: [...redCanaries(outcomes), ...all.flatMap((look) => (look.verdict === 'undecided' ? [look.why] : []))],
    notes: [...all.flatMap((look) => ('note' in look ? [look.note] : [])), summary],
  }
}

/** What the second look made of one site, and what changed (`note`) or why it cannot tell (`why`). */
type Look =
  | { readonly verdict: 'survives' | 'killed' }
  | { readonly verdict: 'survives'; readonly note: string }
  | { readonly verdict: 'undecided'; readonly why: string }

const SURVIVES: Look = { verdict: 'survives' }
const KILLED: Look = { verdict: 'killed' }

/** A canary that failed means the machine, not a mutant, failed the tests: then no kill of the look counts. */
function redCanaries(outcomes: readonly Outcome[]): string[] {
  const canaries = outcomes.filter((o) => o.id.startsWith(CANARY))
  const why = canaries.flatMap((o) => (o.run.status === 'passed' ? [] : o.run.why.slice(0, 1)))
  const red = canaries.filter((o) => o.run.status !== 'passed').length
  if (red === 0) return []
  return [
    `the unmutated tests failed ${String(red)} of ${String(canaries.length)} runs at once (${why.join(' | ')}): under this load a kill proves nothing; run the step again on a quieter machine`,
  ]
}

/**
 * A survivor's confirm run. It is killed only by a test file the worker did not run: a failure in a file the worker
 * passed is load, not the mutant.
 */
function confirmed(s: Site, run: Run, workerFiles: readonly string[]): Look {
  if (run.status === 'passed') return SURVIVES
  if (run.status === 'timed out') {
    return {
      verdict: 'undecided',
      why: `${named(s)}: timed out twice in a full copy, so whether it survives is not known; run it alone`,
    }
  }
  if (run.failing.some((file) => !workerFiles.includes(file))) return KILLED
  return {
    verdict: 'survives',
    note: `${named(s)}: failed in a full copy only in tests mutator's worker passed (${run.failing.join(', ')}); kept`,
  }
}

/** A baseline survivor mutator killed, run again: it survives when its recheck passes. */
function rechecked(s: Site, run: Run): Look {
  if (run.status === 'passed') {
    return {
      verdict: 'survives',
      note: `${named(s)}: killed by mutator, but it passed its recheck in a full copy; still a survivor`,
    }
  }
  if (run.status === 'timed out') {
    return {
      verdict: 'undecided',
      why: `${named(s)}: timed out twice in its recheck, so whether it survives is not known; run it alone`,
    }
  }
  return KILLED
}
