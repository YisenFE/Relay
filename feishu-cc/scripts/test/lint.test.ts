import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DIRECTIVE_RULE,
  disableComments,
  ignoredSources,
  judgeLint,
  looseningOverrides,
  nestedConfigs,
  parseLintBaseline,
  readLint,
  serializeLintBaseline,
  ignoreFiles,
  ignoredBy,
} from '../src/lint.ts'
import { noMigration, type WorkspaceMigration } from '../src/migration.ts'

/** oxlint -f json output with one diagnostic per [file, rule, line]. */
function output(diagnostics: [string, string, number][], files = 3): string {
  return JSON.stringify({
    diagnostics: diagnostics.map(([filename, code, line]) => ({
      message: `${code} message`,
      code,
      severity: 'error',
      filename,
      labels: [{ span: { offset: 0, length: 1, line, column: 1 } }],
    })),
    number_of_files: files,
    number_of_rules: 138,
  })
}

const ANY = 'typescript(no-explicit-any)'
const BANG = 'typescript(no-non-null-assertion)'

test("oxlint's report reads back as file, rule, line and message; a diagnostic without a label has no line", () => {
  assert.deepEqual(readLint(output([['packages/k/src/a.ts', ANY, 3]])), [
    { file: 'packages/k/src/a.ts', rule: ANY, line: 3, message: `${ANY} message` },
  ])
  const unlabelled = JSON.stringify({
    diagnostics: [{ message: 'm', code: 'c', filename: 'a.ts' }],
    number_of_files: 1,
  })
  assert.deepEqual(readLint(unlabelled), [{ file: 'a.ts', rule: 'c', line: undefined, message: 'm' }])
  const atLine = (line: number): string =>
    JSON.stringify({
      diagnostics: [{ message: 'm', code: 'c', filename: 'a.ts', labels: [{ span: { line } }] }],
      number_of_files: 1,
    })
  assert.equal(readLint(atLine(1))[0]?.line, 1)
  assert.throws(() => readLint(atLine(0)), /labels\[0\]\.span\.line: must be an integer of at least 1/)
})

test('a diagnostic that names no rule, as for a file oxlint cannot parse, is a finding all the same', () => {
  const unparsed = JSON.stringify({
    diagnostics: [{ message: 'Expected `,`', filename: 'a.ts', labels: [{ span: { line: 13 } }] }],
    number_of_files: 1,
  })
  assert.deepEqual(readLint(unparsed), [{ file: 'a.ts', rule: 'oxlint(no rule)', line: 13, message: 'Expected `,`' }])
})

test('a report that linted no file, or is not oxlint JSON, is refused rather than judged clean', () => {
  assert.throws(() => readLint(output([], 0)), /linted no file/)
  for (const bad of [
    '',
    'Found 0 warnings',
    '[]',
    '{"number_of_files": 1}',
    '{"diagnostics": [{"code": 1}], "number_of_files": 1}',
  ]) {
    assert.throws(() => readLint(bad), /oxlint report/, bad)
  }
})

const finding = (file: string, rule: string, line: number) => ({ file, rule, line, message: `${rule} message` })
const entry = (file: string, rule: string, count: number) => ({ file, rule, count })
const judge = (
  findings: ReturnType<typeof finding>[],
  entries: ReturnType<typeof entry>[],
  migration = noMigration(),
) => judgeLint(findings, { findings: entries }, migration)

test('findings with no baseline entry are worse, each with its line', () => {
  assert.deepEqual(judge([finding('src/a.ts', ANY, 3), finding('src/a.ts', ANY, 9)], []).worse, [
    `src/a.ts:3 ${ANY}: ${ANY} message`,
    `src/a.ts:9 ${ANY}: ${ANY} message`,
  ])
})

test('a file may keep up to its recorded count of a rule; more is worse and lists them all', () => {
  const findings = [finding('src/a.ts', ANY, 1), finding('src/a.ts', ANY, 2), finding('src/a.ts', BANG, 5)]
  assert.deepEqual(judge(findings, [entry('src/a.ts', ANY, 2), entry('src/a.ts', BANG, 1)]), {
    worse: [],
    stale: [],
    tightened: { findings: [entry('src/a.ts', ANY, 2), entry('src/a.ts', BANG, 1)] },
    migrated: [],
  })
  assert.deepEqual(judge(findings, [entry('src/a.ts', ANY, 1), entry('src/a.ts', BANG, 1)]).worse, [
    `src/a.ts ${ANY}: 2 findings, baseline is 1`,
    `  src/a.ts:2 ${ANY}: ${ANY} message`,
  ])
})

test('fewer findings than recorded, or none, are stale; the tightened baseline holds the current counts', () => {
  const verdict = judge([finding('src/a.ts', ANY, 1)], [entry('src/a.ts', ANY, 3), entry('src/b.ts', ANY, 1)])
  assert.deepEqual(verdict.stale, [
    `src/a.ts ${ANY}: 1 finding, better than its baseline 3`,
    `src/b.ts ${ANY}: none now, drop it from the baseline`,
  ])
  assert.deepEqual(verdict.tightened, { findings: [entry('src/a.ts', ANY, 1)] })
})

test("through a migration, a file's allowance follows its code to the files it went to, for the same rule", () => {
  const split: WorkspaceMigration = {
    moves: [{ from: { file: 'src/big.ts' }, to: [{ file: 'src/a.ts' }, { file: 'src/b.ts' }] }],
    adopt: false,
    survivors: [],
  }
  const findings = [
    finding('src/a.ts', ANY, 1),
    finding('src/b.ts', ANY, 1),
    finding('src/b.ts', ANY, 2),
    finding('src/b.ts', BANG, 1),
  ]
  const verdict = judge(findings, [entry('src/big.ts', ANY, 3)], split)
  assert.deepEqual(verdict.worse, [`src/b.ts:1 ${BANG}: ${BANG} message`])
  assert.deepEqual(verdict.migrated, [
    `src/big.ts -> src/a.ts ${ANY}: 1 finding`,
    `src/big.ts -> src/b.ts ${ANY}: 2 findings`,
  ])
  assert.deepEqual(judge(findings.slice(0, 3), [entry('src/big.ts', ANY, 2)], split).worse.length, 1)
  // A unit left over never excuses a finding of another rule.
  assert.deepEqual(judge(findings, [entry('src/big.ts', ANY, 4)], split).worse, [`src/b.ts:1 ${BANG}: ${BANG} message`])
  const adopted = judge([finding('src/a.ts', ANY, 1)], [], { moves: [], adopt: true, survivors: [] })
  assert.deepEqual(adopted.tightened, { findings: [entry('src/a.ts', ANY, 1)] })
  assert.deepEqual(adopted.migrated, [`adopted: src/a.ts ${ANY}: 1 finding`])
})

// Built in two parts, so that the gate's own scan of this file does not count them.
const OX = 'oxlint-'
const ES = 'eslint-'

test('a disable comment is placed on its line, counting from the first character', () => {
  assert.deepEqual(
    disableComments('src/a.ts', `\n// ${OX}disable`).map((f) => f.line),
    [2],
  )
})

test('every disable comment is a finding of its own rule, whatever the tool and form', () => {
  const source = [
    `// ${OX}disable-next-line eslint/complexity`,
    'const a = 1',
    `const b: any = 2 /* ${ES}disable-line typescript/no-explicit-any */`,
    `/* ${OX}disable */`,
    `/* ${ES}enable */`,
    `const text = 'no comment: ${OX}disable'`,
    '/*',
    `   ${ES}disable no-console`,
    '*/',
  ].join('\n')
  assert.deepEqual(
    disableComments('src/a.ts', source).map((f) => [f.line, f.rule, f.message]),
    [
      [
        1,
        DIRECTIVE_RULE,
        `\`${OX}disable-next-line eslint/complexity\` turns lint off where the baseline cannot count it; fix the finding instead`,
      ],
      [
        3,
        DIRECTIVE_RULE,
        `\`${ES}disable-line typescript/no-explicit-any\` turns lint off where the baseline cannot count it; fix the finding instead`,
      ],
      [
        4,
        DIRECTIVE_RULE,
        `\`${OX}disable\` turns lint off where the baseline cannot count it; fix the finding instead`,
      ],
      [5, DIRECTIVE_RULE, `\`${ES}enable\` turns lint off where the baseline cannot count it; fix the finding instead`],
      [
        8,
        DIRECTIVE_RULE,
        `\`${ES}disable no-console\` turns lint off where the baseline cannot count it; fix the finding instead`,
      ],
    ],
  )
})

test('an oxlint config besides the root one is refused', () => {
  assert.deepEqual(
    nestedConfigs(['.oxlintrc.json', 'packages/mod/.oxlintrc.json', 'a/b/oxlint.config.ts', 'src/oxlintrc.ts']),
    [
      'packages/mod/.oxlintrc.json: oxlint runs with --disable-nested-config, so it would be ignored; put its rules in an override of the root .oxlintrc.json',
      'a/b/oxlint.config.ts: oxlint runs with --disable-nested-config, so it would be ignored; put its rules in an override of the root .oxlintrc.json',
    ],
  )
})

/** `oxlint --print-config` output with these root rules and overrides. */
const printed = (overrides: unknown[], ignorePatterns: string[] = []): string =>
  JSON.stringify({ rules: { complexity: ['deny', { max: 9 }], 'no-debugger': 'deny' }, overrides, ignorePatterns })

test('an override may only add rules, as errors: no turning off, down or re-setting, no plugins, env or globals', () => {
  const stricter = {
    files: ['packages/mod/src/**/*.ts'],
    env: null,
    globals: null,
    plugins: null,
    rules: { 'no-restricted-globals': ['deny', 'process'] },
  }
  assert.deepEqual(looseningOverrides(printed([stricter])), [])
  assert.deepEqual(
    looseningOverrides(
      printed([
        { files: ['a/**'], rules: { complexity: 'allow' } },
        { files: ['b/**'], rules: { 'no-console': 'warn' } },
        { files: ['c/**'], rules: { complexity: ['deny', { max: 30 }] } },
        { files: ['d/**'], plugins: ['eslint'], env: { node: true }, rules: {} },
      ]),
    ),
    [
      'the override for a/** re-sets complexity, which the root sets; an override may only add rules',
      'the override for b/** sets no-console to warn; an override adds rules as errors',
      'the override for c/** sets complexity again; set each rule in one override',
      'the override for d/** sets plugins; an override may only add rules',
      'the override for d/** sets env; an override may only add rules',
    ],
  )
  // A later override wins where both match: this one would undo the ban for one file.
  const undo = { ...stricter, files: ['packages/mod/src/fs.ts'], rules: { 'no-restricted-globals': ['deny', 'never'] } }
  assert.deepEqual(looseningOverrides(printed([stricter, undo])), [
    'the override for packages/mod/src/fs.ts sets no-restricted-globals again; set each rule in one override',
  ])
})

test('an ignore file oxlint reads beside the root config is refused', () => {
  assert.deepEqual(ignoreFiles(['.eslintignore', 'packages/a/.eslintignore', 'src/a.ts']), [
    '.eslintignore: oxlint reads it and skips what it lists; keep ignores in .oxlintrc.json ignorePatterns',
  ])
})

test('ignorePatterns may not keep oxlint from a source or test file, read the way git reads .gitignore', () => {
  assert.deepEqual(
    ignoredSources(printed([], ['docs/**', '**/target/**']), ['packages/a/src/x.ts', 'packages/a/src/target/y.ts']),
    ['packages/a/src/target/y.ts: ignorePatterns in .oxlintrc.json keep oxlint from it'],
  )
  const files = [
    'packages/a/src/k.gen.ts',
    'packages/a/src/internal/x.ts',
    'packages/b/src/internal/y.ts',
    'packages/a/src/z.ts',
  ]
  const ignored = (pattern: string): string[] => files.filter(ignoredBy(printed([], [pattern])))
  assert.deepEqual(ignored('*.gen.ts'), ['packages/a/src/k.gen.ts'])
  assert.deepEqual(ignored('internal'), ['packages/a/src/internal/x.ts', 'packages/b/src/internal/y.ts'])
  assert.deepEqual(ignored('internal/'), ['packages/a/src/internal/x.ts', 'packages/b/src/internal/y.ts'])
  assert.deepEqual(ignored('packages/a/src/internal/'), ['packages/a/src/internal/x.ts'])
  assert.deepEqual(ignored('/packages/b/src'), ['packages/b/src/internal/y.ts'])
})

test('the baseline file round-trips, sorted by file and rule; an empty one is no file', () => {
  const entries = [entry('src/b.ts', ANY, 1), entry('src/a.ts', BANG, 2), entry('src/a.ts', ANY, 1)]
  assert.deepEqual(parseLintBaseline(serializeLintBaseline({ findings: entries })).findings, [
    entries[2],
    entries[1],
    entries[0],
  ])
  assert.equal(serializeLintBaseline({ findings: [] }), undefined)
  for (const bad of [
    '{"findings": [{"file": "a", "rule": "r", "count": 0}]}',
    '{"findings": [{"file": "a", "rule": "r"}]}',
    '[]',
  ]) {
    assert.throws(() => parseLintBaseline(bad), /lint-baseline/, bad)
  }
})
