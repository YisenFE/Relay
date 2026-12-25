// The gates behind npm run check, in order. The per-workspace gates run inside each workspace: the directory crapper
// and mutator name functions from.

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { catalogShare } from './budget.ts'
import { CATALOG, judgeCatalog, parseCatalogReport, parseSurvivors, serializeSurvivors, SURVIVORS } from './catalog.ts'
import {
  bin,
  bytesIn,
  eachWorkspace,
  fresh,
  inProcess,
  report,
  runFiles,
  scoredFunctions,
  settle,
  sources,
  tool,
  TOOL_VIEW,
  workspaceMigration,
  workspaceScope,
  type Context,
  type Workspace,
} from './context.ts'
import { judgeCoverage, parseCoverageBaseline, readLcov, serializeCoverageBaseline } from './coverage.ts'
import { judgeCrap, parseCrapBaseline, readCrap, serializeCrapBaseline } from './crap.ts'
import { DRY_THRESHOLD, judgeDuplicates, parseDryBaseline, readDuplicates, serializeDryBaseline } from './dry.ts'
import { parseEdn } from './edn.ts'
import { nodeTestArgs, type Project } from './gate-config.ts'
import { mergeLcov } from './lcov.ts'
import {
  disableComments,
  ignoreFiles,
  ignoredBy,
  ignoredSources,
  judgeLint,
  looseningOverrides,
  nestedConfigs,
  parseLintBaseline,
  readLint,
  serializeLintBaseline,
  type LintFinding,
} from './lint.ts'
import { foreignResolved } from './lockfile.ts'
import {
  codeInNoWorkspace,
  codeOutside,
  escapingImports,
  foreignScripts,
  judgeUnmeasured,
  parseToolView,
  parseUnmeasuredBaseline,
  serializeUnmeasuredBaseline,
  unlistedPackages,
  unmeasuredCode,
  unseenFiles,
} from './measured.ts'
import { noMigration } from './migration.ts'
import { mutatorStep } from './mutator-step.ts'
import { ShapeError } from './parse.ts'
import { catalogFiles } from './scope.ts'
import { parseRecords, testGaps } from './tests.ts'

export interface Step {
  readonly name: string
  /** Steps whose results this one reads; choosing this step runs them first. */
  readonly needs: readonly string[]
  /** fast: in every check, run before each commit. full: only in npm run check:full, since it takes minutes. */
  readonly level: 'fast' | 'full'
  readonly run: (ctx: Context) => boolean
}

const TOOLS_MANIFEST = 'scripts/quality-tools.txt'
const REPORTER = 'scripts/src/main/gate-reporter.ts'
const SCRIPTS = '{src,test}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'

/** Runs a step's judging, turning outside data in the wrong shape into a finding instead of a crash. */
function guarded(what: string, step: (ctx: Context) => boolean): (ctx: Context) => boolean {
  return (ctx) => {
    try {
      return step(ctx)
    } catch (error) {
      if (!(error instanceof ShapeError)) throw error
      return report(ctx, what, [error.message])
    }
  }
}

// --- the steps ------------------------------------------------------------------------------------------------------

function lockfileStep(ctx: Context): boolean {
  const text = ctx.effects.read(join(ctx.root, 'package-lock.json'))
  if (text === undefined) return report(ctx, 'lockfile', ['no package-lock.json'])
  return report(ctx, 'lockfile', foreignResolved(text))
}

/** The tools must be the ones scripts/install-tools.sh installed from the current manifest. */
function toolsStep(ctx: Context): boolean {
  const manifest = ctx.effects.read(join(ctx.root, TOOLS_MANIFEST))
  if (manifest === undefined) return report(ctx, 'tools', [`no ${TOOLS_MANIFEST}`])
  const installed = ctx.effects.read(join(ctx.root, '.tools', 'manifest.sha256'))?.trim()
  if (installed === createHash('sha256').update(manifest).digest('hex')) return true
  return report(ctx, 'tools', [`not installed from the current ${TOOLS_MANIFEST}: run npm run tools:install`])
}

/**
 * Every project of every workspace runs, so that one that fails does not hide what the next reports. A project that
 * needs a file the repository does not hold is skipped, saying so, while that file is not on disk; the full check's
 * record names it.
 */
function typecheckStep(ctx: Context): boolean {
  return eachWorkspace(ctx, (ws) => ws.config.typecheck.map((p) => typecheckProject(ctx, ws, p)).every(Boolean))
}

function typecheckProject(ctx: Context, ws: Workspace, p: Project): boolean {
  if (p.needs !== undefined && !ctx.effects.exists(join(ws.dir, p.needs))) {
    ctx.effects.log(`  typecheck: ${join(ws.path, p.project)} skipped: ${p.needs} is not there (${String(p.reason)})`)
    ctx.skipped.push({ workspace: ws.path, project: p.project, needs: p.needs })
    return true
  }
  return ctx.effects.run(bin(ctx, 'tsc'), ['-p', join(ws.dir, p.project)], ctx.root) === 0
}

/** The repository's files as git sees them (tracked, and untracked ones it does not ignore) that are still on disk. */
function repositoryFiles(ctx: Context): string[] | undefined {
  const listed = ctx.effects.capture(
    'git',
    ['-c', 'core.quotePath=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    ctx.root,
  )
  if (listed.status !== 0) return undefined
  return [...new Set(listed.stdout.split('\0'))].filter(
    (file) => file !== '' && ctx.effects.exists(join(ctx.root, file)),
  )
}

/**
 * --type-aware hands the rules that need types to oxlint-tsgolint. Every diagnostic, warning or error, and every
 * disable comment is a finding, judged per workspace against its quality/lint-baseline.json; one outside every
 * workspace is never excused. The root config is checked first: it is the only one oxlint reads.
 */
function lintStep(ctx: Context): boolean {
  const oxlint = bin(ctx, 'oxlint')
  const printed = ctx.effects.capture(oxlint, ['--print-config'], ctx.root).stdout
  const files = repositoryFiles(ctx)
  if (files === undefined) return report(ctx, 'lint', ['git ls-files failed, so the files to scan cannot be listed'])
  const ignored = ignoredBy(printed)
  const inWorkspaces = ctx.workspaces.flatMap((ws) =>
    ctx.effects.glob(SCRIPTS, ws.dir).map((file) => `${ws.path}/${file}`),
  )
  const config = [
    ...nestedConfigs(files),
    ...ignoreFiles(files),
    ...looseningOverrides(printed),
    ...ignoredSources(printed, inWorkspaces),
  ]
  if (!report(ctx, 'lint', config)) return false
  const { stdout } = ctx.effects.capture(
    oxlint,
    ['--type-aware', '--disable-nested-config', '--format', 'json'],
    ctx.root,
  )
  const comments = files
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !file.split('/').includes('node_modules') && !ignored(file))
    .flatMap((file) => disableComments(file, ctx.effects.read(join(ctx.root, file)) ?? ''))
  const findings = [...readLint(stdout), ...comments]
  const inside = (workspace: string, f: LintFinding): boolean => f.file.startsWith(`${workspace}/`)
  const judged = eachWorkspace(ctx, (ws) => {
    const own = findings
      .filter((f) => inside(ws.path, f))
      .map((f) => ({ ...f, file: f.file.slice(ws.path.length + 1) }))
    const baseline = {
      path: join(ws.dir, 'quality', 'lint-baseline.json'),
      parse: parseLintBaseline,
      serialize: serializeLintBaseline,
    }
    return settle(ctx, 'lint', baseline, workspaceMigration(ctx, ws.path), (b, m) => judgeLint(own, b, m))
  })
  const outside = findings.filter((f) => !ctx.workspaces.some((ws) => inside(ws.path, f)))
  return report(ctx, 'lint', judgeLint(outside, { findings: [] }, noMigration()).worse) && judged
}

/** Check only: the gate never rewrites files. `npm run format` applies the formatting. */
function formatStep(ctx: Context): boolean {
  return ctx.effects.run(bin(ctx, 'oxfmt'), ['--check'], ctx.root) === 0
}

/** measured.ts: every source file and every piece of code is measured by the tools; every package is a workspace. */
function measuredStep(ctx: Context): boolean {
  const view = ctx.effects.capture(
    join(ctx.root, '.tools', 'venv', 'bin', 'python'),
    ['-I', join(ctx.root, 'scripts', 'tool-view.py'), ctx.root, ...ctx.workspaces.map((ws) => ws.path)],
    ctx.root,
  )
  if (view.status !== 0) return report(ctx, 'measured', [`scripts/tool-view.py exited ${String(view.status)}`])
  ctx.effects.write(join(ctx.root, TOOL_VIEW), view.stdout)
  const files = parseToolView(view.stdout)
  const listed = repositoryFiles(ctx)
  if (listed === undefined)
    return report(ctx, 'measured', ['git ls-files failed, so the files outside src/ cannot be listed'])
  const workspaces = ctx.workspaces.map((ws) => ws.path)
  const packages = report(ctx, 'measured', [
    ...unlistedPackages(ctx.effects.glob('packages/*/package.json', ctx.root), workspaces),
    ...codeInNoWorkspace(listed, workspaces),
  ])
  const judged = eachWorkspace(ctx, (ws) => {
    const viewed = files.get(ws.path) ?? []
    const read = bytesIn(ctx, ws.dir)
    const own = ws.config.catalog ? [CATALOG] : []
    const mine = listed.flatMap((file) => (file.startsWith(`${ws.path}/`) ? [file.slice(ws.path.length + 1)] : []))
    const sourceTexts = mine
      .filter((file) => /^src\/.*\.[cm]?ts$/.test(file))
      .map((path) => ({ path, text: ctx.effects.read(join(ws.dir, path)) ?? '' }))
    const shapes = [
      ...escapingImports(sourceTexts),
      ...unseenFiles(viewed),
      ...foreignScripts(ctx.effects.glob(SCRIPTS, ws.dir)),
      ...codeOutside(mine, ws.config.outside, own),
    ].map((f) => `${ws.path}: ${f}`)
    const baseline = {
      path: join(ws.dir, 'quality', 'unmeasured-baseline.json'),
      parse: parseUnmeasuredBaseline,
      serialize: serializeUnmeasuredBaseline,
    }
    const found = unmeasuredCode(viewed, read)
    const seen = report(ctx, 'measured', shapes)
    return (
      settle(ctx, 'measured', baseline, workspaceMigration(ctx, ws.path), (b, m) => judgeUnmeasured(found, b, m)) &&
      seen
    )
  })
  return packages && judged
}

/**
 * Plans each catalog (catalog.ts): every find text occurs once, every listed survivor names a mutant. A workspace has
 * a catalog exactly when its quality/gate.json says so, so deleting one is a decision the file records.
 */
function catalogPlanStep(ctx: Context): boolean {
  return eachWorkspace(ctx, (ws) => {
    const files = [CATALOG, SURVIVORS].filter((file) => ctx.effects.read(join(ws.dir, file)) !== undefined)
    if (!ws.config.catalog) {
      if (files.length === 0) return true
      return report(ctx, 'catalog-plan', [
        `${ws.path} has ${files.join(' and ')}, but its quality/gate.json does not set "catalog": true`,
      ])
    }
    if (!files.includes(CATALOG))
      return report(ctx, 'catalog-plan', [
        `${ws.path}: quality/gate.json sets "catalog": true, but there is no ${CATALOG}`,
      ])
    const json = inProcess(ctx, ws, 'catalog-plan', { kind: 'catalog', copies: 1, run: false })
    if (json === undefined) return false
    const { problems, mutants } = parseCatalogReport(json)
    if (
      !report(
        ctx,
        'catalog-plan',
        problems.map((p) => `${ws.path}: ${p}`),
      )
    )
      return false
    ctx.effects.log(`  catalog-plan: ${ws.path}: ${String(mutants.length)} mutants, each find text found once`)
    return true
  })
}

function testStep(ctx: Context): boolean {
  return eachWorkspace(ctx, (ws) => {
    const files = runFiles(ctx, ws, ws.config.test, 'test', 'test')
    if (files === undefined) return false
    ctx.effects.emptyDir(join(ws.dir, 'coverage'))
    const args = nodeTestArgs(ws.config, ws.config.test, [
      '--experimental-test-coverage',
      '--test-coverage-include=src/**',
      '--test-reporter=spec',
      '--test-reporter-destination=stdout',
      '--test-reporter=lcov',
      '--test-reporter-destination=coverage/node.lcov',
      `--test-reporter=${join(ctx.root, REPORTER)}`,
      '--test-reporter-destination=coverage/tests.jsonl',
      ...files,
    ])
    if (ctx.effects.run(process.execPath, args, ws.dir) !== 0) return false
    // One record per source file, for crapper, mutator and the coverage step (lcov.ts says why Node writes several).
    const lcov = ctx.effects.read(join(ws.dir, 'coverage', 'node.lcov'))
    if (lcov !== undefined) ctx.effects.write(join(ws.dir, 'coverage', 'lcov.info'), mergeLcov(lcov))
    const records = ctx.effects.read(join(ws.dir, 'coverage', 'tests.jsonl'))
    if (records === undefined) return report(ctx, 'test', [`${ws.path}: the test reporter wrote nothing`])
    const gaps = testGaps(parseRecords(records, `${ws.path}/coverage/tests.jsonl`), ws.config.test.uncounted)
    return report(
      ctx,
      'test',
      gaps.map((gap) => `${ws.path}: ${gap}`),
    )
  })
}

function coverageStep(ctx: Context): boolean {
  return eachWorkspace(ctx, (ws) => {
    const lcov = ctx.effects.read(join(ws.dir, 'coverage', 'lcov.info'))
    if (lcov === undefined) return report(ctx, 'coverage', [`${ws.path}: no coverage report`])
    const functions = scoredFunctions(ctx, ws, 'coverage')
    if (functions === undefined) return false
    const files = ctx.effects.glob('src/**/*.ts', ws.dir)
    const baseline = {
      path: join(ws.dir, 'quality', 'coverage-baseline.json'),
      parse: parseCoverageBaseline,
      serialize: serializeCoverageBaseline,
    }
    return settle(ctx, 'coverage', baseline, workspaceMigration(ctx, ws.path), (b, m) =>
      judgeCoverage(readLcov(lcov), files, functions, b, m),
    )
  })
}

function crapperStep(ctx: Context): boolean {
  return eachWorkspace(ctx, (ws) => {
    const functions = scoredFunctions(ctx, ws, 'crapper')
    if (sources(ctx, ws, 'crapper') === undefined || functions === undefined) return false
    const edn = fresh(
      ctx,
      join(ws.dir, '.metrics', 'crap.edn'),
      tool(ctx, 'crapper'),
      ['--use-existing-coverage', 'src'],
      ws.dir,
    )
    if (!edn.ok) return report(ctx, 'crapper', [edn.problem])
    const baseline = {
      path: join(ws.dir, 'quality', 'crap-baseline.json'),
      parse: parseCrapBaseline,
      serialize: serializeCrapBaseline,
    }
    const entries = readCrap(parseEdn(edn.text), functions)
    return settle(ctx, 'crapper', baseline, workspaceMigration(ctx, ws.path), (b, m) => judgeCrap(entries, b, m))
  })
}

/** Once over every workspace's src, so that duplicates across workspaces count. */
function dryerStep(ctx: Context): boolean {
  const args = ['--threshold', String(DRY_THRESHOLD), ...ctx.workspaces.map((ws) => `${ws.path}/src`)]
  const edn = fresh(ctx, join(ctx.root, '.metrics', 'dry.edn'), tool(ctx, 'dryer'), args, ctx.root)
  if (!edn.ok) return report(ctx, 'dryer', [edn.problem])
  const baseline = {
    path: join(ctx.root, 'quality', 'dry-baseline.json'),
    parse: parseDryBaseline,
    serialize: serializeDryBaseline,
  }
  const duplicates = readDuplicates(parseEdn(edn.text))
  return settle(ctx, 'dryer', baseline, workspaceMigration(ctx, ''), (b, m) => judgeDuplicates(duplicates, b, m))
}

/**
 * Runs the hand-written mutation catalog of each workspace that has one (catalog.ts); with --changed, the mutants that
 * edit a file in scope (scope.ts).
 */
function catalogStep(ctx: Context): boolean {
  return eachWorkspace(ctx, (ws: Workspace) => {
    if (!ws.config.catalog) {
      ctx.effects.log(`  catalog: ${ws.path}: no catalog (its quality/gate.json does not set "catalog": true)`)
      return true
    }
    const copies = ws.config.mutator.workers
    const share = ctx.budget === undefined ? {} : { concurrency: catalogShare(ctx.budget, copies) }
    const only = catalogFiles(workspaceScope(ctx, ws))
    const scoped = only === undefined ? {} : { only }
    const json = inProcess(ctx, ws, 'catalog', { kind: 'catalog', copies, run: true, ...share, ...scoped })
    if (json === undefined) return false
    const catalog = parseCatalogReport(json)
    const survivors = { path: join(ws.dir, SURVIVORS), parse: parseSurvivors, serialize: serializeSurvivors }
    return settle(ctx, 'catalog', survivors, noMigration(), (b) => judgeCatalog(catalog, b))
  })
}

/** The steps in gate order. A function, so that the table is code the tools measure like any other. */
function gateSteps(): readonly Step[] {
  return [
    { name: 'lockfile', needs: [], level: 'fast', run: lockfileStep },
    { name: 'tools', needs: [], level: 'fast', run: toolsStep },
    { name: 'typecheck', needs: [], level: 'fast', run: typecheckStep },
    { name: 'lint', needs: [], level: 'fast', run: guarded('lint', lintStep) },
    { name: 'format', needs: [], level: 'fast', run: formatStep },
    { name: 'measured', needs: ['tools'], level: 'fast', run: guarded('measured', measuredStep) },
    { name: 'catalog-plan', needs: [], level: 'fast', run: guarded('catalog-plan', catalogPlanStep) },
    { name: 'test', needs: [], level: 'fast', run: guarded('test', testStep) },
    { name: 'coverage', needs: ['test', 'measured'], level: 'fast', run: guarded('coverage', coverageStep) },
    { name: 'crapper', needs: ['tools', 'test', 'measured'], level: 'fast', run: guarded('crapper', crapperStep) },
    { name: 'dryer', needs: ['tools'], level: 'fast', run: guarded('dryer', dryerStep) },
    { name: 'mutator', needs: ['tools', 'test', 'measured'], level: 'full', run: guarded('mutator', mutatorStep) },
    { name: 'catalog', needs: [], level: 'full', run: guarded('catalog', catalogStep) },
  ]
}

export const STEPS = gateSteps()
