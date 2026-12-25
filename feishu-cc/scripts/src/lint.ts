// oxlint's JSON report judged against a workspace's quality/lint-baseline.json. A baseline entry allows a file up to a
// count of one rule's findings: lines move with every edit, so findings are counted per file and rule, not pinned to
// lines. More findings than allowed are worse; fewer, or none, are stale and tighten the entry.
//
// Nothing turns a rule off where the baseline cannot see it. A disable comment (`oxlint-disable…`, `eslint-disable…`)
// is itself a finding, counted like any other; a nested .oxlintrc.json is refused (the gate runs oxlint with
// --disable-nested-config, so it would be ignored); and an override in the root .oxlintrc.json may only switch on, as
// errors, rules the root does not set: the one way for a directory to have stricter rules.

import { matchesGlob } from 'node:path'
import { compare, pairUp, serializeList, type Verdict } from './baseline.ts'
import { filesMovedTo, type WorkspaceMigration } from './migration.ts'
import { array, filled, integer, isJsonObject, object, parseJson, strings, text, Where } from './parse.ts'

export interface LintFinding {
  /** As oxlint names it: relative to where it ran; the step makes it relative to the workspace. */
  readonly file: string
  readonly rule: string
  readonly line: number | undefined
  readonly message: string
}

export interface LintEntry {
  readonly file: string
  readonly rule: string
  readonly count: number
}

export interface LintBaseline {
  readonly findings: readonly LintEntry[]
}

/** The rule a disable comment is counted under. */
export const DIRECTIVE_RULE = 'gate(disable-comment)'

/** The rule of a diagnostic that names none: a file oxlint cannot parse, mostly. */
export const NO_RULE = 'oxlint(no rule)'

/** `oxlint -f json`. Its exit code says nothing here (1 for findings and for no file at all), so the report decides. */
export function readLint(json: string): LintFinding[] {
  const where = new Where('the oxlint report')
  const whole = object(parseJson(json, where), where)
  if (integer(whole['number_of_files'], where.key('number_of_files'), 0) === 0) where.fail('oxlint linted no file')
  return array(whole['diagnostics'], where.key('diagnostics')).map((value, at) =>
    diagnostic(value, where.key('diagnostics').item(at)),
  )
}

function diagnostic(value: unknown, where: Where): LintFinding {
  const d = object(value, where)
  const labels = Array.isArray(d['labels']) ? d['labels'] : []
  const label: unknown = labels[0]
  const span = isJsonObject(label) && isJsonObject(label['span']) ? label['span'] : {}
  return {
    file: text(d['filename'], where.key('filename')),
    rule: d['code'] === undefined ? NO_RULE : text(d['code'], where.key('code')),
    line: span['line'] === undefined ? undefined : integer(span['line'], where.key('labels[0].span.line'), 1),
    message: text(d['message'], where.key('message')),
  }
}

// A block comment may start its directive on a later line (`/*` then a newline), so \s spans lines.
const DIRECTIVE = /(?:\/\/|\/\*)\s*((?:eslint|oxlint)-(?:disable|enable)(?:-next-line|-line)?\b[^\n*]*)/g

/** Each disable comment in a file's text, as a finding of DIRECTIVE_RULE, on the line its directive starts. */
export function disableComments(file: string, source: string): LintFinding[] {
  return [...source.matchAll(DIRECTIVE)].map((match) => {
    const directive = match[1] ?? ''
    const at = match.index + match[0].length - directive.length
    return {
      file,
      rule: DIRECTIVE_RULE,
      line: source.slice(0, at).split('\n').length,
      message: `\`${directive.trim()}\` turns lint off where the baseline cannot count it; fix the finding instead`,
    }
  })
}

/** The oxlint configs besides the root's, among the repository's files. */
/** An ignore file oxlint reads by default beside the root config: its patterns would hide files from the gate. */
export function ignoreFiles(files: readonly string[]): string[] {
  return files
    .filter((file) => file === '.eslintignore')
    .map((file) => `${file}: oxlint reads it and skips what it lists; keep ignores in .oxlintrc.json ignorePatterns`)
}

export function nestedConfigs(files: readonly string[]): string[] {
  return files
    .filter((file) => /(?:^|\/)(?:\.oxlintrc\.jsonc?|oxlint\.config\.[cm]?[jt]s)$/.test(file) && file.includes('/'))
    .map(
      (file) =>
        `${file}: oxlint runs with --disable-nested-config, so it would be ignored; put its rules in an override of the root .oxlintrc.json`,
    )
}

/**
 * What in the root config (as `oxlint --print-config` resolves it) could loosen the rules for some files: an override
 * that turns a rule off or down, re-sets a rule the root sets, or changes plugins, environments or globals. An override
 * may only add rules, as errors.
 */
export function looseningOverrides(printed: string): string[] {
  const where = new Where('oxlint --print-config')
  const config = object(parseJson(printed, where), where)
  const root = object(config['rules'] ?? {}, where.key('rules'))
  const overrides = config['overrides'] === undefined ? [] : array(config['overrides'], where.key('overrides'))
  const setBefore = new Set<string>()
  return overrides.flatMap((value, at) => {
    const w = where.key('overrides').item(at)
    const override = object(value, w)
    const files = strings(override['files'], w.key('files')).join(', ')
    const changed = ['plugins', 'env', 'globals'].filter((key) => override[key] !== undefined && override[key] !== null)
    const rules = Object.entries(object(override['rules'] ?? {}, w.key('rules')))
    return [
      ...changed.map((key) => `the override for ${files} sets ${key}; an override may only add rules`),
      ...rules.flatMap(([rule, setting]) => {
        // A later override wins where both match, so a second setting of one rule could undo the first.
        if (setBefore.has(rule)) return [`the override for ${files} sets ${rule} again; set each rule in one override`]
        setBefore.add(rule)
        if (rule in root)
          return [`the override for ${files} re-sets ${rule}, which the root sets; an override may only add rules`]
        const severity: unknown = Array.isArray(setting) ? setting[0] : setting
        return severity === 'deny'
          ? []
          : [`the override for ${files} sets ${rule} to ${String(severity)}; an override adds rules as errors`]
      }),
    ]
  })
}

/** Source and test files of the workspaces that the root config's ignorePatterns keep from oxlint. */
export function ignoredSources(printed: string, files: readonly string[]): string[] {
  return files.filter(ignoredBy(printed)).map((file) => `${file}: ignorePatterns in .oxlintrc.json keep oxlint from it`)
}

/**
 * Whether the printed config's ignorePatterns keep oxlint from a file (relative to the root). oxlint reads them the
 * way git reads .gitignore: a pattern without a slash but at its end matches a name at any depth, one ending in a
 * slash matches a directory and everything in it, and one with a slash elsewhere is anchored at the root.
 */
export function ignoredBy(printed: string): (file: string) => boolean {
  const where = new Where('oxlint --print-config')
  const config = object(parseJson(printed, where), where)
  const patterns =
    config['ignorePatterns'] === undefined ? [] : strings(config['ignorePatterns'], where.key('ignorePatterns'))
  const globs = patterns.flatMap(gitignoreGlobs)
  return (file) => globs.some((glob) => matchesGlob(file, glob))
}

/** The globs a gitignore pattern stands for. */
function gitignoreGlobs(pattern: string): string[] {
  const body = pattern.replace(/\/$/, '').replace(/^\//, '')
  const anchored = pattern.replace(/\/$/, '').includes('/')
  const base = anchored ? body : `**/${body}`
  return [base, `${base}/**`]
}

const findingKey = (f: { readonly file: string; readonly rule: string }): string => `${f.file}\n${f.rule}`

/**
 * Each finding pairs with one unit of an entry's count. A migration lets an entry's units follow its file's code to the
 * files the code went to, for findings of the same rule.
 */
export function judgeLint(
  findings: readonly LintFinding[],
  baseline: LintBaseline,
  migration: WorkspaceMigration,
): Verdict<LintBaseline> {
  const units = baseline.findings.flatMap((entry) => Array.from({ length: entry.count }, () => entry))
  const moved = (f: LintFinding, e: LintEntry): boolean =>
    f.rule === e.rule && filesMovedTo(migration, e.file).includes(f.file)
  const { unexcused, pairs, moved: movedPairs, unused } = pairUp(findings, findingKey, units, findingKey, moved)
  const adopted = migration.adopt ? unexcused : []
  const counted = counts([...pairs.map(([f]) => f), ...adopted])
  const allowed = new Map(baseline.findings.map((e) => [findingKey(e), e.count]))
  const worse = groups(unexcused.filter((f) => !adopted.includes(f))).flatMap((group) => {
    const limit = allowed.get(findingKey(group[0]))
    if (limit === undefined) return group.map(shown)
    // An exact key pairs first, so a group is unexcused only once its entry's every unit is paired.
    const total = group.length + limit
    return [
      `${group[0].file} ${group[0].rule}: ${plural(total)}, baseline is ${String(limit)}`,
      ...group.map((f) => `  ${shown(f)}`),
    ]
  })
  const stale = baseline.findings.flatMap((e) => {
    const left = unused.filter((u) => u === e).length
    if (left === 0) return []
    const now = e.count - left
    return [
      now === 0
        ? `${e.file} ${e.rule}: none now, drop it from the baseline`
        : `${e.file} ${e.rule}: ${plural(now)}, better than its baseline ${String(e.count)}`,
    ]
  })
  const tightened = [...counted].map(([at, count]) => {
    const [file = '', rule = ''] = at.split('\n')
    return { file, rule, count }
  })
  return {
    worse,
    stale,
    tightened: { findings: tightened },
    migrated: [
      ...[...tally(movedPairs.map(([f, e]) => `${e.file} -> ${f.file} ${f.rule}`))]
        .sort(([a], [b]) => compare(a, b))
        .map(([move, n]) => `${move}: ${plural(n)}`),
      ...[...counts(adopted)].map(([at, n]) => `adopted: ${at.replace('\n', ' ')}: ${plural(n)}`),
    ],
  }
}

function counts(findings: readonly LintFinding[]): Map<string, number> {
  return tally(findings.map(findingKey))
}

/** How many times each key occurs. */
function tally(keys: readonly string[]): Map<string, number> {
  const map = new Map<string, number>()
  for (const key of keys) map.set(key, (map.get(key) ?? 0) + 1)
  return map
}

/** Findings by file and rule, each group non-empty. */
function groups(findings: readonly LintFinding[]): [LintFinding, ...LintFinding[]][] {
  const by = new Map<string, [LintFinding, ...LintFinding[]]>()
  for (const finding of findings) {
    const known = by.get(findingKey(finding))
    if (known === undefined) by.set(findingKey(finding), [finding])
    else known.push(finding)
  }
  return [...by.values()]
}

function shown(f: LintFinding): string {
  return `${f.file}${f.line === undefined ? '' : `:${String(f.line)}`} ${f.rule}: ${f.message}`
}

function plural(count: number): string {
  return `${String(count)} finding${count === 1 ? '' : 's'}`
}

const SOURCE = 'quality/lint-baseline.json'

export function parseLintBaseline(json: string | undefined): LintBaseline {
  if (json === undefined) return { findings: [] }
  const where = new Where(SOURCE)
  const whole = object(parseJson(json, where), where, ['findings'])
  return {
    findings: array(whole['findings'], where.key('findings')).map((value, at) => {
      const w = where.key('findings').item(at)
      const entry = object(value, w, ['file', 'rule', 'count'])
      return {
        file: filled(entry['file'], w.key('file')),
        rule: filled(entry['rule'], w.key('rule')),
        count: integer(entry['count'], w.key('count'), 1),
      }
    }),
  }
}

export function serializeLintBaseline(baseline: LintBaseline): string | undefined {
  return serializeList('findings', baseline.findings, findingKey)
}
