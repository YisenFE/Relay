// This package's mutants for its ticket's independent review (implementation map, Notes, closing step 2). The format and
// how they run: feishu-cc's scripts/src/catalog.ts (CONTRIBUTING.md, "The mutation catalog"). Run: npm run check -- catalog
import { readdirSync } from 'node:fs'

// Every behaviour test file. The tarball test only guards packaging, so it runs for package.json mutants alone; the
// known-by-design tests are `todo` (they fail on purpose and can kill nothing), so they only add noise to the report.
const BEHAVIOUR = readdirSync(new URL('./test/', import.meta.url))
  .filter((f) => f.endsWith('.test.ts') && !['tarball.test.ts', 'known-by-design.test.ts'].includes(f))
  .sort()
const TARBALL = ['tarball.test.ts']

// Each mutant runs its tests with a per-test timeout and --test-force-exit: a mutant that hangs a call or leaves a timer
// running would otherwise hold the test process until the runner's time limit (60 times the unmutated run of the same
// command, at least 300 s).
const RUN = (files) => [
  'node',
  '--conditions=dreamux-source',
  '--test',
  '--test-timeout=30000',
  '--test-force-exit',
  ...files.map((f) => `test/${f}`),
]
// A mutant that makes the kernel loop for good on settled promises starves the event loop of every test file that
// reaches the loop, so no timeout in those files fires and the whole suite runs into the runner's limit. Such a mutant
// runs bounded.test.ts alone, whose tests run those scenarios in worker threads and fail their bound by assertion.
const BOUNDED = ['bounded.test.ts']
// LC-failed-retried retries a failed plugin on every evaluation: in the whole suite, each test whose setup fails every
// time keeps its process activating it until the heap runs out. It runs failed-not-retried.test.ts alone, whose setup
// fails only once, so the retrying kernel stops on the second run and the test fails by assertion in the same thread.
const NOT_RETRIED = ['failed-not-retried.test.ts']
const at = (file) => (id, note, find, replace) => ({ id, note, file, find, replace, run: RUN(BEHAVIOUR) })
const rt = at('src/runtime.ts')
const ex = at('src/explain.ts')
const kd = at('src/kinds.ts')
const spin = (id, note, find, replace) => ({ ...rt(id, note, find, replace), run: RUN(BOUNDED) })
const api = at('src/api.ts')
const ord = at('src/order.ts')
const sp = at('src/spec.ts')
const st = at('src/state.ts')
const pkg = (id, note, find, replace) => ({ id, note, file: 'package.json', find, replace, run: RUN(TARBALL) })
const multi = (id, note, file, edits) => ({
  id,
  note,
  edits: edits.map(([find, replace]) => ({ file, find, replace })),
  run: RUN(BEHAVIOUR),
})

const CALL_TIMEOUT =
  "if (options?.timeout !== undefined) {\n      const t = setTimeout(() => {\n        ctrl.abort(\n          this.error('TIMEOUT', `${label} timed out after ${String(options.timeout)}ms`, {\n            hook: label,\n            scope: node.info.path,\n            phase: 'call',\n          }),\n        )\n      }, options.timeout)"
const withDefaultCallTimeout = (ms) =>
  `{\n      const ms = options?.timeout ?? ${ms}\n      const t = setTimeout(() => {\n        ctrl.abort(\n          this.error('TIMEOUT', \`\${label} timed out after \${String(ms)}ms\`, {\n            hook: label,\n            scope: node.info.path,\n            phase: 'call',\n          }),\n        )\n      }, ms)`
const DISPOSE_LINE = '    if (f.dispose) await bounded(`dispose(${reason})`, () => f.dispose!(reason))\n'
const RELEASE_ABORT =
  "f.ctrl.abort(\n      this.error('ABORTED', `${name} @ ${f.node.info.path} disposed (${reason})`, {\n        plugin: name,\n        scope: f.node.info.path,\n        phase: 'dispose',\n      }),\n    )"
const SOFT_EXCUSE = 'if (!pub?.rec.live && publisherOptional(live.spec.optional, t.hook.id, pub?.rec.name)) continue'
const OPTIONAL_HOOK = "(o.kind === 'hook' && o.id === hook)"
const OPTIONAL_PUBLISHER = "(o.kind === 'plugin' && o.id === publisher)"
const CLOSE_LINE =
  "    for (const r of f.resources.reverse())\n      if (--r.cell.holders === 0 && r.close) await bounded(`close of resource '${r.key}'`, () => r.close!(r.cell.value))\n"

export default [
  // ------------------------------------------------------------------ defaults (spec 3.4, 15.2 Q3): a default changed during the move
  rt(
    'D-setup-default-short',
    'setupTimeoutMs default 10 s becomes 1 ms',
    'this.setupMs = o.setupTimeoutMs ?? 10_000',
    'this.setupMs = o.setupTimeoutMs ?? 1',
  ),
  rt(
    'D-setup-default-long',
    'setupTimeoutMs default 10 s becomes 60 s',
    'this.setupMs = o.setupTimeoutMs ?? 10_000',
    'this.setupMs = o.setupTimeoutMs ?? 60_000',
  ),
  rt(
    'D-setup-option-ignored',
    'setupTimeoutMs option is ignored; always 10 s',
    'this.setupMs = o.setupTimeoutMs ?? 10_000',
    'this.setupMs = 10_000 + 0 * (o.setupTimeoutMs ?? 0)',
  ),
  rt(
    'D-drain-default-short',
    'drainTimeoutMs default 5 s becomes 0',
    'this.drainMs = o.drainTimeoutMs ?? 5000',
    'this.drainMs = o.drainTimeoutMs ?? 0',
  ),
  rt(
    'D-drain-default-long',
    'drainTimeoutMs default 5 s becomes 60 s',
    'this.drainMs = o.drainTimeoutMs ?? 5000',
    'this.drainMs = o.drainTimeoutMs ?? 60_000',
  ),
  rt(
    'D-drain-reads-dispose-option',
    'drain bound reads disposeTimeoutMs',
    'this.drainMs = o.drainTimeoutMs ?? 5000',
    'this.drainMs = o.disposeTimeoutMs ?? 5000',
  ),
  rt(
    'D-dispose-default-short',
    'disposeTimeoutMs default 5 s becomes 0',
    'this.disposeMs = o.disposeTimeoutMs ?? 5000',
    'this.disposeMs = o.disposeTimeoutMs ?? 0',
  ),
  rt(
    'D-dispose-default-long',
    'disposeTimeoutMs default 5 s becomes 60 s',
    'this.disposeMs = o.disposeTimeoutMs ?? 5000',
    'this.disposeMs = o.disposeTimeoutMs ?? 60_000',
  ),
  rt(
    'D-dispose-reads-drain-option',
    'dispose bound reads drainTimeoutMs',
    'this.disposeMs = o.disposeTimeoutMs ?? 5000',
    'this.disposeMs = o.drainTimeoutMs ?? 5000',
  ),
  rt(
    'D-call-default-timeout-short',
    'a default call timeout of 1 ms appears (spec: none)',
    CALL_TIMEOUT,
    withDefaultCallTimeout(1),
  ),
  rt(
    'D-call-default-timeout-long',
    'a default call timeout of 30 s appears (spec: none)',
    CALL_TIMEOUT,
    withDefaultCallTimeout(30_000),
  ),
  rt(
    'D-onError-default-silent',
    'default onError swallows errors instead of console.error',
    'this.sink =\n      o.onError?.bind(o) ??\n      ((e) => {\n        console.error(e)\n      })',
    'this.sink = o.onError?.bind(o) ?? ((e) => void e)',
  ),
  rt(
    'D-onError-unbound',
    "the host's onError runs on the kernel's runtime object, not on the options it is a method of",
    'o.onError?.bind(o) ??',
    'o.onError ??',
  ),

  // ------------------------------------------------------------------ packaging: works only inside the workspace
  pkg(
    'P-import-wrong-file',
    'exports import points at dist/runtime.js',
    '"import": "./dist/index.js"',
    '"import": "./dist/runtime.js"',
  ),
  pkg(
    'P-import-src',
    'exports import points at src/index.ts (not published)',
    '"import": "./dist/index.js"',
    '"import": "./src/index.ts"',
  ),
  pkg(
    'P-types-wrong-file',
    'exports types points at dist/api.d.ts',
    '"types": "./dist/index.d.ts"',
    '"types": "./dist/api.d.ts"',
  ),
  pkg('P-files-no-dist', 'files publishes src instead of dist', '"files": [\n    "dist",', '"files": [\n    "src",'),
  pkg('P-type-commonjs', 'package type becomes commonjs', '"type": "module",', '"type": "commonjs",'),
  pkg(
    'P-prepack-no-build',
    'prepack no longer builds dist',
    '"prepack": "tsc -b tsconfig.build.json --force"',
    '"prepack": "node -e 0"',
  ),
  // Since implementation ticket 05 every entry ends with `default` (for require()); the mutant moves it first, onto src/.
  {
    id: 'P-default-condition-first',
    note: 'the source condition becomes default, before import',
    run: RUN(TARBALL),
    edits: [
      { file: 'package.json', find: '"dreamux-source": "./src/index.ts",', replace: '"default": "./src/index.ts",' },
      { file: 'package.json', find: ',\n      "default": "./dist/index.js"', replace: '' },
    ],
  },
  pkg('P-tsbuildinfo-published', 'the build record is published', ',\n    "!dist/tsconfig.tsbuildinfo"', ''),

  // ------------------------------------------------------------------ api.ts: defineHost, factories, KernelError
  api(
    'A-reserved-plugin-fields-allowed',
    'defineHost accepts a member named like a plugin field (3.1)',
    "if (PLUGIN_FIELDS.has(key) || key === 'members' || key === 'plugin')\n      throw new TypeError(`host member '${key}' collides with a reserved name`)",
    "if (key === 'members' || key === 'plugin') throw new TypeError(`host member '${key}' collides with a reserved name`)",
  ),
  api(
    'A-reserved-members-plugin-allowed',
    "defineHost accepts members named 'members' or 'plugin' (3.1)",
    "if (PLUGIN_FIELDS.has(key) || key === 'members' || key === 'plugin')\n      throw new TypeError(`host member '${key}' collides with a reserved name`)",
    "if (PLUGIN_FIELDS.has(key)) throw new TypeError(`host member '${key}' collides with a reserved name`)",
  ),
  api(
    'A-reserved-dispose-dropped',
    "'dispose' is no longer a reserved host member name",
    "'setup',\n  'dispose',\n])",
    "'setup',\n])",
  ),
  api(
    'A-member-id-mismatch-allowed',
    'defineHost accepts a member whose key differs from its id',
    "if (m.id !== key)\n      throw new TypeError(`host member '${key}' has id '${m.id}'; host members must be keyed by their id`)",
    "if (!m.id) throw new TypeError(`host member '${key}' has id '${m.id}'; host members must be keyed by their id`)",
  ),
  api(
    'A-hook-empty-id',
    'hook factories accept an empty id',
    "if (typeof id !== 'string' || id === '') throw new TypeError(`a ${kind} hook",
    "if (typeof id !== 'string') throw new TypeError(`a ${kind} hook",
  ),
  api(
    'A-service-empty-id',
    'service() accepts an empty id',
    "if (typeof id !== 'string' || id === '') throw new TypeError('a service",
    "if (typeof id !== 'string') throw new TypeError('a service",
  ),
  api(
    'A-policy-first-report',
    "'first' defaults to report (5)",
    "(kind === 'waterfall' || kind === 'first' ? 'throw' : 'report')",
    "(kind === 'waterfall' ? 'throw' : 'report')",
  ),
  api(
    'A-policy-waterfall-report',
    "'waterfall' defaults to report (5)",
    "(kind === 'waterfall' || kind === 'first' ? 'throw' : 'report')",
    "(kind === 'first' ? 'throw' : 'report')",
  ),
  api(
    'A-policy-collect-throw',
    "'collect' defaults to throw (5)",
    "const defaultPolicy = (kind: Kind): ErrorPolicy => (kind === 'waterfall' || kind === 'first' ? 'throw' : 'report')",
    "const defaultPolicy = (kind: Kind): ErrorPolicy =>\n  kind === 'waterfall' || kind === 'first' || kind === 'collect' ? 'throw' : 'report'",
  ),
  api(
    'A-policy-notify-throw',
    "'notify' defaults to throw (5)",
    "const defaultPolicy = (kind: Kind): ErrorPolicy => (kind === 'waterfall' || kind === 'first' ? 'throw' : 'report')",
    "const defaultPolicy = (kind: Kind): ErrorPolicy =>\n  kind === 'waterfall' || kind === 'first' || kind === 'notify' ? 'throw' : 'report'",
  ),
  api(
    'A-policy-parallel-throw',
    "'parallel' defaults to throw (5)",
    "const defaultPolicy = (kind: Kind): ErrorPolicy => (kind === 'waterfall' || kind === 'first' ? 'throw' : 'report')",
    "const defaultPolicy = (kind: Kind): ErrorPolicy =>\n  kind === 'waterfall' || kind === 'first' || kind === 'parallel' ? 'throw' : 'report'",
  ),
  api(
    'A-policy-override-ignored',
    '{ errors } option is ignored (5, policy override)',
    'errors: o.errors ?? defaultPolicy(kind)',
    'errors: defaultPolicy(kind)',
  ),
  api(
    'A-with-drops-earlier-options',
    'h.with(a).with(b) forgets a',
    'with: (more) => derive({ ...options, ...more })',
    'with: (more) => derive({ ...more })',
  ),
  api(
    'A-with-earlier-wins',
    'h.with(a).with(b) lets a override b',
    'with: (more) => derive({ ...options, ...more })',
    'with: (more) => derive({ ...more, ...options })',
  ),
  api(
    'A-scope-parent-dropped',
    'scope(id, { parent }) forgets its parent kind (3.3)',
    'parent: o.parent,',
    'parent: o.parent && undefined,',
  ),
  api(
    'E-culprit-outermost',
    'culprit is the outermost frame, not the innermost plugin (X9b, B4)',
    'this.culprit = isKernelError(cause) && cause.culprit.plugin !== undefined ? cause.culprit : frame',
    'this.culprit = frame',
  ),
  api(
    'E-culprit-pluginless-cause',
    'a cause frame without a plugin becomes the culprit',
    'this.culprit = isKernelError(cause) && cause.culprit.plugin !== undefined ? cause.culprit : frame',
    'this.culprit = isKernelError(cause) ? cause.culprit : frame',
  ),
  api(
    'E-cause-dropped',
    'KernelError loses its cause (wrapped, never mutated)',
    'super(message, cause === undefined ? undefined : { cause })',
    'super(message)',
  ),
  api(
    'E-toJSON-no-culprit',
    'toJSON omits culprit',
    'phase: this.phase,\n      culprit: this.culprit,\n    }',
    'phase: this.phase,\n    }',
  ),

  // ------------------------------------------------------------------ order.ts: rank, tap order
  ord(
    'O-dep-edge-reversed',
    'a plugin-name dependency is ranked after its dependent',
    "if (dep.kind === 'plugin') edge(defs, out, dep.id, name)",
    "if (dep.kind === 'plugin') edge(defs, out, name, dep.id)",
  ),
  ord(
    'O-service-edge-dropped',
    'a service provider is not ranked before its consumer (7)',
    'edge(defs, out, provider.get(dep.id), name)',
    'edge(defs, out, undefined, name)',
  ),
  ord(
    'O-optional-no-edges',
    'optional entries add no rank edges (7)',
    'for (const dep of [...d.deps, ...d.optional]) {',
    'for (const dep of [...d.deps]) {',
  ),
  ord(
    'O-after-reversed',
    "after: ['x'] puts x last",
    'for (const a of d.after) edge(defs, out, a, name)',
    'for (const a of d.after) edge(defs, out, name, a)',
  ),
  ord(
    'O-before-reversed',
    "before: ['y'] puts y first",
    'for (const b of d.before) edge(defs, out, name, b)',
    'for (const b of d.before) edge(defs, out, b, name)',
  ),
  ord(
    'O-before-ignored',
    'before edges are dropped',
    'for (const b of d.before) edge(defs, out, name, b)',
    'for (const b of d.before) void b',
  ),
  ord(
    'G13-tiebreak-insertion',
    'rank ties broken by install order, not by name (K4, X7)',
    'ready.sort()',
    'ready.sort(() => 0)',
  ),
  ord(
    'O-cycle-undetected',
    'a cycle is not detected; its plugins drop out of the order',
    'if (order.length === defs.size) return { order }',
    'if (order.length <= defs.size) return { order }',
  ),
  ord(
    'O-cycle-names-leftover',
    'CYCLE names every leftover plugin, not the loop',
    'return { order, cycle: [n, ...path.slice(path.indexOf(n) + 1), n] }',
    'return { order, cycle: [first([...left].sort()), ...[...left].sort().slice(1)] }',
  ),
  ord(
    'O-uninstalled-edge-crashes',
    'an edge from a name that is not installed is not ignored',
    'if (from && from !== to && defs.has(from) && defs.has(to))',
    'if (from && from !== to && defs.has(to))',
  ),
  ord(
    'O-rank-before-group',
    'plugin rank sorts before the pre/normal/post group',
    'a.group - b.group || a.rank - b.rank || a.depth - b.depth',
    'a.rank - b.rank || a.group - b.group || a.depth - b.depth',
  ),
  ord(
    'O-depth-inner-first',
    'inner scopes run before outer ones',
    'a.group - b.group || a.rank - b.rank || a.depth - b.depth',
    'a.group - b.group || a.rank - b.rank || b.depth - a.depth',
  ),
  rt(
    'O-declaration-reversed',
    'the taps of one fragment are kept in reverse declaration order',
    'frag.taps.push({',
    'frag.taps.unshift({',
  ),
  ord(
    'O-no-rank',
    'plugin rank does not order taps',
    'a.group - b.group || a.rank - b.rank || a.depth - b.depth',
    'a.group - b.group || a.depth - b.depth',
  ),
  ord(
    'X7b-after-edges-lose',
    'an after edge no longer beats pre/post',
    'const mustPrecede = (a: Ordered, b: Ordered) =>\n  a.plugin !== b.plugin && (a.before.includes(b.plugin) || b.after.includes(a.plugin))',
    'const mustPrecede = (a: Ordered, b: Ordered) => a.plugin !== b.plugin && a.before.includes(b.plugin)',
  ),
  ord(
    'X7b-before-edges-lose',
    'a before edge no longer beats pre/post',
    'const mustPrecede = (a: Ordered, b: Ordered) =>\n  a.plugin !== b.plugin && (a.before.includes(b.plugin) || b.after.includes(a.plugin))',
    'const mustPrecede = (a: Ordered, b: Ordered) => a.plugin !== b.plugin && b.after.includes(a.plugin)',
  ),
  ord(
    'X7b-edges-never-reorder',
    'named edges never beat pre/post (13.4)',
    'if (!sorted.some((a) => sorted.some((b) => mustPrecede(b, a) && byKey(b, a) > 0))) return sorted',
    'if (sorted.length >= 0 || !sorted.some((a) => sorted.some((b) => mustPrecede(b, a) && byKey(b, a) > 0))) return sorted',
  ),

  // ------------------------------------------------------------------ runtime.ts: errors and attribution (9)
  rt(
    'E-same-frame-rewrapped',
    'an error crossing its own frame is wrapped again (9.1)',
    'if (isKernelError(e) && e.plugin === plugin && e.hook === hook && e.scope === node.info.path && e.phase === phase)',
    'if (\n      isKernelError(e) &&\n      e.plugin === plugin &&\n      e.hook === hook &&\n      e.scope === node.info.path &&\n      e.phase === phase &&\n      !phase\n    )',
  ),
  rt(
    'E-blame-every-frame',
    'every frame an error crosses is blamed, not only the innermost',
    'if (!isKernelError(e)) this.blame(plugin, message(e))',
    'this.blame(plugin, message(e))',
  ),
  rt(
    'E-blame-never',
    'plugin errors are never counted in explain()',
    'if (!isKernelError(e)) this.blame(plugin, message(e))',
    'if (!isKernelError(e) && !plugin) this.blame(plugin, message(e))',
  ),
  rt('E-HANDLER-code', 'a handler failure is INVALID instead of HANDLER', "'HANDLER',", "'INVALID',"),
  rt(
    'E-UNKNOWN_PLUGIN-code',
    'an unknown plugin name is INVALID instead of UNKNOWN_PLUGIN',
    "if (!r)\n      throw this.error('UNKNOWN_PLUGIN', `no installed plugin named ${name}`, { plugin: name, phase: 'lifecycle' })",
    "if (!r) throw this.error('INVALID', `no installed plugin named ${name}`, { plugin: name, phase: 'lifecycle' })",
  ),
  rt(
    'E-TIMEOUT-reported-as-ABORTED',
    'a call timeout rejects with ABORTED',
    'return this.error(reason.code, reason.message, frame, reason)',
    "return this.error('ABORTED', reason.message, frame, reason)",
  ),
  rt(
    'E-TIMEOUT-setup-code',
    'a setup timeout is ABORTED instead of TIMEOUT',
    "const timeout = this.error(\n      'TIMEOUT',\n      `${g.rec.name} setup @ ${node.info.path} did not settle within ${String(this.setupMs)}ms`,",
    "const timeout = this.error(\n      'ABORTED',\n      `${g.rec.name} setup @ ${node.info.path} did not settle within ${String(this.setupMs)}ms`,",
  ),
  rt(
    'E-TIMEOUT-dispose-code',
    'a dispose timeout is ABORTED instead of TIMEOUT',
    "this.error(\n              'TIMEOUT',\n              `${what} of ${name} @ ${f.node.info.path} did not settle within ${String(this.disposeMs)}ms; abandoned`,",
    "this.error(\n              'ABORTED',\n              `${what} of ${name} @ ${f.node.info.path} did not settle within ${String(this.disposeMs)}ms; abandoned`,",
  ),
  rt(
    'E-ABORTED-caller-code',
    'a caller-signal abort rejects with TIMEOUT',
    "return this.error(\n      'ABORTED',\n      `${label} was aborted while ${plugin} was handling it: ${message(reason)}`,",
    "return this.error(\n      'TIMEOUT',\n      `${label} was aborted while ${plugin} was handling it: ${message(reason)}`,",
  ),
  rt(
    'E-ABORTED-drain-code',
    'a drain-timeout abort is TIMEOUT instead of ABORTED (8.2)',
    "this.error('ABORTED', `${c.hook} aborted after ${String(this.drainMs)}ms drain: ${why}`, {",
    "this.error('TIMEOUT', `${c.hook} aborted after ${String(this.drainMs)}ms drain: ${why}`, {",
  ),
  rt(
    'E-late-resource-code',
    'a resource arriving after abandonment is INVALID, not ABORTED',
    "? this.error(\n            'ABORTED',\n            `${name}: resource '${key}' arrived after its setup @ ${frag.node.info.path} ended unbuilt (it failed, or was taken while it ran)`,",
    "? this.error(\n            'INVALID',\n            `${name}: resource '${key}' arrived after its setup @ ${frag.node.info.path} ended unbuilt (it failed, or was taken while it ran)`,",
  ),
  rt(
    'E-UNKNOWN_HOOK-code',
    'a hook nobody publishes is NOT_OWNER instead of UNKNOWN_HOOK',
    "throw this.error('UNKNOWN_HOOK', `cannot call ${h.id}: no installed plugin publishes it`, frame)",
    "throw this.error('NOT_OWNER', `cannot call ${h.id}: no installed plugin publishes it`, frame)",
  ),
  rt(
    'E-INACTIVE-code',
    'no visible provider is STALE instead of INACTIVE',
    "return this.error('INACTIVE',",
    "return this.error('STALE',",
  ),
  rt(
    'E-INACTIVE-no-state',
    'INACTIVE no longer says the provider state',
    '? `provider ${r.name} is ${this.idle(r)}`',
    '? `provider ${r.name} is unavailable`',
  ),
  rt(
    'E-UPGRADE_FAILED-code',
    'a failed upgrade rejects with ACTIVATION_FAILED',
    "'UPGRADE_FAILED',",
    "'ACTIVATION_FAILED',",
  ),
  rt(
    'E-ACTIVATION_FAILED-code',
    'a failed activation is reported as UPGRADE_FAILED',
    "const err = this.error(\n        'ACTIVATION_FAILED',\n        `activation of ${rec.name}@${rec.spec.version} failed and was rolled back: ${message(e)}`,",
    "const err = this.error(\n        'UPGRADE_FAILED',\n        `activation of ${rec.name}@${rec.spec.version} failed and was rolled back: ${message(e)}`,",
  ),
  rt(
    'E-ACTIVATION_FAILED-resolves',
    'use() resolves with a failed status instead of rejecting',
    'if (failed)',
    'if (failed && !failed.name)',
  ),
  rt(
    'E-ACTIVATION-not-reported',
    'a failed activation is not reported to onError',
    '      rec.failed = rec.lastError = err.message\n      this.onError(err)\n',
    '      rec.failed = rec.lastError = err.message\n',
  ),

  // ------------------------------------------------------------------ lifecycle serialization (3.5, G7, G15, R4, R7, R12)
  rt(
    'G7-REENTRANT-off',
    'a lifecycle request from a lifecycle handler waits for itself',
    'if (outer && !outer.done)',
    'if (outer && !outer.done && !what)',
  ),
  rt(
    'G7-REENTRANT-after-done',
    'a request made after the outer operation finished is REENTRANT',
    'if (outer && !outer.done)',
    'if (outer)',
  ),
  rt(
    'R12-use-after-close-waits',
    'use()/enable() after root.close() wait for retirements before rejecting',
    'if (reviving.length && closing(this.root))',
    'if (reviving.length && closing(this.root) && !this.retirements.size)',
  ),
  rt(
    'R7-no-prequeue-wait',
    'the G15 wait happens only inside the queue',
    'for (const n of reviving)\n      while (!this.plugins.get(n)?.live && this.involving(n).length) await Promise.all(this.involving(n))',
    'for (const n of reviving) void n',
  ),
  rt(
    'G15-waits-for-live-upgrades',
    "the pre-queue wait also waits for a live plugin's old generations",
    'for (const n of reviving)\n      while (!this.plugins.get(n)?.live && this.involving(n).length) await Promise.all(this.involving(n))',
    'for (const n of reviving) while (this.involving(n).length) await Promise.all(this.involving(n))',
  ),
  rt(
    'G15-no-inqueue-wait',
    'activation does not wait for a retirement that began after the pre-queue wait (15.1.17)',
    'while (this.involving(rec.name).length) await Promise.all(this.involving(rec.name))',
    'void this.involving',
  ),
  multi('G15-no-waits', 're-activation never waits for its own retirement', 'src/runtime.ts', [
    [
      'for (const n of reviving)\n      while (!this.plugins.get(n)?.live && this.involving(n).length) await Promise.all(this.involving(n))',
      'for (const n of reviving) void n',
    ],
    ['while (this.involving(rec.name).length) await Promise.all(this.involving(rec.name))', 'void this.involving'],
  ]),
  rt(
    'G15-draining-not-tracked',
    'retirements are not tracked by name',
    'const r: Retirement = { names: new Set(names), frags, done }',
    'const r: Retirement = { names: new Set(), frags, done }',
  ),
  rt(
    'R4-remove-forgets-retirement',
    "remove() forgets the name's retirement, so use() does not wait",
    '        this.plugins.delete(name)\n',
    '        this.plugins.delete(name)\n        for (const r of this.retirements) (r.names as Set<string>).delete(name)\n',
  ),
  rt(
    'L-no-FIFO',
    'lifecycle operations are not serialized',
    'const run = this.queue',
    'const run = Promise.resolve(void this.queue)',
  ),
  rt(
    'L-queue-poisoned',
    'a failed operation rejects every later one',
    'this.queue = run.catch(() => undefined)',
    'this.queue = run',
  ),

  // ------------------------------------------------------------------ scopes (3.6, 6, G8, G10, G12)
  rt(
    'E-SCOPE_CLOSED-open-builds-first',
    'an open under a closed scope checks kind/parent/name before SCOPE_CLOSED (the loop still refuses before building)',
    'if (closing(parent))',
    'if (closing(parent) && !closing(parent))',
  ),
  rt(
    'S-unknown-kind-accepted',
    'an unknown scope kind opens (3.6 INVALID)',
    "if (!isKind(this.host.members[kind.id], 'scope'))",
    "if (!isKind(this.host.members[kind.id], 'scope') && !kind.id)",
  ),
  rt(
    'S-wrong-parent-accepted',
    'a scope opens under the wrong parent kind (3.3 INVALID)',
    'if (kind.parent && kind.parent.id !== parent.kind.id)',
    'if (kind.parent && !kind.parent.id)',
  ),
  rt(
    'S-reopen-name-allowed',
    'a scope name that is already open is not CONFLICT',
    'const taken = [...parent.children].some((c) => c.info.name === node.info.name)',
    "const taken = [...parent.children].some((c) => c.state === 'opening' && c.info.name === node.info.name)",
  ),
  rt(
    'S-concurrent-same-name',
    'two concurrent opens of one name both succeed',
    'const taken = [...parent.children].some((c) => c.info.name === node.info.name)',
    "const taken = [...parent.children].some((c) => c.state !== 'opening' && c.info.name === node.info.name)",
  ),
  rt(
    'S-default-name-repeats',
    'the default scope name does not advance',
    '`${kind.id}:${name ?? String(++this.seq)}`',
    '`${kind.id}:${name ?? String(this.seq)}`',
  ),
  rt(
    'K5-open-not-isolated',
    'one plugin failing its scope handler fails the whole open',
    "if (g.phase.status === 'live') node.failed.set(g.rec.name, err.message)\n    this.onError(err)",
    "if (g.phase.status === 'live') node.failed.set(g.rec.name, err.message)\n    throw err",
  ),
  rt(
    'K5-failure-not-listed',
    'an isolated scope failure is not listed in explain().scopes.failed',
    "if (g.phase.status === 'live') node.failed.set(g.rec.name, err.message)",
    "if (g.phase.status === 'live') void err.message",
  ),
  rt(
    'X4j-reported-twice',
    'a staging failure during an open is also reported by the open',
    "if (g.phase.status === 'staging' || g.phase.status === 'discarded') return",
    "if (g.phase.status === 'discarded') return",
  ),
  rt(
    'G12-open-builds-staging-without-parents',
    'an open builds a staging generation before its setup finished (X4h)',
    '!!g && !failed.has(g) && this.needs(g, node) && !this.fragOf(g, node) && this.parentsBuilt(g, node),',
    "!!g &&\n          !failed.has(g) &&\n          this.needs(g, node) &&\n          !this.fragOf(g, node) &&\n          (this.parentsBuilt(g, node) || g.phase.status === 'staging'),",
  ),
  rt(
    'G12-open-builds-below-failed-parent',
    'a live plugin whose parent handler failed is built below it (X4i)',
    '!!g && !failed.has(g) && this.needs(g, node) && !this.fragOf(g, node) && this.parentsBuilt(g, node),',
    "!!g &&\n          !failed.has(g) &&\n          this.needs(g, node) &&\n          !this.fragOf(g, node) &&\n          (this.parentsBuilt(g, node) || g.phase.status === 'live'),",
  ),
  rt(
    'G12-only-immediate-parent',
    'parents-first checks only the immediate parent',
    'for (let a = node.parent; a; a = a.parent)',
    'for (let a = node.parent; a; a = undefined)',
  ),
  rt(
    'G8-open-waits-for-lifecycle',
    'an open waits behind plugin lifecycle operations',
    '    parent.children.add(node) // opening: a close() of the parent reaches it, and takes what it has built so far\n    try {',
    '    parent.children.add(node) // opening: a close() of the parent reaches it, and takes what it has built so far\n    await this.queue\n    try {',
  ),
  spin(
    'G10-open-attaches-under-closed',
    'a scope whose parent closed while it opened is attached anyway',
    'if (closing(node))',
    'if (closing(node) && !closing(node))',
  ),
  spin(
    'G14-close-not-detached',
    'a closed scope stays in its parent',
    '    if (n.parent) n.parent.children.delete(n)',
    '    if (n.parent) void n',
  ),
  rt(
    'FX7-root-close-keeps-children',
    'root.close() leaves the closed scopes under the root',
    '    else n.children.clear()\n',
    '',
  ),
  spin(
    'S-root-close-keeps-plugins',
    'root.close() leaves plugins active, not disabled',
    'const live = rec.live\n    return pluginStatus({\n      closed: closing(this.root),\n      enabled: rec.enabled,\n      live: live !== undefined,',
    'const live = rec.live\n    return pluginStatus({\n      closed: false,\n      enabled: rec.enabled,\n      live: live !== undefined,',
  ),
  rt(
    'S-close-signal-not-aborted',
    'the scope signal never aborts on close',
    "() => {\n        for (const s of nodes)\n          s.ctrl.abort(this.error('ABORTED', `scope ${s.info.path} closed`, { scope: s.info.path, phase: 'lifecycle' }))",
    "() => {\n        for (const s of nodes.slice(0, 0))\n          s.ctrl.abort(this.error('ABORTED', `scope ${s.info.path} closed`, { scope: s.info.path, phase: 'lifecycle' }))",
  ),
  rt(
    'G11-dispose-shallowest-first',
    'fragments are disposed outermost first',
    'const deepestFirst = (a: Frag, b: Frag) => b.node.depth - a.node.depth ||',
    'const deepestFirst = (a: Frag, b: Frag) => a.node.depth - b.node.depth ||',
  ),
  rt(
    'G11-dispose-rank-order',
    'at one depth, dependencies are disposed before dependents',
    '|| b.gen.rec.rank - a.gen.rec.rank',
    '|| a.gen.rec.rank - b.gen.rec.rank',
  ),

  // ------------------------------------------------------------------ fragments: build, attach, timeouts (4.3, 8.2)
  spin(
    'G11-built-twice',
    'swap() builds a (generation, scope) again that it, or an open(), has built already',
    'if (!this.needs(g, node) || this.fragOf(g, node)) continue',
    'if (!this.needs(g, node)) continue',
  ),
  rt(
    'F-failed-generation-keeps-building',
    'a staging generation that failed keeps building elsewhere',
    'if (g.failure !== undefined) return Promise.reject(g.failure)',
    'if (g.failure !== undefined && !g.frags) return Promise.reject(g.failure)',
  ),
  rt(
    'G10-closing-scope-fails-upgrade',
    'a handler failing in a closing scope fails the upgrade',
    'if (failure?.error === timeout) this.onError(timeout)',
    "if (failure && g.phase.status === 'staging')\n        g.failure ??= this.attribute(failure.error, g.rec.name, undefined, node, 'setup')",
  ),
  rt(
    'G10-attach-into-closing',
    'close() skips a child still opening, so what that child builds is never disposed',
    'const nodes = [...this.subtree(n)].reverse()',
    'const nodes = [...this.live(n)].reverse()',
  ),
  rt(
    'G11-attach-retiring',
    'a generation that ends leaves its fragments still being built on the books, never disposed',
    'return [...g.frags].map((f) => this.take(f, reason))',
    "return [...g.frags].filter((f) => f.state === 'built').map((f) => this.take(f, reason))",
  ),
  rt(
    'F-attach-discarded',
    'a fragment taken while it was built is not cancelled, so it ends built, off the books',
    "      f.state = moveFragment(f.state, 'cancelled')\n",
    '',
  ),
  rt(
    'G4-previous-in-new-scope',
    'a scope opened during the upgrade offers previous (4.6)',
    "const prev =\n      g.phase.status === 'staging' && node.state !== 'opening' && g.rec.live ? this.fragOf(g.rec.live, node) : undefined",
    "const prev = g.phase.status === 'staging' && g.rec.live ? this.fragOf(g.rec.live, node) : undefined",
  ),
  rt(
    'G4-no-previous',
    'previous is never offered, so nothing is adopted',
    "const prev =\n      g.phase.status === 'staging' && node.state !== 'opening' && g.rec.live ? this.fragOf(g.rec.live, node) : undefined",
    "const prev = g.phase.status === 'staging' && node.state !== 'opening' && g.rec.live ? undefined : undefined",
  ),
  rt(
    'G9-setup-unbounded',
    'setup() and scope handlers are not bounded (X4c)',
    'out = await Promise.race([\n        run,\n        new Promise((_, reject) => {\n          timer = setTimeout(() => {\n            reject(timeout)\n          }, this.setupMs)\n        }),\n      ]).finally(() => {',
    'out = await run.finally(() => {',
  ),
  rt(
    'F-late-fragment-not-disposed',
    'a handler settling after its timeout keeps its fragment undisposed',
    "if (isFn(l?.dispose)) return l.dispose('rollback')",
    'if (isFn(l?.dispose)) return undefined',
  ),
  rt(
    'F-setup-signal-reason',
    'the setup signal aborts with ABORTED, not the timeout',
    '    frag.ctrl.abort(e)\n    const err = this.attribute(e, g.rec.name',
    '    const err = this.attribute(e, g.rec.name',
  ),
  rt(
    'F-invalid-fragment-dispose-skipped',
    'an invalid returned fragment is not disposed',
    'if (!frag.dispose && isFn(o?.dispose)) frag.dispose = o.dispose',
    'if (!frag.dispose && isFn(o?.dispose) && !o) frag.dispose = o.dispose',
  ),
  rt(
    'F-abandon-reason',
    "an abandoned fragment is disposed with 'close', not 'rollback'",
    "    await this.release(frag, 'rollback')\n    throw err",
    "    await this.release(frag, 'close')\n    throw err",
  ),
  rt(
    'G14-prev-retained',
    'a built fragment keeps a reference to its predecessor',
    '    } finally {\n      frag.prev = undefined\n    }',
    '    } finally {\n      void frag.prev\n    }',
  ),

  // ------------------------------------------------------------------ shapes (4.1, 4.2, 9.2 INVALID; M1, Q6a, X13)
  sp(
    'Q6a-array-message',
    "a plain array in 'taps' is not refused with the callback message",
    "if (!isFn(value)) bad(site, `'taps' is a callback",
    "if (!isFn(value) && !isList(value)) bad(site, `'taps' is a callback",
  ),
  sp(
    'M1-host-hook-in-taps',
    "a host hook listed in 'taps' is accepted",
    'if (Object.hasOwn(site.members, hook.id))',
    'if (Object.hasOwn(site.members, hook.id) && !hook)',
  ),
  sp(
    'SH-tap-entry-shape',
    "'taps' entries are not checked to come from tap()",
    "if (isKind(v, 'tap') && isHook(v['hook'])) return { hook: v['hook'], value: v['value'] }",
    "if (isObj(v)) return { hook: v['hook'] as AnyHook, value: v['value'] }",
  ),
  sp(
    'X13-binding-undeclared',
    "a binding of a service not in 'provides' is accepted",
    'if (!at.declared.includes(id)) bad(',
    'if (!at.declared.includes(id) && !id) bad(',
  ),
  sp(
    'SH-binding-twice',
    'a service bound twice in one scope is accepted',
    'if (at.bound.has(id) || at.into.services.has(id)) bad(',
    'if ((at.bound.has(id) || at.into.services.has(id)) && !id) bad(',
  ),
  sp(
    'X13-binding-missing-method',
    'a binding lacking a contract method is accepted',
    'if (missing.length) bad(',
    'if (missing.length > 99) bad(',
  ),
  sp(
    'SH-fragment-bare-token',
    'a fragment may list a bare service token in provides',
    'if (site.isPlugin && isService(p)) continue',
    'if (isService(p)) continue',
  ),
  sp(
    'SH-dispose-on-plugin',
    "'dispose' on the plugin object is accepted",
    'if (site.isPlugin)',
    'if (site.isPlugin && !site.isPlugin)',
  ),
  sp(
    'SH-dispose-not-fn',
    "a non-function 'dispose' is accepted",
    "return isFn(value) ? value : bad(site, `'dispose' must be a function`)",
    "return value ? (value as Callable) : bad(site, `'dispose' must be a function`)",
  ),
  sp(
    'SH-unknown-plugin-key',
    'an unknown key on the plugin object is accepted',
    "if (!PLUGIN_FIELDS.has(key)) bad(site, `unknown key '${key}' (not a host hook, scope kind or plugin field)`)",
    "if (!PLUGIN_FIELDS.has(key) && !site.isPlugin)\n      bad(site, `unknown key '${key}' (not a host hook, scope kind or plugin field)`)",
  ),
  sp(
    'SH-unknown-fragment-key',
    'an unknown key on a fragment is accepted',
    "if (!site.isPlugin) bad(site, `unknown key '${key}' (not a host hook or fragment field)`)",
    'if (!site.isPlugin) return',
  ),
  sp(
    'SH-scope-handler-not-fn',
    'a non-function scope handler is accepted',
    '} else scopes.set(key, isFn(value) ? value : bad(site, `scope handler',
    '} else scopes.set(key, value !== 0 ? (value as Callable) : bad(site, `scope handler',
  ),
  sp(
    'SH-fragment-not-object',
    'a handler returning a non-object is accepted',
    'return isObj(out)\n    ? readEntries(site, out, spec.provides, bound)',
    'return out !== null\n    ? readEntries(site, out as Obj, spec.provides, bound)',
  ),
  sp(
    'SH-order-invalid-accepted',
    'an unknown tap order is read as normal',
    "return order === 'post' ? 2 : bad(site, `order must be 'pre' or 'post'`)",
    "return order === 'post' ? 2 : 1",
  ),
  sp(
    'SH-order-pre-post-swapped',
    "'pre' runs last and 'post' first",
    "  if (order === 'pre') return 0\n  return order === 'post' ? 2 :",
    "  if (order === 'pre') return 2\n  return order === 'post' ? 0 :",
  ),
  sp(
    'SH-keyed-tap-object-accepted',
    'a keyed hook tapped with { handler } is read as a key record',
    "if (!isObj(value) || isFn(value['handler'])) bad(site, `${h.id} is keyed",
    'if (!isObj(value)) bad(site, `${h.id} is keyed',
  ),
  rt(
    'X7c-rank-frozen-at-build',
    'a tap keeps the rank it had when built (not recomputed at commit)',
    'get rank() {\n          return frag.gen.rec.rank\n        },',
    'rank: frag.gen.rec.rank,',
  ),
  rt(
    'X7b-tap-edges-dropped',
    "taps forget their plugin's before/after edges",
    'before: spec.before,\n        after: spec.after,',
    'before: spec.before.slice(0, 0),\n        after: spec.after.slice(0, 0),',
  ),
  sp(
    'SH-deps-entry-kind',
    'deps/optional entries of any kind are accepted',
    "return isService(d)\n    ? { kind: 'service', id: d.id }",
    "return isService(d) || typeof d !== 'number'\n    ? { kind: 'service', id: (d as Service).id }",
  ),
  sp(
    'SH-publishes-entry-kind',
    "non-hook 'publishes' entries are accepted",
    "if (!isHook(h)) return bad(site, `'publishes' entries",
    "if (!h) return bad(site, `'publishes' entries",
  ),

  // ------------------------------------------------------------------ resources (4.6, G4, R1, K5)
  rt(
    'G4-close-order-forward',
    'resources close in registration order, not reverse',
    'for (const r of f.resources.reverse())',
    'for (const r of f.resources)',
  ),
  {
    ...multi(
      'G4-dispose-after-resources',
      'dispose(reason) runs after the resources close, not before',
      'src/runtime.ts',
      [[DISPOSE_LINE + CLOSE_LINE, CLOSE_LINE + DISPOSE_LINE]],
    ),
  },
  rt(
    'R1-close-while-shared',
    'a shared (adopted) value is closed by the first holder released',
    'if (--r.cell.holders === 0 && r.close)',
    'if (--r.cell.holders >= 0 && r.close)',
  ),
  rt(
    'G4-adopt-no-hold',
    'adopting does not add a holder, so the old version closes it',
    '    cell.holders++',
    '    if (!adopted) cell.holders++',
  ),
  rt(
    'G4-decline-treated-as-adopt',
    'any returned value counts as adopting previous',
    'const adopted = prev !== undefined && value !== undefined && value === prev.cell.value',
    'const adopted = prev !== undefined && value !== undefined',
  ),
  rt(
    'G4-never-adopt',
    'returning previous never adopts it',
    'const adopted = prev !== undefined && value !== undefined && value === prev.cell.value',
    'const adopted = prev !== undefined && value !== undefined && value === prev.cell.value && !key',
  ),
  rt(
    'G4-adopt-undefined',
    'returning undefined adopts an undefined previous',
    'const adopted = prev !== undefined && value !== undefined && value === prev.cell.value',
    'const adopted = prev !== undefined && value === prev.cell.value',
  ),
  rt(
    'K5-late-value-not-closed',
    'an async value arriving after abandonment is not closed',
    'if (!adopted && close)',
    'if (!adopted && close && !key)',
  ),
  rt(
    'K5-late-adopted-closed',
    'an adopted value arriving after abandonment is closed',
    'if (!adopted && close)',
    'if (close)',
  ),
  rt(
    'SH-resource-duplicate-key',
    'a resource key registered twice in one fragment is accepted',
    "if (frag.state !== 'building' || frag.resources.some((r) => r.key === key)) throw refused()",
    "if (frag.state !== 'building') throw refused()",
  ),
  rt(
    'SH-resource-open-outside-build',
    'resource() outside a build calls open before refusing',
    "if (frag.state !== 'building' || frag.resources.some((r) => r.key === key)) throw refused()",
    "if (frag.state === 'disposed' || frag.resources.some((r) => r.key === key)) throw refused()",
  ),
  rt(
    'G4-previous-not-by-key',
    "previous is the live fragment's first resource, whatever its key",
    'const prev = frag.prev?.resources.find((r) => r.key === key)',
    'const prev = frag.prev?.resources[0]',
  ),
  rt(
    'G9-dispose-unbounded',
    'dispose() and resource close are not bounded (H5)',
    'if (!(await within(Promise.resolve().then(run), this.disposeMs)))',
    'if (\n          !(await Promise.resolve()\n            .then(run)\n            .then(() => true))\n        )',
  ),
  rt(
    'F-dispose-error-not-reported',
    'a throwing dispose/close is not reported',
    "        this.onError(this.attribute(e, name, undefined, f.node, 'dispose'))",
    "        void this.attribute(e, name, undefined, f.node, 'dispose')",
  ),
  rt(
    'F-signal-not-aborted-on-dispose',
    "a fragment's setup signal does not abort on dispose (4.4)",
    RELEASE_ABORT,
    "void this.error('ABORTED', `${name} @ ${f.node.info.path} disposed (${reason})`, {\n      plugin: name,\n      scope: f.node.info.path,\n      phase: 'dispose',\n    })",
  ),
  multi(
    'F-signal-aborted-after-dispose',
    "a fragment's setup signal aborts only once its dispose() has run (4.4)",
    'src/runtime.ts',
    [
      [`    ${RELEASE_ABORT}\n`, ''],
      [DISPOSE_LINE, `${DISPOSE_LINE}    ${RELEASE_ABORT}\n`],
    ],
  ),
  rt(
    'F-signal-abort-deferred',
    "a fragment's setup signal aborts a microtask after the step that disposes it, as a taken build's does (4.4)",
    RELEASE_ABORT,
    `queueMicrotask(() => ${RELEASE_ABORT})`,
  ),
  rt(
    'F-dispose-reason-fixed',
    "dispose() always receives 'close'",
    '() => f.dispose!(reason))',
    "() => f.dispose!('close'))",
  ),
  rt(
    'G14-resources-kept',
    'a disposed fragment keeps its resource list',
    '    f.resources = []\n',
    '    void f.resources\n',
  ),
  rt(
    'G14-within-timer-kept',
    'a settled bounded wait keeps its timer',
    '() => {\n        clearTimeout(t)\n        resolve(true)',
    '() => {\n        resolve(true)',
  ),

  // ------------------------------------------------------------------ calls: ownership, closed scopes, snapshot (K2, K3, R5, R6, R9, G1, G2)
  rt(
    'E-STALE-call',
    "a call through a disposed fragment's ctx is not STALE (X11c2)",
    "if (caller?.state === 'disposed')",
    "if (caller?.state === 'disposed' && this.seq < 0)",
  ),
  rt(
    'E-NOT_OWNER-host-calls-plugin-hook',
    'the host may call a plugin-published hook',
    'if (owner !== name)',
    'if (owner !== name && name !== HOST)',
  ),
  rt(
    'E-NOT_OWNER-plugin-calls-host-hook',
    'a plugin may call a host hook (K2)',
    'if (owner !== name)',
    'if (owner !== name && owner !== HOST)',
  ),
  rt(
    'E-NOT_OWNER-any-plugin',
    'any plugin may call any published hook (K2)',
    'if (owner !== name)',
    'if (owner !== name && name === HOST)',
  ),
  rt(
    'R9-no-prospective-owner',
    'a staging owner resolves owners from committed declarations only',
    "return isKind(this.host.members[h.id], 'hook')\n      ? HOST\n      : this.publisherOf(h.id, caller?.gen.phase.status === 'staging')?.rec.name",
    "return isKind(this.host.members[h.id], 'hook') ? HOST : this.publisherOf(h.id, false)?.rec.name",
  ),
  rt(
    'R9-prospective-for-all',
    'every caller resolves owners from the staging batch',
    "return isKind(this.host.members[h.id], 'hook')\n      ? HOST\n      : this.publisherOf(h.id, caller?.gen.phase.status === 'staging')?.rec.name",
    "return isKind(this.host.members[h.id], 'hook') ? HOST : this.publisherOf(h.id, true)?.rec.name",
  ),
  rt(
    'R6c-finished-ctx-call-allowed',
    'a ctx whose call finished may still call at a closed scope',
    "// A closed scope takes no new calls. A call still draining there may make nested ones; they see what is still live.\n    if (closing(node) && !(parent && this.calls.has(parent)))\n      throw this.error('SCOPE_CLOSED', `cannot call ${h.id}: scope ${node.info.path} is closed`, frame)",
    "// A closed scope takes no new calls. A call still draining there may make nested ones; they see what is still live.\n    if (closing(node) && !parent)\n      throw this.error('SCOPE_CLOSED', `cannot call ${h.id}: scope ${node.info.path} is closed`, frame)",
  ),
  rt(
    'R6a-nested-call-refused',
    'a draining call at a closing scope cannot nest hook calls',
    "if (closing(node) && !(parent && this.calls.has(parent)))\n      throw this.error('SCOPE_CLOSED', `cannot call ${h.id}: scope ${node.info.path} is closed`, frame)",
    "if (closing(node)) throw this.error('SCOPE_CLOSED', `cannot call ${h.id}: scope ${node.info.path} is closed`, frame)",
  ),
  rt(
    'E-SCOPE_CLOSED-call-never',
    'the host may call on a closed scope',
    "// A closed scope takes no new calls. A call still draining there may make nested ones; they see what is still live.\n    if (closing(node) && !(parent && this.calls.has(parent)))\n      throw this.error('SCOPE_CLOSED', `cannot call ${h.id}: scope ${node.info.path} is closed`, frame)",
    "// A closed scope takes no new calls. A call still draining there may make nested ones; they see what is still live.\n    if (closing(node) && !closing(node) && !(parent && this.calls.has(parent)))\n      throw this.error('SCOPE_CLOSED', `cannot call ${h.id}: scope ${node.info.path} is closed`, frame)",
  ),
  rt(
    'C-keyed-reaches-all-keys',
    'a keyed call runs the taps of every key',
    'const key = h.keyed ? this.keyOf(args[0], frame) : undefined',
    'const key = h.keyed && !args ? this.keyOf(args[0], frame) : undefined',
  ),
  rt(
    'C-key-error-raw',
    'a keyed call whose key String() throws on rejects with the raw error, not a KernelError (9.3)',
    "throw this.error(\n        'INVALID',\n        `cannot call ${frame.hook}: String() of its key (the first argument) threw: ${message(e)}`,\n        frame,\n        e,",
    "throw (\n        e ??\n        this.error(\n          'INVALID',\n          `cannot call ${frame.hook}: String() of its key (the first argument) threw: ${message(e)}`,\n          frame,\n          e,\n        )",
  ),
  rt(
    'C-key-error-reported',
    'a keyed call whose key String() throws on is also reported to onError (9.3: a caller mistake is not)',
    '} catch (e) {\n      throw this.error(',
    "} catch (e) {\n      this.onError(this.error('INVALID', 'reported', frame, e))\n      throw this.error(",
  ),
  rt(
    'C-keyed-key-passed',
    'a keyed handler receives the key as its first argument',
    'h.keyed ? args.slice(1) : args, call)',
    'args, call)',
  ),
  rt(
    'G2-call-pins-nothing',
    'a hook call does not pin the fragments it runs',
    'const call = this.begin(\n      h.id,\n      node,\n      taps.map((t) => t.frag),\n      parent,\n      h.options,\n    )',
    'const call = this.begin(h.id, node, [], parent, h.options)',
  ),
  rt(
    'C-wrong-kind-tap-runs',
    'a tap made against another kind of the hook still runs',
    'for (const t of f.taps)\n    if (\n      t.hook.id === h.id &&\n      (key === undefined || t.key === key) &&\n      t.hook.kind === h.kind &&\n      t.hook.keyed === h.keyed\n    )\n      out.push(t)',
    'for (const t of f.taps) if (t.hook.id === h.id && (key === undefined || t.key === key)) out.push(t)',
  ),
  rt(
    'R5-setup-no-own-static-taps',
    "a running setup() does not see its own root fragment's static taps",
    "if (caller?.state === 'building') add(caller)",
    "if (caller?.state === 'building' && !caller) add(caller)",
  ),
  rt(
    'C-no-ancestor-taps',
    "a call sees only its own scope's taps, not its ancestors'",
    "if (caller?.state === 'building') add(caller) // a running setup() sees its own static taps (K3)\n    for (let n: Node | undefined = node; n; n = n.parent)\n      for (const f of n.frags) if (this.visible(f, caller?.gen)) add(f)",
    "if (caller?.state === 'building') add(caller) // a running setup() sees its own static taps (K3)\n    for (let n: Node | undefined = node; n; n = undefined)\n      for (const f of n.frags) if (this.visible(f, caller?.gen)) add(f)",
  ),
  rt(
    'K3-staging-sees-live-only',
    'staging code sees its live predecessor, not itself',
    "if (viewer?.phase.status === 'staging')\n      return f.gen === viewer || (f.gen.phase.status === 'live' && f.gen.rec !== viewer.rec)",
    "if (viewer?.phase.status === 'staging') return f.gen.phase.status === 'live'",
  ),
  rt(
    'K3-staging-sees-both',
    'staging code sees itself and its live predecessor',
    "if (viewer?.phase.status === 'staging')\n      return f.gen === viewer || (f.gen.phase.status === 'live' && f.gen.rec !== viewer.rec)",
    "if (viewer?.phase.status === 'staging') return f.gen === viewer || f.gen.phase.status === 'live'",
  ),
  rt(
    'G1-staging-visible-to-all',
    'every call sees staging fragments before the commit',
    "    return f.gen.phase.status === 'live'\n  }",
    "    return f.gen.phase.status === 'live' || f.gen.phase.status === 'staging'\n  }",
  ),

  // ------------------------------------------------------------------ dispatch per kind and policy (5, X9e)
  rt(
    'X9e-aborted-report-continues',
    'an aborted call under report policy does not reject',
    "if (h.errors === 'throw' || call.ctrl.signal.aborted) throw e",
    "if (h.errors === 'throw') throw e",
  ),
  rt(
    'C-report-silent',
    'a report-policy failure is not sent to onError',
    '      this.onError(e as KernelError)\n      return undefined',
    '      void e\n      return undefined',
  ),
  kd(
    'C-waterfall-null-replaces',
    'a waterfall handler returning null replaces the value',
    'if (r !== undefined && r !== null) value = r',
    'if (r !== undefined) value = r',
  ),
  kd(
    'C-waterfall-extra-args-dropped',
    'waterfall handlers lose the extra arguments',
    'run(t, [value, ...args.slice(1)])',
    'run(t, [value])',
  ),
  kd(
    'C-first-stops-on-null',
    "'first' stops at a null result",
    'if (r !== undefined && r !== null) return r',
    'if (r !== undefined) return r',
  ),
  rt(
    'C-notify-concurrent',
    "'notify' runs handlers concurrently",
    "      case 'notify':\n        return runNotify(taps, args, run)",
    "      case 'notify':\n        return runParallel(taps, args, run)",
  ),
  rt(
    'C-parallel-sequential',
    "'parallel' runs handlers one at a time",
    "      case 'parallel':\n        return runParallel(taps, args, run)",
    "      case 'parallel':\n        return runNotify(taps, args, run)",
  ),
  kd(
    'C-collect-keeps-undefined',
    "'collect' keeps undefined results",
    '.filter((r) => r !== undefined)',
    '.filter(() => true)',
  ),
  kd(
    'C-collect-drops-null',
    "'collect' drops null results too",
    '.filter((r) => r !== undefined)',
    '.filter((r) => r !== undefined && r !== null)',
  ),
  rt(
    'G9-aborted-call-runs-next-tap',
    'an aborted call still runs its remaining taps',
    'if (call.ctrl.signal.aborted) throw this.aborted(call, plugin, label)',
    'if (call.ctrl.signal.aborted && !plugin) throw this.aborted(call, plugin, label)',
  ),
  rt(
    'C-timeout-waits-for-handler',
    'a timeout rejects only when the handler settles',
    'return isThenable(r) ? await this.race(r, call, plugin, label) : r',
    'return await r',
  ),
  rt(
    'C-timeout-not-blamed',
    "a timed-out plugin's error count is not raised",
    "if (reason.code === 'TIMEOUT') this.blame(plugin, reason.message)",
    "if (reason.code === 'TIMEOUT' && !plugin) this.blame(plugin, reason.message)",
  ),
  rt(
    'G14-race-listener-leak',
    'a settled handler leaves its abort listener on the call signal',
    "(v) => {\n          signal.removeEventListener('abort', onAbort)\n          resolve(v)",
    '(v) => {\n          resolve(v)',
  ),
  rt(
    'C-scope-signal-not-followed',
    'calls do not follow their scope signal',
    '    follow(node.ctrl.signal)\n',
    '    void node.ctrl.signal\n',
  ),
  rt(
    'X9g-parent-signal-not-followed',
    'nested calls do not follow their parent call (X9g)',
    'follow(parent?.ctrl.signal)',
    'void parent',
  ),
  rt(
    'C-caller-signal-ignored',
    'handle.with({ signal }) is ignored',
    'follow(options?.signal)',
    'void options?.signal',
  ),
  rt(
    'V2-already-aborted-signal-ignored',
    'a call under an already-aborted parent is not aborted (V2)',
    'if (s.aborted) {\n        ctrl.abort(s.reason)\n        return\n      }',
    'if (s.aborted) {\n        return\n      }',
  ),
  rt(
    'G14-timeout-timer-kept',
    "a finished call's timeout timer is not cleared",
    'undo.push(() => {\n        clearTimeout(t)\n      })',
    'undo.push(() => void t)',
  ),
  rt(
    'G14-listener-leak',
    'a finished call leaves its listeners on scope/parent/caller signals',
    "undo.push(() => {\n        s.removeEventListener('abort', on)\n      })",
    'undo.push(() => void on)',
  ),
  rt(
    'G2-finish-keeps-pins',
    'a finished call keeps pinning its fragments',
    'for (const f of call.holds) f.holders.delete(call)',
    'for (const f of call.holds) void f',
  ),
  rt(
    'G14-finished-calls-kept',
    'finished calls stay in the in-flight set',
    '        this.calls.delete(call)\n',
    '        void this.calls\n',
  ),
  rt(
    'X-scope-calls-kept',
    "finished calls stay in their scope's in-flight set",
    '        node.calls.delete(call)\n',
    '        void node.calls\n',
  ),
  rt(
    'C-ctx-signal-fragment',
    "a handler's ctx.signal is the fragment's, not the call's",
    'signal: call ? call.ctrl.signal : frag.ctrl.signal',
    'signal: frag.ctrl.signal',
  ),
  rt(
    'X9g-nested-not-child',
    'ctx.call makes a root call, not a child of the current call',
    'this.call(node, h, args, frag, call))',
    'this.call(node, h, args, frag, undefined))',
  ),
  rt(
    'M5-data-undeclared-kind',
    'ctx.data() of an undeclared kind is not INVALID',
    "if (!isKind(this.host.members[kind?.id], 'scope'))",
    "if (!isKind(this.host.members[kind?.id], 'scope') && this.seq < 0)",
  ),
  rt(
    'NF4-data-skips-own-scope',
    'ctx.data() skips the scope where the call happens',
    'for (let n: Node | undefined = node; n; n = n.parent) if (n.kind.id === kind.id) return n.data',
    'for (let n: Node | undefined = node.parent; n; n = n.parent) if (n.kind.id === kind.id) return n.data',
  ),
  rt(
    'W1-keys-host-view',
    "ctx.keys answers for the live predecessor, not the caller's own taps",
    'keys: (h: AnyHook) => this.keys(node, h, frag),',
    'keys: (h: AnyHook) => this.keys(node, h),',
  ),
  rt('M5-keys-unkeyed', 'keys() of an unkeyed hook is not INVALID', 'if (!h?.keyed)', 'if (!h?.keyed && this.seq < 0)'),
  rt(
    'C-keys-duplicates',
    'keys() lists a key once per tap',
    'return [...new Set(this.tapsFor(node, h, undefined, caller).map((t) => t.key!))]',
    'return this.tapsFor(node, h, undefined, caller).map((t) => t.key!)',
  ),

  // ------------------------------------------------------------------ services (4.5, G5, V2, X6, X9d)
  rt(
    'G5-staging-prefers-live-binding',
    'staging code reaches the live binding, not its own',
    'if (f.services.has(id) && this.visible(f, viewer)) {\n          if (f.gen === viewer) return f\n          found ??= f',
    'if (f.services.has(id) && this.visible(f, viewer)) {\n          found ??= f',
  ),
  rt(
    'G5-scope-bindings-invisible',
    'only root bindings are found; a scope binding is invisible',
    'if (found) return found',
    'if (found && !n.parent) return found',
  ),
  rt(
    'E-UNDECLARED',
    'ctx.use of an undeclared service is allowed',
    'if (!has(frag.gen.spec.deps) && !optional)',
    'if (!has(frag.gen.spec.deps) && !optional && !name)',
  ),
  rt(
    'NF7-optional-facade-when-absent',
    'an absent optional service gives a facade, not undefined',
    'if (optional && !this.provider(frag.gen, node, s.id)) return undefined',
    'if (optional && !this.provider(frag.gen, node, s.id) && !name) return undefined',
  ),
  rt(
    'SV-facade-not-frozen',
    'the service facade is not frozen',
    'return Object.freeze(\n      Object.fromEntries(\n        s.methods.map((m) => [m, (...args: unknown[]) => this.invokeService(frag, node, s, m, args, call)]),\n      ),',
    'return Object.fromEntries(\n      s.methods.map((m) => [m, (...args: unknown[]) => this.invokeService(frag, node, s, m, args, call)]),',
  ),
  rt(
    'G5-facade-captures-binding',
    'a facade keeps the binding it saw first (stale handle)',
    'return Object.freeze(\n      Object.fromEntries(\n        s.methods.map((m) => [m, (...args: unknown[]) => this.invokeService(frag, node, s, m, args, call)]),',
    'const bound = this.provider(frag.gen, node, s.id)?.services.get(s.id)\n    return Object.freeze(\n      Object.fromEntries(\n        s.methods.map((m) => [\n          m,\n          (...args: unknown[]) =>\n            bound ? (bound[m] as Fn)(...args) : this.invokeService(frag, node, s, m, args, call),\n        ]),',
  ),
  rt(
    'E-STALE-service',
    "a service call through a disposed fragment's ctx is not STALE",
    "if (consumer.state === 'disposed')",
    "if (consumer.state === 'disposed' && !who)",
  ),
  rt(
    'R6c-finished-ctx-service-allowed',
    'a ctx whose call finished may still use services at a closed scope',
    ")\n    if (closing(node) && !(parent && this.calls.has(parent)))\n      throw this.error('SCOPE_CLOSED', `cannot call ${label}: scope ${node.info.path} is closed`, frame)",
    ")\n    if (closing(node) && !parent)\n      throw this.error('SCOPE_CLOSED', `cannot call ${label}: scope ${node.info.path} is closed`, frame)",
  ),
  rt(
    'R6b-nested-service-refused',
    'a draining call at a closing scope cannot call services',
    ")\n    if (closing(node) && !(parent && this.calls.has(parent)))\n      throw this.error('SCOPE_CLOSED', `cannot call ${label}: scope ${node.info.path} is closed`, frame)",
    ")\n    if (closing(node))\n      throw this.error('SCOPE_CLOSED', `cannot call ${label}: scope ${node.info.path} is closed`, frame)",
  ),
  rt(
    'X6b-service-pins-nothing',
    'a service call does not pin its provider',
    'const call = this.begin(label, node, [p], parent)',
    'const call = this.begin(label, node, [], parent)',
  ),
  rt(
    'V2-service-after-abort',
    'a service call from an aborted call runs the provider (V2)',
    'if (call.ctrl.signal.aborted) {',
    'if (call.ctrl.signal.aborted && !provider) {',
  ),
  rt(
    'X9d-sync-service-error-unattributed',
    'a synchronous provider throw is not wrapped or blamed',
    "call.finish()\n      throw this.attribute(e, provider, label, node, 'service')\n    }",
    'call.finish()\n      throw e\n    }',
  ),
  rt(
    'X9d-service-error-blames-consumer',
    'an async provider failure is blamed on the consumer',
    "call.finish()\n        throw this.attribute(e, provider, label, node, 'service')\n      },",
    "call.finish()\n        throw this.attribute(e, who, label, node, 'service')\n      },",
  ),
  rt(
    'G9-service-not-abortable',
    'a service call is not cut off by timeout, abort or drain',
    'return this.race(r, call, provider, label).then(',
    'return Promise.resolve(r).then(',
  ),
  rt(
    'X6b-sync-service-pinned-forever',
    'a synchronous service call never finishes its pin',
    'if (!isThenable(r)) {\n      call.finish()\n      return r',
    'if (!isThenable(r)) {\n      return r',
  ),

  // ------------------------------------------------------------------ validate(): names, versions, duplicates (8.6, V3)
  rt(
    'R2-prospective-rank-applied',
    "a staging batch's order is applied before its commit",
    'const { specs, order } = this.validate(batch)\n        for (const spec of specs) this.rejected.delete(spec.name)',
    'const { specs, order } = this.validate(batch)\n        order.forEach((n, i) => {\n          const r = this.plugins.get(n)\n          if (r) r.rank = i\n        })\n        for (const spec of specs) this.rejected.delete(spec.name)',
  ),
  sp(
    'LC-name-spaces-allowed',
    'plugin names may contain whitespace',
    '!/^[^#\\s]+$/.test(name)',
    '!/^[^#]+$/.test(name)',
  ),
  sp('LC-name-hash-allowed', "plugin names may contain '#'", '!/^[^#\\s]+$/.test(name)', '!/^[^\\s]+$/.test(name)'),
  sp(
    'LC-name-empty-allowed',
    'an empty plugin name is accepted',
    '!/^[^#\\s]+$/.test(name)',
    '!/^[^#\\s]*$/.test(name)',
  ),
  sp(
    'V3-version-unchecked',
    'an empty version is not INVALID at use()',
    "if (typeof version !== 'string' || version === '')",
    "if (typeof version !== 'string')",
  ),
  rt(
    'E-CONFLICT-duplicate-in-batch',
    'one name twice in a batch is accepted',
    'if (batch.filter((x) => readName(x) === r.spec.name).length > 1)',
    'if (batch.filter((x) => readName(x) === r.spec.name).length > 2)',
  ),
  sp(
    'E-CONFLICT-publishes-host-member',
    'a plugin may publish a host member id',
    'if (Object.hasOwn(site.members, h.id))',
    'if (Object.hasOwn(site.members, h.id) && !h)',
  ),
  rt(
    'E-CONFLICT-two-publishers',
    'two plugins may publish one hook id',
    'if (publishers.has(h.id))',
    'if (publishers.has(h.id) && !name)',
  ),
  rt(
    'E-CONFLICT-two-providers',
    'two plugins may provide one service',
    'if (providers.has(id))',
    'if (providers.has(id) && !name)',
  ),
  rt(
    'E-CYCLE-not-validated',
    'a cycle is not refused by validation (nothing-changes guarantee)',
    "return { specs, order: cycle ? reject(cycle[0], 'CYCLE', `ordering cycle: ${cycle.join(' → ')}`) : order }",
    'return { specs, order }',
  ),
  rt(
    'X-rejected-not-cleared',
    'a later successful use() keeps the stale rejection listed',
    '      for (const spec of specs) this.rejected.delete(spec.name)\n',
    '      void this.rejected\n',
  ),
  rt(
    'X-rejected-not-recorded',
    'rejections are not listed in explain().rejected',
    '      this.rejected.set(name, why)\n',
    '',
  ),

  // ------------------------------------------------------------------ use / enable / disable / remove (3.5, 8.1, 8.3, G1, G3, G6, M2, M8, R3)
  rt(
    'G1-batch-upgrades-one-by-one',
    'the upgrades of one batch commit one at a time',
    '          await this.swap(upgrades)\n',
    '          for (const u of upgrades) await this.swap([u])\n',
  ),
  rt(
    'R2-batch-setup-order-reversed',
    "a batch's setups run in reverse prospective order",
    'upgrades.sort((a, b) => order.indexOf(a.rec.name) - order.indexOf(b.rec.name))',
    'upgrades.sort((a, b) => order.indexOf(b.rec.name) - order.indexOf(a.rec.name))',
  ),
  rt(
    'G3-upgrade-failure-not-reported',
    'a failed upgrade is not reported to onError',
    'for (const u of upgrades) u.rec.lastError = err.message\n            this.onError(err)\n            throw err',
    'for (const u of upgrades) u.rec.lastError = err.message\n            throw err',
  ),
  rt(
    'G3-upgrade-failure-no-cause',
    'UPGRADE_FAILED loses its cause (the first staging failure)',
    '},\n              e,\n            )',
    '},\n            )',
  ),
  rt(
    'LC-reuse-keeps-failure',
    'use() of a failed plugin does not clear its failure',
    'else Object.assign(rec, { spec, enabled: true, failed: undefined })',
    'else Object.assign(rec, { spec, enabled: true })',
  ),
  rt(
    'LC-reuse-keeps-disabled',
    'use() of a disabled plugin does not enable it',
    'else Object.assign(rec, { spec, enabled: true, failed: undefined })',
    'else Object.assign(rec, { spec, failed: undefined })',
  ),
  rt(
    'LC-reuse-keeps-old-object',
    'use() of a plugin that is not live keeps the old object',
    'else Object.assign(rec, { spec, enabled: true, failed: undefined })',
    'else Object.assign(rec, { enabled: true, failed: undefined })',
  ),
  rt(
    'G7-use-waits-for-retirement',
    'use() resolves after the retirement, not at commit',
    'await this.evaluate()\n        return this.statuses(specs.map((s) => s.name))',
    'await this.evaluate()\n        await Promise.all([...this.retirements].map((r) => r.done))\n        return this.statuses(specs.map((s) => s.name))',
  ),
  rt(
    'LC-enable-keeps-failure',
    'enable() does not clear a failure',
    'Object.assign(rec, { enabled: true, failed: undefined })',
    'Object.assign(rec, { enabled: true })',
  ),
  rt(
    'M2-no-reason',
    'use()/enable() statuses omit the reason',
    'return { name: n, version: r.spec.version, ...outward(this.status(r)) }',
    'return { name: n, version: r.spec.version, state: this.status(r).state }',
  ),
  rt(
    'LC-disable-reason',
    "disable() disposes with 'upgrade' instead of 'disable'",
    "if (rec.live) this.retire(this.endGeneration(rec.live, 'disable'), [], 'disable',",
    "if (rec.live) this.retire(this.endGeneration(rec.live, 'disable'), [], 'upgrade',",
  ),
  rt(
    'LC-disable-never-disposes',
    'disable() detaches fragments but never disposes them',
    "if (rec.live) this.retire(this.endGeneration(rec.live, 'disable'), [], 'disable', `retiring ${name} (disable)`)",
    "if (rec.live)\n        this.retire(this.endGeneration(rec.live, 'disable').slice(0, 0), [], 'disable', `retiring ${name} (disable)`)",
  ),
  rt(
    'M8-disable-no-reevaluate',
    'remove() does not rank the plugins left, so they keep the order the removed one imposed',
    '        this.plugins.delete(name)\n        this.rank()\n',
    '        this.plugins.delete(name)\n',
  ),
  rt(
    'LC-remove-keeps-record',
    'remove() keeps the record, as disable() does',
    '        this.plugins.delete(name)\n',
    '        void name\n',
  ),
  rt(
    'LC-disable-reactivates',
    'disable() leaves the plugin enabled, so it activates again',
    '      rec.enabled = false\n',
    '      void rec.enabled\n',
  ),
  rt(
    'G6-cascade-teardown',
    'a dependent that loses a dependency is torn down (and restarts later)',
    "if (rec.live) this.retire(this.endGeneration(rec.live, 'disable'), [], 'disable', `retiring ${name} (disable)`)\n      // Nothing to evaluate: taking a plugin away lets no other activate (a service has one provider). remove() ranks",
    "if (rec.live) this.retire(this.endGeneration(rec.live, 'disable'), [], 'disable', `retiring ${name} (disable)`)\n      for (const r of this.ranked())\n        if (r.live && this.unmet(r.spec).length)\n          this.retire(this.endGeneration(r.live, 'disable'), [], 'disable', 'dependency lost')\n      // Nothing to evaluate: taking a plugin away lets no other activate (a service has one provider). remove() ranks",
  ),
  rt(
    'X10a-soft-problems-ignored',
    'a tap on an unpublished hook does not degrade the plugin',
    'soft: () => (live ? this.soft(live) : []),',
    'soft: () => [],',
  ),
  rt(
    'H3-lost-dep-not-degraded',
    'a live plugin that lost a dependency stays active',
    'unmet: () => this.unmet(rec.spec),',
    'unmet: () => (live ? [] : this.unmet(rec.spec)),',
  ),
  {
    ...rt(
      'LC-failed-retried',
      'a failed plugin is retried on every evaluation',
      'live: live !== undefined,\n      failed: rec.failed,\n      unmet: () => this.unmet(rec.spec),',
      'live: live !== undefined,\n      failed: undefined,\n      unmet: () => this.unmet(rec.spec),',
    ),
    run: RUN(NOT_RETRIED),
  },
  rt(
    'U-dep-not-live',
    'an installed but inactive dependency counts as met',
    'else if (!r.live) why.push(`plugin ${d.id} is ${this.idle(r)}`)',
    'else if (!r.live && !d) why.push(`plugin ${d.id} is ${this.idle(r)}`)',
  ),
  rt(
    'U-provider-not-live',
    'an inactive service provider counts as met',
    'else if (!p.live) why.push(`provider ${p.name} of service',
    'else if (!p.live && !p.name) why.push(`provider ${p.name} of service',
  ),
  rt(
    'X5-opt-optional-hook-not-silenced',
    'an optional published hook still degrades its tapper',
    `${OPTIONAL_HOOK} || `,
    '',
  ),
  rt(
    'X5-opt-optional-publisher-not-silenced',
    'an optional publisher still degrades its tapper',
    ` || ${OPTIONAL_PUBLISHER}`,
    '',
  ),
  rt(
    'X5-opt-hook-not-inactive',
    'a hook listed in optional lets its publisher be missing, not inactive (4.2)',
    OPTIONAL_HOOK,
    "(o.kind === 'hook' && o.id === hook && publisher === undefined)",
  ),
  rt(
    'X5-opt-name-excuses-missing',
    'a plugin named in optional lets the publisher of any hook be missing (4.2)',
    OPTIONAL_PUBLISHER,
    "(o.kind === 'plugin' && (publisher === undefined || o.id === publisher))",
  ),
  rt(
    'X5-opt-any-kind-of-entry',
    "an optional entry that is no plugin name excuses a tap on the hook of its id, a service too (as before feishu-cc's M5)",
    OPTIONAL_HOOK,
    "(o.kind !== 'plugin' && o.id === hook)",
  ),
  rt(
    'X5-opt-hook-hides-wrong-kind',
    "a hook listed in optional also hides a live publisher of another kind (as before feishu-cc's M5, 4.2)",
    SOFT_EXCUSE,
    'if (publisherOptional(live.spec.optional, t.hook.id, pub?.rec.live ? undefined : pub?.rec.name)) continue',
  ),
  rt(
    'X5-opt-name-hides-wrong-kind',
    "a publisher named in optional also hides that it publishes another kind (as before feishu-cc's M5, 4.2)",
    SOFT_EXCUSE,
    "if (publisherOptional(live.spec.optional, pub?.rec.live ? '' : t.hook.id, pub?.rec.name)) continue",
  ),
  rt(
    'X10d-wrong-kind-not-reported',
    'a tap as the wrong kind does not degrade the tapper',
    'else if (pub.hook.kind !== t.hook.kind || pub.hook.keyed !== t.hook.keyed)',
    'else if (pub.hook.keyed !== t.hook.keyed)',
  ),
  rt(
    'X10d-keyed-mismatch-not-reported',
    'a tap keyed the other way from its publisher does not degrade the tapper',
    'else if (pub.hook.kind !== t.hook.kind || pub.hook.keyed !== t.hook.keyed)',
    'else if (pub.hook.kind !== t.hook.kind)',
  ),
  rt(
    'X10d-keyed-not-named',
    'the reason of a tap keyed the other way from its publisher names the same kind twice',
    'return h.keyed ? `keyed ${h.kind}` : h.kind',
    'return h.kind',
  ),
  rt(
    'X10-publisher-state-not-reported',
    'a tap on an inactive publisher does not degrade the tapper',
    'else if (!pub.rec.live) why.add(`taps ${t.hook.id}, but its publisher ${pub.rec.name} is ${this.idle(pub.rec)}`)',
    'else if (!pub.rec.live && !pub.rec.name)\n      why.add(`taps ${t.hook.id}, but its publisher ${pub.rec.name} is ${this.idle(pub.rec)}`)',
  ),

  // ------------------------------------------------------------------ swap / commit / retire (8.2, 8.3, G2, G3, G9, G10, G11, G14)
  rt(
    'G10-no-rescan',
    'staging makes one pass; scopes opened meanwhile are missed',
    'if (!this.needs(g, node) || this.fragOf(g, node)) continue // ensure() skips a scope that began closing\n            again = true\n            await this.ensure(g, node)',
    'if (!this.needs(g, node) || this.fragOf(g, node)) continue // ensure() skips a scope that began closing\n            await this.ensure(g, node)',
  ),
  rt(
    'G3-open-failure-ignored',
    'a staging failure in a scope opened during staging does not roll back',
    '    if (failure) throw failure',
    '    if (failure && !failure) throw failure',
  ),
  spin(
    'SW-commit-after-close',
    'a swap commits although the kernel closed meanwhile',
    "if (closing(this.root)) throw this.error('SCOPE_CLOSED', 'kernel closed during the swap', { phase: 'lifecycle' })",
    "if (closing(this.root) && !gens)\n      throw this.error('SCOPE_CLOSED', 'kernel closed during the swap', { phase: 'lifecycle' })",
  ),
  rt(
    'G3-no-rollback',
    'a failed swap does not discard its staged fragments',
    '      for (const g of gens) await this.discard(g)\n',
    '      for (const g of gens) if (!g.rec) await this.discard(g)\n',
  ),
  rt(
    'F-discard-reason',
    "discarded fragments are disposed with 'upgrade', not 'rollback'",
    "await this.dispose(this.endGeneration(g, 'rollback'), 'rollback')",
    "await this.dispose(this.endGeneration(g, 'rollback'), 'upgrade')",
  ),
  rt(
    'G14-discarded-staging-kept',
    "a discarded generation stays as the record's staging one",
    '    else g.rec.staging = undefined\n',
    '    else void g.rec.staging\n',
  ),
  rt(
    'X4k-failure-not-cleared',
    "a successful upgrade does not clear the scope's isolated failure",
    'for (const f of g.frags) f.node.failed.delete(rec.name)',
    'for (const f of g.frags) void f',
  ),
  rt(
    'X7c-commit-no-rank',
    'the commit does not recompute the rank',
    '    this.rank()\n    if (old.length) this.retire(',
    '    if (old.length) this.retire(',
  ),
  rt(
    'G2-upgrade-never-retires',
    "an upgrade never disposes the old version's fragments",
    "if (old.length) this.retire(old, [], 'upgrade', `retiring ${gens.map((g) => g.rec.name).join(', ')} (upgrade)`)",
    "if (old.length && !old)\n      this.retire(old, [], 'upgrade', `retiring ${gens.map((g) => g.rec.name).join(', ')} (upgrade)`)",
  ),
  rt(
    'F-upgrade-reason',
    "an upgrade disposes the old version with 'disable'",
    "if (old.length) this.retire(old, [], 'upgrade'",
    "if (old.length) this.retire(old, [], 'disable'",
  ),
  rt(
    'H8-def-not-updated',
    'the record keeps the old declarations after an upgrade',
    '      rec.staging = undefined\n      rec.spec = g.spec\n',
    '      rec.staging = undefined\n',
  ),
  rt(
    'G2-no-drain',
    'retirement disposes at once, under in-flight calls',
    'if (pending.length && !(await within(all, this.drainMs))) {',
    'if (pending.length && pending.length < 0 && !(await within(all, this.drainMs))) {',
  ),
  rt(
    'G9-no-abort-after-drain',
    'calls outliving the drain are never aborted',
    'for (const c of pending)',
    'for (const c of pending.slice(0, 0))',
  ),
  rt(
    'G2-dispose-before-aborted-calls-settle',
    'after the drain times out, disposal does not wait for the aborted calls',
    '        await all\n',
    '',
  ),
  rt(
    'G2-drain-ignores-holders',
    'retirement waits only for scope calls, not for calls pinning the fragments',
    'const pending = [...new Set([...calls, ...frags.flatMap((f) => [...f.holders])])]',
    'const pending = [...new Set([...calls])]',
  ),
  rt(
    'G14-retiring-kept',
    'disposed fragments stay listed in explain().retiring',
    'await this.dispose(frags, reason, (f) => left.delete(f))',
    'await this.dispose(frags, reason)',
  ),
  multi(
    'R7-dispose-inherits-lifecycle',
    'retirement runs inside the lifecycle operation, so a dispose() requesting lifecycle work is REENTRANT',
    'src/runtime.ts',
    [
      ['const job = this.lifecycle.exit(async () => {', 'const job = (async () => {'],
      [
        '      await this.dispose(frags, reason, (f) => left.delete(f))\n    })\n',
        '      await this.dispose(frags, reason, (f) => left.delete(f))\n    })()\n',
      ],
    ],
  ),
  rt(
    'G9-settled-early',
    'settled() resolves before retirements finish',
    'while (this.retirements.size) await Promise.all([...this.retirements].map((r) => r.done))',
    'await Promise.resolve()',
  ),
  rt(
    'G9-settled-single-pass',
    'settled() ignores retirements started while it waits',
    'while (this.retirements.size) await Promise.all([...this.retirements].map((r) => r.done))',
    'await Promise.all([...this.retirements].map((r) => r.done))',
  ),

  // ------------------------------------------------------------------ snapshot at use() (4.1, X11d)
  sp(
    'X11d-arrays-not-copied',
    "the spec keeps the plugin's own publishes array",
    "publishes: published(site, o['publishes']),",
    "publishes: (published(site, o['publishes']), o['publishes'] ?? []) as AnyHook[],",
  ),
  sp(
    'PS-list-fields-unchecked',
    'a deps, optional, before, after or publishes that is not an array is read as empty',
    "return isList(v) ? v : bad(site, `'${field}' must be an array`)",
    'return isList(v) ? v : []',
  ),
  sp(
    'PS-order-names-unchecked',
    'a before or after entry need not be a plugin name',
    "return list(site, field, v).map((n) => (typeof n === 'string' ? n : bad(site, `'${field}' entries are plugin names`)))",
    'return list(site, field, v).map((n) => n as string)',
  ),
  sp(
    'PS-setup-not-fn-ignored',
    'a setup that is not a function is ignored',
    "return bad(site, `'setup' must be a function`)",
    'return undefined',
  ),

  // ------------------------------------------------------------------ explain() (10, M6, I1)
  ex(
    'M6-optional-not-unresolved',
    'optional plugin names that are not installed are not listed',
    "const named = [\n    ...r.spec.before,\n    ...r.spec.after,\n    ...r.spec.optional.filter((o) => o.kind === 'plugin').map((o) => o.id),\n  ]",
    'const named = [...r.spec.before, ...r.spec.after]',
  ),
  ex(
    'M6-unresolved-inverted',
    'unresolved lists the installed names',
    '.filter((n) => !rt.plugins.has(n))',
    '.filter((n) => rt.plugins.has(n))',
  ),
  ex(
    'X-empty-fragments-shown',
    'fragments that register nothing are listed',
    'return [...n.frags]\n    .filter((f) => rt.visible(f, undefined) && (f.taps.length || f.services.size || f.resources.length || f.dispose))\n    .sort((a, b) => a.gen.rec.rank - b.gen.rec.rank)',
    'return [...n.frags].filter((f) => rt.visible(f, undefined)).sort((a, b) => a.gen.rec.rank - b.gen.rec.rank)',
  ),
  ex(
    'X-inflight-plugins-empty',
    'explain().inflight does not say which plugins a call holds',
    'plugins: [...new Set([...c.holds].map((f) => f.gen.rec.name))]',
    'plugins: [...c.holds].slice(0, 0).map((f) => f.gen.rec.name)',
  ),
  ex('X-heldBy-zero', 'explain().retiring heldBy is always 0', 'heldBy: f.holders.size', 'heldBy: 0'),
  ex(
    'X-retiring-empty',
    'explain().retiring is always empty',
    '.flatMap((r) => [...r.frags])\n      .map(([f, reason]) => ({',
    '.flatMap((r) => [...r.frags])\n      .slice(0, 0)\n      .map(([f, reason]) => ({',
  ),
  ex(
    'X-keys-unordered',
    'explain().hooks keys are not in call order',
    'return [...new Set(orderTaps(keyed).map((t) => t.key))]',
    'return [...new Set(keyed.map((t) => t.key))]',
  ),
  ex(
    'X-ownerState-missing',
    'explain().hooks omits the owner state',
    'hookJSON(allTaps, h, r.name, status.state)',
    'hookJSON(allTaps, h, r.name)',
  ),
  ex(
    'X-plugin-inflight-zero',
    'explain().plugins inflight is always 0',
    'inflight: holdersOf(rt, r.name),',
    'inflight: holdersOf(rt, r.name) * 0,',
  ),
  ex(
    'X-consumers-empty',
    'explain().services lists no consumers',
    'consumers: consumersOf(recs, id),',
    'consumers: consumersOf(recs, id).slice(0, 0),',
  ),
  ex(
    'X-lastError-hidden',
    'explain() omits lastError',
    '...(r.lastError ? { lastError: r.lastError } : {}),',
    '...{},',
  ),
  ex('X-rank-zero', 'explain() reports rank 0 for every plugin', 'rank: r.rank,', 'rank: 0,'),
  ex('X-tap-order-label', "explain().taps labels every tap 'normal'", 'order: ORDER[t.group]', 'order: ORDER[1]'),
  ex('X-deps-format', "explain() lists a service dep without its 'service:' prefix", '`service:${d.id}`', '`${d.id}`'),
  ex('X-scope-inflight-zero', 'explain().scopes inflight is always 0', 'inflight: n.calls.size,', 'inflight: 0,'),
  ex(
    'X-consumed-only-service-missing',
    'a service consumed but provided by nobody is not listed',
    "if (d.kind === 'service' && !services.some((s) => s.token === d.id))",
    "if (d.kind === 'service' && !services.some((s) => s.token === d.id) && !d)",
  ),
  // ------------------------------------------------------------------ the state model (§18.12)
  st('ST-scope-reopens', 'a closing scope may open again', 'closing: [] }', "closing: ['open'] }"),
  st(
    'ST-fragment-disposed-twice',
    'a disposed fragment may be disposed again',
    '  disposed: [],\n}',
    "  disposed: ['disposed'],\n}",
  ),
  st(
    'SM-closed-reason-lost',
    'after root.close() plugins are disabled without the reason',
    "if (f.closed) return { state: 'disabled', reason: 'kernel closed' }",
    "if (f.closed) return { state: 'disabled' }",
  ),
  st(
    'SM-activating-no-reason',
    'a plugin about to activate shows no reason',
    "return { state: 'inactive', reason: 'activating', ready: true }",
    "return { state: 'inactive', ready: true }",
  ),
  rt(
    'SM-close-reports-activation',
    "an activation the kernel's close abandoned is reported as failed",
    '      if (closing(this.root)) return\n',
    '',
  ),
  rt(
    'FX1-status-recurses',
    "a reason names a waited-for plugin's state through its full status, which recurses through its requirements",
    'else if (!r.live) why.push(`plugin ${d.id} is ${this.idle(r)}`)',
    'else if (!r.live) why.push(`plugin ${d.id} is ${this.status(r).state}`)',
  ),
  rt(
    'FX2-closed-by-error-code',
    'an activation that rejects with SCOPE_CLOSED counts as the kernel closing',
    '      if (closing(this.root)) return\n',
    "      if (e instanceof KernelError && e.code === 'SCOPE_CLOSED') return\n",
  ),
  rt(
    'SM-late-setup-as-dispose',
    'a setup that fails after its timeout is reported as a dispose error',
    "this.onError(this.attribute(x, name, undefined, node, 'setup'))",
    "this.onError(this.attribute(x, name, undefined, node, 'dispose'))",
  ),
  rt(
    'U6-retirement-skips-builds',
    'a retirement does not wait for a fragment still being built, and never disposes it',
    '      await f.ready\n',
    '',
  ),
  rt(
    'U6-abandoned-on-books',
    'a fragment whose build failed stays on the books of its scope and generation',
    "    frag.state = moveFragment(frag.state, 'abandoned')\n    node.frags.delete(frag)\n    g.frags.delete(frag)\n",
    "    frag.state = moveFragment(frag.state, 'abandoned')\n",
  ),
  rt(
    'U6-closing-scope-error-surfaces',
    'a build taken while it builds (its scope closing, its generation ended) reports how it failed',
    '      if (failure?.error === timeout) this.onError(timeout)\n',
    "      if (failure) this.onError(this.attribute(failure.error, g.rec.name, undefined, node, 'setup'))\n",
  ),
  sp(
    'IR4-message-throws',
    'what an error says throws for a revoked Proxy or an Error whose message getter throws, so a failed setup keeps its resources open',
    '  try {\n    if (e instanceof Error) said = e.message\n  } catch {\n    // A revoked Proxy, or a getPrototypeOf trap or a message getter that throws: the value itself is shown.\n  }\n',
    '  if (e instanceof Error) said = e.message\n',
  ),
  sp(
    'IR4-shown-throws',
    'a value whose Symbol.toStringTag throws, or a revoked Proxy, makes showing it throw, so a failed setup keeps its resources open',
    "return '[unprintable value]'",
    "throw new TypeError('unprintable value')",
  ),
  api(
    'IR4-kernel-error-by-instanceof',
    'a KernelError is told by instanceof, which throws for a revoked Proxy and passes a Proxy of a KernelError whose fields throw',
    'return made.has(v as object)',
    'return v instanceof KernelError',
  ),
  rt(
    'FX6-failure-entry-kept',
    'a live version built where its predecessor failed during the same open() leaves the failure listed',
    "      if (g.phase.status === 'live') node.failed.delete(g.rec.name)",
    "      if (g.phase.status === 'live') void node",
  ),
  rt(
    'FX4-take-no-abort',
    'a build taken while it runs is not aborted, so it runs to its end',
    ")\n      queueMicrotask(() => {\n        f.ctrl.abort(why)\n      })\n    } else f.state = moveFragment(f.state, 'retired')",
    ")\n    } else f.state = moveFragment(f.state, 'retired')",
  ),
  rt(
    'FX4-abort-inside-step',
    'a taken build is aborted inside the step that took it, so its listeners see a commit half done',
    'queueMicrotask(() => {\n        f.ctrl.abort(why)\n      })',
    'f.ctrl.abort(why)',
  ),
  rt(
    'FX4-taken-timeout-silent',
    'a taken build that ignores its abort past setupTimeoutMs is not reported',
    '      if (failure?.error === timeout) this.onError(timeout)\n',
    '',
  ),
  rt(
    'FX4-taken-late-failure-reported',
    'a taken build that fails after its timeout is reported as a setup failure',
    "if (x !== timeout && frag.ctrl.signal.reason === timeout)\n            this.onError(this.attribute(x, name, undefined, node, 'setup'))",
    "if (x !== timeout) this.onError(this.attribute(x, name, undefined, node, 'setup'))",
  ),
  rt(
    'FX4-taken-resource-invalid',
    'ctx.resource in a taken build is INVALID instead of ABORTED',
    "new Set(['abandoned', 'cancelled', 'disposed'])",
    "new Set(['abandoned', 'disposed'])",
  ),
  rt(
    'U6-ensure-builds-in-closing-scope',
    'an open() builds the next plugin in a scope that closed during the previous build, a fragment no close takes',
    "if (closing(node) || 'end' in g.phase) return Promise.resolve(undefined)",
    "if ('end' in g.phase) return Promise.resolve(undefined)",
  ),
  rt(
    'U6-ensure-builds-for-ended-generation',
    'an open() builds a plugin disabled during the previous build, a fragment no retirement takes',
    "if (closing(node) || 'end' in g.phase) return Promise.resolve(undefined)",
    'if (closing(node)) return Promise.resolve(undefined)',
  ),
]
