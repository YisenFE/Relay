// A migration: what a rewrite of the baselines needs to know beyond the code. Given as
// `--rewrite-baselines --migrate=<file>`, never committed: the rewrite lists what it paired and what it relabelled,
// for the commit message.
//
//   {
//     "moves": [
//       { "from": "packages/kernel/src/runtime.ts", "to": ["packages/kernel/src/spec.ts"] },
//       { "from": "packages/kernel/src/runtime.ts#Runtime.validate",
//         "to": ["packages/kernel/src/spec.ts#validateSpec", "packages/kernel/src/spec.ts#validateDeps"] }
//     ],
//     "adopt": ["packages/bridge", "."],
//     "survivors": [
//       { "entry": { "in": "packages/kernel/src/runtime.ts#Runtime.validate", "from": "??", "to": "||",
//                    "line": "const deps = def.deps ?? def.after ?? []", "nth": 2 },
//         "now": { "in": "packages/kernel/src/spec.ts#validateDeps", "line": "return def.after ?? []" },
//         "class": "equivalent", "catalog": null, "note": "probe 12" },
//       { "new": { "in": "packages/kernel/src/spec.ts#validateSpec", "from": "??", "to": "||",
//                  "line": "const taps = def.taps ?? []" },
//         "class": "equivalent", "note": "an array is never falsy" }
//     ]
//   }
//
// A move says where code went: a whole file (each function keeps its name), or one function, to one place or several
// (a split). An entry for code at `from` may then pair with a finding at any `to` that matches it in everything but
// the place: the same rule, the same mutation, a score no higher. `adopt` records every finding of a workspace (or of the root, `.`) in each
// baseline that does not exist yet: a first baseline, for code that arrives with debt. Baselines whose entries carry a
// reason (coverage exemptions, unmeasured code) are never adopted; their reasons are written by hand.
//
// `survivors` speaks of single survivors of a mutation baseline, each named in full (`nth` is 1 when left out).
// With `entry` it speaks of one the baseline lists. `now` names the survivor the entry stands for after the change,
// where the moves leave a choice: several entries of one function with the same mutation pair with its survivors in
// no order anyone chose, and the labels would follow the wrong one. It only chooses among the pairs the moves allow.
// `class`, `catalog` and `note` set that label of the entry, and null removes it. With `new` it lists a survivor no
// entry excuses, which a rewrite otherwise refuses: code that moved can leave an equivalent mutant in a new shape,
// which no entry pairs with. It must give the class, never `gap`, and in `note` the reason no test can kill it. A
// directive that names no entry, no survivor, or an entry that leaves the baseline fails the rewrite.

import { array, filled, integer, object, parseJson, strings, text, Where, type JsonObject } from './parse.ts'
import {
  LABELS,
  mutationKey,
  parseLabelChanges,
  parseLabels,
  type LabelChanges,
  type Labels,
  type Mutation,
} from './survivor.ts'

/** A file of a workspace, relative to it, and optionally one function in it as crapper names it (`Class.method`). */
export interface Location {
  readonly file: string
  readonly function?: string
}

export interface Move {
  readonly from: Location
  readonly to: readonly Location[]
}

/** What a migration says of one entry of a workspace's mutation baseline. */
export interface EntryDirective {
  /** Where the migration says it (`m.json survivors[0]`), for the messages about it. */
  readonly where: string
  readonly entry: Mutation
  /** The survivor the entry stands for now, where the rewrite must not choose by itself. */
  readonly now?: Mutation
  readonly labels: LabelChanges
}

/** A survivor no entry excuses, which a migration lists with its class and the reason it cannot be killed. */
export interface NewSurvivor {
  readonly where: string
  readonly new: Mutation
  readonly labels: Labels
}

export type SurvivorDirective = EntryDirective | NewSurvivor

/** A migration as one workspace sees it. */
export interface WorkspaceMigration {
  readonly moves: readonly Move[]
  readonly adopt: boolean
  readonly survivors: readonly SurvivorDirective[]
}

/** No moves, nothing adopted, nothing said of a survivor: what every workspace gets without --migrate. */
export function noMigration(): WorkspaceMigration {
  return { moves: [], adopt: false, survivors: [] }
}

/** The migration of each workspace it names; `workspaces` are the paths the root package.json lists. */
export function parseMigration(
  json: string,
  source: string,
  workspaces: readonly string[],
): Map<string, WorkspaceMigration> {
  const where = new Where(source)
  const whole = object(parseJson(json, where), where, ['moves', 'adopt', 'survivors'])
  const of = new Map<string, Building>()
  const entry = (workspace: string): Building => {
    const known = of.get(workspace) ?? { moves: [], adopt: false, survivors: [] }
    of.set(workspace, known)
    return known
  }
  const movesWhere = where.key('moves')
  const moves = whole['moves'] === undefined ? [] : array(whole['moves'], movesWhere)
  moves.forEach((value, at) => {
    const [workspace, move] = parseMove(value, movesWhere.item(at), workspaces)
    entry(workspace).moves.push(move)
  })
  const adopted = whole['adopt'] === undefined ? [] : strings(whole['adopt'], where.key('adopt'))
  adopted.forEach((workspace, at) => {
    // `.` is the root, for dryer's baseline of duplicates across workspaces.
    if (workspace !== '.' && !workspaces.includes(workspace)) {
      where.key('adopt').item(at).fail(`${workspace} is not a workspace, nor . for the root`)
    }
    entry(workspace).adopt = true
  })
  const survivorsWhere = where.key('survivors')
  const directives = whole['survivors'] === undefined ? [] : array(whole['survivors'], survivorsWhere)
  const read = directives.map((value, at) => parseDirective(value, survivorsWhere.item(at), workspaces))
  refuseRepeats(read, survivorsWhere)
  for (const [workspace, directive] of read) entry(workspace).survivors.push(directive)
  return of
}

function parseMove(value: unknown, where: Where, workspaces: readonly string[]): [string, Move] {
  const move = object(value, where, ['from', 'to'])
  const [workspace, from] = location(move['from'], where.key('from'), workspaces)
  const targets = array(move['to'], where.key('to'))
  if (targets.length === 0) where.key('to').fail('must name at least one place')
  const to = targets.map((target, at) => {
    const [other, place] = location(target, where.key('to').item(at), workspaces)
    if (other !== workspace)
      where.key('to').item(at).fail(`is in ${other}, not in ${workspace}: a baseline is per workspace`)
    if (from.function === undefined && place.function !== undefined) {
      where.key('to').item(at).fail('a whole file moves to whole files; move each function by name')
    }
    return place
  })
  return [workspace, { from, to }]
}

/** What a directive names under each of its keys that name a mutant. */
const NAMES = { entry: 'entry', now: 'survivor', new: 'survivor' } as const

/** Fails at a directive that names the entry, or the survivor, an earlier one of its workspace names. */
function refuseRepeats(read: readonly (readonly [string, SurvivorDirective])[], where: Where): void {
  const mutants = read.map(([workspace, directive]) => {
    const names: Partial<Record<keyof typeof NAMES, Mutation>> = directive
    return [workspace, names] as const
  })
  for (const key of ['entry', 'now', 'new'] as const) {
    mutants.forEach(([workspace, names], at) => {
      const same = mutants
        .slice(0, at)
        .findIndex(([other, earlier]) => other === workspace && sameMutant(earlier[key], names[key]))
      if (same >= 0)
        where
          .item(at)
          .key(key)
          .fail(`survivors[${String(same)}] names the same ${NAMES[key]}`)
    })
  }
}

/** A workspace's migration while the file is read. */
interface Building {
  readonly moves: Move[]
  adopt: boolean
  readonly survivors: SurvivorDirective[]
}

function sameMutant(a: Mutation | undefined, b: Mutation | undefined): boolean {
  return a !== undefined && b !== undefined && mutationKey(a) === mutationKey(b)
}

function parseDirective(value: unknown, where: Where, workspaces: readonly string[]): [string, SurvivorDirective] {
  const directive = object(value, where, ['entry', 'new', 'now', ...LABELS])
  if ((directive['entry'] === undefined) === (directive['new'] === undefined)) {
    where.fail('must have entry, for an entry of the baseline, or new, for a survivor it does not list')
  }
  return directive['new'] === undefined
    ? parseEntryDirective(directive, where, workspaces)
    : parseNewSurvivor(value, where, workspaces)
}

function parseEntryDirective(
  directive: JsonObject,
  where: Where,
  workspaces: readonly string[],
): [string, EntryDirective] {
  const [workspace, entry] = mutant(directive['entry'], where.key('entry'), workspaces)
  const labels = parseLabelChanges(directive, where)
  if (directive['now'] === undefined) {
    if (Object.keys(labels).length === 0) where.fail('says nothing: give now, class, catalog or note')
    return [workspace, { where: where.toString(), entry, labels }]
  }
  // The survivor an entry is now has the entry's mutation: only its place is given.
  const [other, at] = place(
    object(directive['now'], where.key('now'), ['in', 'line', 'nth']),
    where.key('now'),
    workspaces,
  )
  if (other !== workspace) {
    where.key('now').key('in').fail(`is in ${other}, not in ${workspace}: a baseline is per workspace`)
  }
  return [workspace, { where: where.toString(), entry, now: { ...at, from: entry.from, to: entry.to }, labels }]
}

/**
 * Listing a survivor is the one way the baseline grows, so it must say what the survivor is and why no test kills
 * it; and never that it is a gap, since a gap is a test still to write.
 */
function parseNewSurvivor(value: unknown, where: Where, workspaces: readonly string[]): [string, NewSurvivor] {
  const directive = object(value, where, ['new', ...LABELS])
  const [workspace, survivor] = mutant(directive['new'], where.key('new'), workspaces)
  const labels = parseLabels(directive, where)
  if (labels.class === undefined) where.key('class').fail('a new survivor needs its class')
  if (labels.class === 'gap') where.key('class').fail('a gap is closed by a test, not listed')
  if (labels.note === undefined) where.key('note').fail('a new survivor needs the reason it cannot be killed')
  return [workspace, { where: where.toString(), new: survivor, labels }]
}

/** A mutant named in full: its place, `from` and `to`. */
function mutant(value: unknown, where: Where, workspaces: readonly string[]): [string, Mutation] {
  const named = object(value, where, ['in', 'from', 'to', 'line', 'nth'])
  const [workspace, at] = place(named, where, workspaces)
  return [workspace, { ...at, from: text(named['from'], where.key('from')), to: text(named['to'], where.key('to')) }]
}

/** Where a mutant is: `in` (a function), `line`, and `nth` (1 when left out). */
function place(
  named: JsonObject,
  where: Where,
  workspaces: readonly string[],
): [string, Omit<Mutation, 'from' | 'to'>] {
  const [workspace, { file, function: name }] = location(named['in'], where.key('in'), workspaces)
  if (name === undefined) return where.key('in').fail('must name a function: <workspace>/<file>#<function>')
  const nth = named['nth'] === undefined ? 1 : integer(named['nth'], where.key('nth'), 1)
  return [workspace, { file, function: name, line: filled(named['line'], where.key('line')), nth }]
}

/** `<workspace>/<file>[#<function>]` as the workspace and a location in it. */
function location(value: unknown, where: Where, workspaces: readonly string[]): [string, Location] {
  const [path = '', name, ...rest] = filled(value, where).split('#')
  const workspace = [...workspaces]
    .sort((a, b) => b.length - a.length)
    .find((candidate) => path.startsWith(`${candidate}/`))
  if (workspace === undefined || rest.length > 0 || name === '') {
    return where.fail('must be <workspace>/<file> or <workspace>/<file>#<function>')
  }
  const file = path.slice(workspace.length + 1)
  return [workspace, name === undefined ? { file } : { file, function: name }]
}

/** Where code at `at` may stand after the moves; none when no move names it. */
export function movedTo(migration: WorkspaceMigration, at: Location): Location[] {
  return migration.moves
    .filter(({ from }) => from.file === at.file && (from.function === undefined || from.function === at.function))
    .flatMap(({ to }) =>
      to.map((target) => {
        const name = target.function ?? at.function
        return name === undefined ? { file: target.file } : { file: target.file, function: name }
      }),
    )
}

/** The files code of `file` may have gone to: for findings counted per file. */
export function filesMovedTo(migration: WorkspaceMigration, file: string): string[] {
  return migration.moves.filter(({ from }) => from.file === file).flatMap(({ to }) => to.map((target) => target.file))
}

/** Whether a finding at `found` may be the code an entry at `entry` named before the moves. */
export function movedHere(migration: WorkspaceMigration, entry: Location, found: Location): boolean {
  return movedTo(migration, entry).some((l) => l.file === found.file && l.function === found.function)
}
