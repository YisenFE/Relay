// What node --test reports, as the gate reads it. main/gate-reporter.ts is a node test reporter that writes one JSON line
// per test and suite: its file, its name with the names of the suites around it, and how it ended. From those lines
// the test step finds what was not tested: a test file or suite that defines no test, and every test whose result does
// not count (marked skip, todo or expectFailure in the code, or cancelled) that quality/gate.json does not name with a
// reason. The mutator step reads which test files a failed run failed in.

import { array, object, oneOf, parseJson, text, Where } from './parse.ts'

const STATUSES = ['passed', 'failed', 'skipped', 'todo', 'expected to fail', 'cancelled'] as const
export type Status = (typeof STATUSES)[number]

export interface TestRecord {
  /** Relative to the directory the tests ran in. */
  readonly file: string
  /** The names of the enclosing suites, then its own. */
  readonly path: readonly string[]
  readonly type: 'test' | 'suite'
  readonly status: Status
  /** The first line of the error of a failed test. */
  readonly error?: string
}

/** The part of a node test runner event (test:pass, test:fail) the reporter reads. */
export interface TestEvent {
  readonly type: string
  readonly data: {
    readonly name: string
    readonly nesting: number
    readonly file?: string
    readonly skip?: unknown
    readonly todo?: unknown
    /** `{ expectFailure: true }`: node reports the test passed when it fails. */
    readonly expectFailure?: unknown
    readonly details?: {
      readonly type?: string
      readonly error?: { readonly failureType?: string; readonly cause?: unknown; readonly message?: string }
    }
  }
}

/**
 * Builds records from the runner's events. node reports a test after the tests inside it, so each finished test waits
 * at its depth until the one around it finishes and gives it the rest of its name.
 */
export class Recorder {
  /** Finished tests by depth, waiting for the test around them; their paths grow as it gives them its name. */
  private readonly waiting: (Omit<TestRecord, 'path'> & { readonly path: string[] })[][] = []
  private readonly cwd: string

  constructor(cwd: string) {
    this.cwd = cwd
  }

  /** The records an event completes: none until a top-level test or suite ends. */
  add(event: TestEvent): TestRecord[] {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') return []
    const { data } = event
    const inner = this.waiting[data.nesting + 1] ?? []
    this.waiting[data.nesting + 1] = []
    for (const record of inner) record.path.unshift(data.name)
    const own = {
      file: relativeTo(this.cwd, data.file ?? ''),
      path: [data.name],
      type: kind(data.details?.type),
      status: status(event),
      ...failure(event),
    }
    if (data.nesting === 0) return [own, ...inner]
    ;(this.waiting[data.nesting] ??= []).push(own, ...inner)
    return []
  }
}

function relativeTo(cwd: string, file: string): string {
  return file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file
}

function kind(type: string | undefined): TestRecord['type'] {
  return type === 'suite' ? 'suite' : 'test'
}

/** The marks a test can carry in the code, in the order node lets them win, with the status each gives. */
const MARKS = [
  ['todo', 'todo'],
  ['skip', 'skipped'],
  ['expectFailure', 'expected to fail'],
] as const

function status(event: TestEvent): Status {
  const { data } = event
  const mark = MARKS.find(([field]) => data[field] !== undefined && data[field] !== false)
  if (mark !== undefined) return mark[1]
  if (event.type === 'test:pass') return 'passed'
  return data.details?.error?.failureType === 'cancelledByParent' ? 'cancelled' : 'failed'
}

function failure(event: TestEvent): { error?: string } {
  if (event.type !== 'test:fail') return {}
  const error = event.data.details?.error
  const cause = error?.cause
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : error?.message
  return message === undefined ? {} : { error: message.split('\n')[0] ?? '' }
}

/** The records as main/gate-reporter.ts writes them: one JSON line each. */
export function jsonLines(records: readonly TestRecord[]): string {
  return records.map((record) => `${JSON.stringify(record)}\n`).join('')
}

/** The JSON lines main/gate-reporter.ts wrote. */
export function parseRecords(lines: string, source: string): TestRecord[] {
  return lines
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line, at) => {
      const where = new Where(source).item(at)
      const r = object(parseJson(line, where), where, ['file', 'path', 'type', 'status', 'error'])
      return {
        file: text(r['file'], where.key('file')),
        path: array(r['path'], where.key('path')).map((name, n) => text(name, where.key('path').item(n))),
        type: oneOf(r['type'], ['test', 'suite'], where.key('type')),
        status: oneOf(r['status'], STATUSES, where.key('status')),
        ...(r['error'] === undefined ? {} : { error: text(r['error'], where.key('error')) }),
      }
    })
}

/** How a test is named in quality/gate.json: `<file> > <suite> > <test>`. */
export function testName(record: TestRecord): string {
  return [record.file, ...record.path].join(' > ')
}

/**
 * What the records show was not tested. node reports a test file that defines no test as one passing test named after
 * the file. `uncounted` names the tests whose result may not count, each with its reason.
 */
export function testGaps(records: readonly TestRecord[], uncounted: ReadonlyMap<string, string>): string[] {
  const tests = records.filter((r) => r.type === 'test')
  const emptyFiles = tests.filter((r) => r.path.length === 1 && r.path[0] === r.file)
  const real = tests.filter((r) => !emptyFiles.includes(r))
  const emptySuites = records.filter(
    (s) =>
      s.type === 'suite' && !real.some((t) => t.file === s.file && s.path.every((name, at) => t.path[at] === name)),
  )
  const notCounting = real.filter((r) => r.status !== 'passed' && r.status !== 'failed')
  const marked = new Set(notCounting.map(testName))
  return [
    ...(real.some((r) => r.status === 'passed') ? [] : ['no test passed']),
    ...emptyFiles.map((r) => `${r.file} defines no tests`),
    ...emptySuites.map((s) => `${testName(s)}: a suite that defines no tests`),
    ...notCounting
      .filter((r) => !uncounted.has(testName(r)))
      .map(
        (r) =>
          `${testName(r)}: ${r.status}, so its result does not count; fix it, or name it in test.uncounted of quality/gate.json with the reason`,
      ),
    ...[...uncounted.keys()]
      .filter((name) => !marked.has(name))
      .map(
        (name) =>
          `quality/gate.json test.uncounted names ${name}, which is not skipped, todo, expected to fail or cancelled now`,
      ),
  ]
}

/** The test files with a failed test, and a line for each failure: what a killed mutant failed. */
export function failures(records: readonly TestRecord[]): { readonly files: string[]; readonly why: string[] } {
  const failed = records.filter((r) => r.status === 'failed' && r.type === 'test')
  return {
    files: [...new Set(failed.map((r) => r.file))],
    why: failed.map((r) => `✖ ${testName(r)}${r.error === undefined ? '' : `: ${r.error}`}`),
  }
}
