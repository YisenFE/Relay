# Contributing

## Where the code is, and where it runs from

The code is in the Relay repository, under `feishu-cc/`. Commits older than its import on 2026-12-24 are in the user's
local repository `~/Developer/personal/simples`, where the hashes the docs name are looked up. That copy is frozen.

The installed feishu-cc runs straight from a checkout: the LaunchAgent, the `~/.local/bin/feishu-cc` link and the
permission hook in Claude Code's `settings.json` hold its absolute path, and the hook is started anew at every
permission prompt. So it is never installed from a checkout that is worked in or whose branch changes, the main
checkout of Relay included. It has one of its own, `~/Developer/personal/Relay-worktrees/installed`, a git worktree on
a detached commit. To deliver:

1. `git -C ~/Developer/personal/Relay-worktrees/installed checkout --detach <commit>`, a commit the gate passed.
2. `npm ci` in its `feishu-cc/` when `package-lock.json` changed.
3. Ask the user to run `feishu-cc install` at once, while no turn runs. From step 1 until then the hook is the new
   code and the bridge the old, which matters when `packages/bridge/src/cli/hook.ts` or the protocol changed.

## The quality gate

**Since 2026-12-21 only the fast check is required.** The user put mutation testing off until the features are stable
(`docs/requirements.md` §7). Wherever this file says that `check:changed` or `check:full` must pass before a milestone
ends, a branch is merged, or M7's trial or M13's real use begins, that is suspended; the steps stay, for when mutation
testing resumes. Until then the mutation baselines may go stale.

The gate comes in two levels:

- `npm run check`, the fast check, must pass before every commit. It takes under a minute (about 35 s in M3).
- `npm run check:full`, the full check, runs the fast steps and then mutator and the mutation catalog. Within the
  default budget of test processes (Sharing the machine, below), on 18 cores shared with other work, mutator alone took
  7 h 15 min at M5's exit (ticket 35, 2026-12-18; every workspace, the bridge's with the feishu plugin about 6 h 45 min).
  At M4's exit (ticket 43, 2026-12-12) the full check took 5 h 12 min: mutator 292 minutes of them, the kernel's catalog 19. At M3's merge, before the bridge, they took 130 minutes, mutator 95 and the catalog 34.
  Without the budget it took 66 to 84 minutes at M3 and made the machine unusable. Over the whole repository it must
  pass before M7's daily trial and M13's real use; before a milestone ends, a branch is merged or work is announced as
  done, `npm run check:changed` must pass, the full check with the mutation steps run only on what changed since the
  last recorded check (below). An independent review follows each of these points.

`npm run check -- <step>` runs that one step, whichever level it belongs to, plus the steps whose results it reads.
Install the quality tools once with `npm run tools:install`; run it again whenever `scripts/quality-tools.txt` changes.
A malformed `package.json` or `quality/gate.json` stops the run, and a malformed baseline fails its step, each
with the file and the key that is wrong.

| Step           | Level | Fails when                                                                                                     |
| -------------- | ----- | -------------------------------------------------------------------------------------------------------------- |
| `lockfile`     | fast  | `package-lock.json` downloads from anywhere but the public registry (`npm run lockfile:public` fixes it)       |
| `tools`        | fast  | the installed tools did not come from `scripts/quality-tools.txt`                                              |
| `typecheck`    | fast  | tsc reports anything for a workspace's project                                                                 |
| `lint`         | fast  | oxlint (type-aware) or a disable comment gives a finding its baseline does not allow; the config loosens rules |
| `format`       | fast  | oxfmt would change a file                                                                                      |
| `measured`     | fast  | some code is not measured by the tools that judge it (below)                                                   |
| `catalog-plan` | fast  | a catalog's find text does not occur exactly once, or a listed survivor names no mutant                        |
| `test`         | fast  | a test fails, or a test does not count and is not listed (below)                                               |
| `coverage`     | fast  | a source file is not loaded by the tests, or a function is never called, without an exemption                  |
| `crapper`      | fast  | a function's CRAP score is 10 or more and above its baseline                                                   |
| `dryer`        | fast  | two pieces of code are 0.8 or more alike and their files are not a listed pair                                 |
| `mutator`      | full  | a mutant survives that the baseline does not list, or a listed one is killed now; mutator gives no verdict     |
| `catalog`      | full  | a catalog mutant survives unlisted, or a listed one is killed now                                              |

Each measuring step fails both ways: a finding its baseline does not excuse is worse, and an entry the code no longer
needs, or a score better than recorded, is stale. `npm run baselines` tightens the stale ones (Baselines, below).

### A passed full check is recorded

A full check that passes, with no step named and nothing rewritten, on a working tree without uncommitted changes
outside `docs/`, adds a git note to HEAD (`refs/notes/full-check`) holding a hash of the checked content (the tree
without `docs/`), the time of each step, and the `typecheck` projects the run skipped because a file they need was not
on disk (`needs`, below), each by workspace, project and missing file. `npm run check:recorded [<rev>]` (HEAD by
default) finds a note for that content on any commit, so a later commit that changes only `docs/` still shows as
checked, and prints the skipped projects, or that none was skipped. Before a merge, run it on the branch head: exit 0
means the full check passed on exactly this code, save the projects it names as skipped. A note written before notes
named skipped projects still counts, and the command says that it does not tell which were skipped. Notes stay in the
local repository; push `refs/notes/full-check` to share them, and set `notes.rewriteRef=refs/notes/full-check` to keep
them through amend and rebase (otherwise the content hash still finds them, from the old commit, while it exists).

### Only what changed: `--changed`

`npm run check:changed` (`--full --changed`) is the full check with the two mutation steps run only on what changed
since the last recorded check. A whole-repository run took most of a day at M5's end; since 2026-12-17 (the user's
choice, `docs/requirements.md` §7) a milestone ends on this check, and the whole-repository full check runs before M7's
daily trial and M13's real use.

- **The base** is the nearest commit HEAD descends from (`git rev-list --topo-order HEAD`, HEAD included) that carries
  a note recording its own content, full or changed-only. Chaining through changed-only records is as sound as
  measuring from the last full one: every file changed since that one was mutated in one of the runs between. With no
  such commit the run stops before its first step and says to run `npm run check:full`.
- **What changed** is every path git sees differ between the base and the working tree (renames as a deletion and an
  addition), untracked files included. The run logs it, a line for each workspace, before its first step.
- **mutator** mutates the workspace's changed or new files under `src/`, and judges only the baseline entries for files
  that changed (a deleted file's entries are gone, so stale) or that a migration's moves name. The other entries stand
  as they are and a rewrite writes them back unchanged. A workspace with no source file in scope runs no mutant.
- **The catalog** plans every mutant, so every find text is still checked, and runs those that edit a changed file. A
  listed survivor that did not run stays listed.
- **A changed `quality/gate.json`** puts its whole workspace in scope (it says which tests a mutant runs), a changed
  `mutations.mjs` or `survivors.json` its whole catalog, and a changed `scripts/quality-tools.txt` every workspace
  (another mutator has other mutants, named otherwise). The files a migration's moves name are mutated and judged too,
  changed or not.
- **What widens nothing**, left to the next whole-repository check:
  - a changed test file. A test deleted or weakened can let a mutant of an unchanged file survive; a test added can
    kill a survivor the baseline lists for an unchanged file, and the entry stays listed. The tests reach `src/`
    through the package's index (the kernel's tests import `@excitedjs/dreamux-kernel` 53 times) and the bridge's
    wiring, so "the files a changed test reaches" is nearly every file and a rule built on it would be the whole run;
  - a changed source file, for the unchanged files that call it;
  - files of no workspace: `package-lock.json` (a dependency's new version), `tsconfig.base.json`, the root
    `package.json`;
  - the gate's own code that runs the mutants (`scripts/src`, such as `mutatorCommand` or `first-failure.ts`), whose
    own changed files are mutated like any other workspace's.
- **The record**: a pass with no step named, nothing rewritten and a clean tree outside `docs/` adds a note like the
  full check's, with `changed`: the base and what of each workspace the mutation steps ran on. It never replaces a
  full record on HEAD (a commit holds one note; a full check does replace a changed-only one). Neither kind is
  recorded when HEAD's content is not what it was as the steps started: a commit made during an hours-long run would
  otherwise carry a record of code nobody checked, and with `--changed` every later run would measure from it. The
  guard compares HEAD, not the working tree: a check started on uncommitted changes that are committed while it runs
  records nothing, though it checked exactly that code (it records nothing on a dirty tree either); run it again.
  `npm run check:recorded` still counts only a full record, and says so when only a changed-only one is there;
  `npm run check:recorded -- --changed [<rev>]` counts either and prints what the changed-only one ran on.
- `--changed` goes with any step (`npm run check -- mutator --changed`) and with a rewrite
  (`npm run baselines -- --changed`), but not with an `adopt`: a first baseline needs every finding of its workspace.

## How a workspace is checked

A workspace runs with the defaults unless it has a `quality/gate.json`. Every key is checked, wherever it is nested: a
key the gate does not read fails the run. The file may set:

- `typecheck`: the tsc project, relative to the workspace (default: the workspace's `tsconfig.json`); or an array of
  them, when its files need more than one set of compiler options. Each must pass. An item may be an object instead,
  `{ "project", "needs", "reason" }`, for a project that needs a file the repository does not hold, such as the
  declarations a local tool writes: while `needs` (relative to the workspace) is not on disk, the step skips that
  project and says so, with the reason. The full check's record then covers it only on a machine that has the file,
  and names it as skipped otherwise (`packages/mod`: Claude Code's own mod API declarations, written by
  `npm run types -w @feishu-cc/mod`). A `needs` written wrong would skip its project for good, saying only that it
  skipped, so a workspace that uses one holds it to the path that writes the file with a test
  (`packages/mod/test/gate.test.ts`).
- `node`: node flags for every run of its tests, such as an export condition.
- `catalog`: `true` when the workspace keeps a mutation catalog (below). The `catalog-plan` step fails when the files
  and this flag disagree, so deleting a catalog is a decision the file records.
- `outside`: code outside `src/` and `test/` that no gate measures, by path relative to the workspace (a directory
  ends in `/`), each with its reason: an entry point that only wires, dev scripts, e2e tests run by hand, a lint
  plugin. A path under `src/` or `test/` cannot be listed, and a listed path that holds no code fails.
- `test`: the test step's run:
  - `flags`: more node flags;
  - `exclude`: test files left out, each with its reason;
  - `skip`: tests not run, by their exact name, each with its reason. node drops every test or suite whose name
    matches from its report, so the step checks that the name is declared exactly once across the test files, by a
    `test(` or `it(` call and never by a `describe` or `suite`: one entry skips one test;
  - `uncounted`: tests that run but whose result does not count (marked `skip`, `todo` or `expectFailure` in the code,
    or cancelled), named `<file> > <suite> > <test>`, each with its reason.
- `mutator`:
  - `workers`: how many mutants run at once, mutator's `--max-workers` and the copies of the second look (default 4);
  - `run`: the tests each mutant runs inside mutator's worker (`flags`, `exclude`, `skip`);
  - `confirm`: when set, every survivor runs once more in a full copy of the workspace with those of these tests the
    worker did not run, and is killed when one of them fails. mutator's worker links the unmutated files to the real
    tree, so a test that resolves real paths (tsc, a child process that imports the package) cannot see the mutant
    there. Only whole files count: a test that `run` skips by name is in a file the worker ran, so `confirm` does not
    run it for a survivor (it does for a recheck, mutator's second look below).

node flags, wherever they are set, are limited to `--conditions=<name>`, `--test-timeout=<ms>`,
`--test-concurrency=<n>` with `n` at least 1 (node takes 0 as no limit), and `--test-force-exit`: a flag that selects
tests (a name or skip pattern, `--test-only`, a shard), reruns or reports them would leave tests out without a reason. Excluding a file that does not exist fails the
step. `packages/kernel/quality/gate.json` is the worked example.

Each mutant's run takes one test file at a time unless `mutator.run.flags` (or `confirm.flags`) sets
`--test-concurrency`. node's default is one file per core but one for every run, so four workers would each fill the
machine, and mutator, which times the unmutated run alone and gives each mutant ten times that, would see passing runs
time out. `workers` and the concurrency are upper bounds: the gate cuts them to its budget (Sharing the machine, below).

A mutant's run ends at its first failed test (`scripts/src/first-failure.ts`). mutator counts a mutant killed once the
run exits non-zero, which node's test runner does when any test failed, so the rest of the suite cannot change the
verdict; but node has no flag to stop there. The test command names the runner's process ID in `FEISHU_CC_TEST_RUNNER`
and preloads `scripts/src/main/first-failure.ts`, and the main thread of a test file process of that runner (node runs
preloads in worker threads too, whose exit is not the file's) sends the runner SIGTERM as soon as one of its tests ends
not passed, or as it exits non-zero; the runner then cancels the other files and exits 1.
A run whose tests all pass is unchanged, and so is one that never finishes a test (an event loop that never turns
again), which only mutator's time limit ends. Measured on five of the bridge's files (ticket 47), a killed mutant's run
went on for at least 60 % of its time after its first failure was reported, and ten of the 94 mutants failed a test
and then never ended, waiting out the whole limit. node reports a `todo` test that fails as not passed, though it fails no run, so the
step refuses a `mutator.run` that would run a test `test.uncounted` names: exclude its file or skip it by name.

The failure has not reached the runner when the runner is told to stop, so the runner's report names only the files it
cancelled; and mutator shows only the last 20 lines of a failed unmutated run. So before sending SIGTERM the test file
process writes what failed (the test's file, suites and name, and the first 8 lines of its error; or the file and its
exit status) to a file the command names, and once the runner has ended the command prints it
(`scripts/src/after-failure.ts`): those are the last lines mutator shows.

An unmutated run that fails runs once more. mutator runs the tests without a mutant once to time them, in the
workspace, and once for each file in a worker that holds the file unchanged, before its mutants. One failure there,
such as a test that fails now and then under load, would give that file no mutant run and leave the whole workspace
without a verdict (mutator exits 2). The command cannot be told which run it is, but it can see whether the code it ran
is the workspace's own: outside a worker mutator mutates nothing, and in a worker
(`target/mutation-workers/run-*/worker-*`) the run held no mutant only when every regular file there (the copies; the
rest are links to the real tree) has the bytes of the file at its place in the workspace. Only then does a failed run
run again, once, and the command's status is the second run's. A mutant's run is never run twice, so every verdict on a
mutant is still its single run's. A timing run that ran twice is timed as both, which only gives the mutants a longer
limit. The step logs each such run whatever mutator's verdict (`mutator: <workspace>: the unmutated tests failed in
mutator's worker, and ran again: <test>: <error>`), since a test that fails once without a mutant is a test to fix even
when its second run passes. A file a test of the first run left running (one that would never end) stays through the
second, and the run's watchdog ends both once the command has.

### Sharing the machine

The gate runs on a machine someone is using, so it takes a share of it:

- It lowers its own priority to nice 15 before anything starts, and every process it starts inherits that. It never
  raises a priority that is already lower, and when it cannot lower it, it says so and runs on.
- It runs at most a budget of test files at once, in every step: half the cores (`os.availableParallelism()`), at least
  one. `FEISHU_CC_GATE_PROCESSES=<n>` sets the budget instead, such as the number of cores on a machine nobody is using:
  a whole number from 1 to the number of cores. Any other value stops the gate before its first step, with the range
  (more processes than cores never help, and past 2^32 - 1 node's test runner would stop with `ERR_OUT_OF_RANGE`).
  - The `test` step passes `--test-concurrency` of the budget, or the workspace's own when that is smaller.
  - mutator's workers times each mutant's concurrency stay within it: a mutant's run takes fewer files first, down to
    one, and only then are there fewer workers than `mutator.workers`, since a run that ends on its slowest file leaves
    the others' slots idle. The second look runs as many copies as there are workers, with its `confirm`
    concurrency cut the same way.
  - The catalog runs as many copies as there are workers, and gives each mutant's `node --test` command the
    budget's share of the copies as its `--test-concurrency`: one that `mutations.mjs` sets higher is lowered, written
    `--test-concurrency=<n>` or apart, and one below 1 is replaced, since node would run every file at once.

Before the budget, the catalog's four copies each ran node's default concurrency, about 70 test processes on 18 cores,
and held the load at 57 to 95.

### What the tests must show

The step runs node's test runner with a reporter of the gate's own (`scripts/src/main/gate-reporter.ts`) beside the
usual ones, and fails when:

- a test is marked `skip`, `todo` or `expectFailure`, skips itself (`t.skip()`), or is cancelled, unless
  `test.uncounted` lists it (node reports an expected failure as a pass, so it would otherwise count);
- no test passed at all;
- a test file defines no test, or a suite (`describe`) holds none.

### What the tools must see

crapper and mutator measure only the functions crapper recognises: top-level function declarations, methods of named
class declarations, and `const f = <arrow or function expression>` at the top level. mutator drops every mutation site
no such function holds, and crapper gives no score to the code. Each of these is therefore invisible to both:

- an arrow function in a class field (`check = () => …`), and a field initializer (`private seq = 0`);
- a method with a computed name (`[Symbol.hasInstance]()`), a `#private` method and a `static {}` block;
- a generator function, an anonymous default export, a method of a class expression;
- an arrow function behind `satisfies` or `as`, a callback passed at the top level (`wrap(() => …)`), a function in
  an object literal or in `new Map([...])`, and any top-level statement or constant with logic.

The three tools also skip whole files by name. A directory named `.build`, `.clj-kondo`, `.git`, `.hg`, `.idea`,
`.metrics`, `.svn`, `.swiftpm`, `.venv`, `DerivedData`, `__pycache__`, `build`, `coverage`, `dist`, `node_modules`,
`out`, `target`, `testdata`, `vendor` or `venv` is skipped at any depth (dryer's list is shorter); `test`, `tests`,
`spec`, `specs` and `__tests__` are skipped as test directories; and files named `*.test.*` or `*.spec.*` are tests.

The `measured` step asks the pinned tools themselves (`scripts/tool-view.py`) and fails on:

- a file under `src/` that crapper, mutator or dryer passes over: move or rename it;
- a script under `src/` or `test/` that is not `.ts` (tsc and the coverage gate read only `.ts`);
- code outside `src/` and `test/` that `outside` does not list;
- code under `src/` that imports, by a relative path, code outside its workspace's `src/` (the tools would not
  measure what it runs);
- code in no workspace, except under `docs/`;
- a mutation site or decision point that no scored function holds, unless `quality/unmeasured-baseline.json` lists it
  with its reason;
- a package under `packages/` that the root `package.json` does not list as a workspace.

So any function with logic is a named top-level function (or a method of a named class), and an exported object only
refers to it:

```ts
function createBridge(config: Config): Bridge {
  // logic here
}

export const plugin = { sections, factory: createBridge }
```

What the gate still cannot see:

- `scripts/tool-view.py` decides which scored function holds a decision point by byte range, using crapper's private
  `_is_decision`; a class nested inside a function counts as part of that function.
- mutator records a mutant that timed out as killed, the same as one a test failed (`workers.py`), and its snapshot
  does not tell them apart. A mutant that survives but runs slowly under load is therefore counted killed, and only
  the second look's canaries, which run after mutator under the same number of copies, sample that load. Keeping
  `workers` times the test concurrency under the cores is the guard.
- A coverage exemption names an anonymous function by its number within the enclosing function (`anonymous function
  4 in Runtime.resource`): adding an anonymous function before it renumbers it, and the step then fails both ways
  until the exemption is renamed.
- A lint baseline counts findings per file and rule, and a dry baseline lists pairs of files: within those, one
  finding can replace another.

### Lint

oxlint runs once over the repository with `--type-aware --disable-nested-config`. Every diagnostic is a finding, and
so is every `oxlint-disable` or `eslint-disable` comment in a workspace's files (rule `gate(disable-comment)`): a
disable comment counts against the lint baseline like the finding it hides. The step fails before running oxlint when:

- a nested `.oxlintrc.json` exists (oxlint would not read it, so it would mislead), or a root `.eslintignore`;
- an override in the root `.oxlintrc.json` turns a rule off or down, re-sets a rule the root sets, or changes
  `plugins`, `env` or `globals`;
- a rule is set in more than one override: a later override that matches the same file replaces the earlier one's
  setting, so a second one could undo a stricter rule;
- `ignorePatterns` keeps oxlint from a workspace's `src/` or `test/` file. The patterns are read as git reads a
  `.gitignore`: `*.gen.ts` matches at any depth.

A directory that needs stricter rules gets an override in the root config that adds them as errors, JS plugins
included. For example, code that must not use Node:

```json
"overrides": [
  {
    "files": ["packages/mod/src/**/*.ts"],
    "rules": {
      "eslint/no-restricted-imports": ["error", { "patterns": [{ "regex": "^node:", "message": "no Node APIs here" }] }],
      "eslint/no-restricted-globals": ["error", "process", "Buffer"]
    }
  }
]
```

### Importing another workspace

npm links every workspace into the root `node_modules`, so one workspace imports another by its package name. The
kernel's `exports` reach its `src/*.ts` only under the `dreamux-source` condition: a workspace that imports the kernel
gives that condition to node (`"node": ["--conditions=dreamux-source"]` in its `quality/gate.json`) and to tsc
(`"customConditions": ["dreamux-source"]` in its `tsconfig.json`; `packages/bridge/tsconfig.json` is the example).
tsc then checks the kernel's `src/` with the importing workspace's settings. The kernel's own `tsconfig.json` holds its
`src/` to `tsconfig.base.json`, so a workspace that extends that file gets no findings from the kernel; its tests, its
type tests and the build of its tarball test use the same settings. The coverage step counts only the workspace's own
`src/`.

mutator's worker is a copy of the mutated file among links to the real tree, and its test command runs node with
`--preserve-symlinks`, so a test reaches the mutated copy however it imports its own workspace: by a relative path, by
its own package name, or by a path computed from `import.meta.url`. That flag would also keep another workspace at its
path under `node_modules`, where Node strips no types (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), so the command
also preloads `scripts/src/main/real-dependencies.ts`, which gives whatever resolves under `node_modules` its real path,
as Node does without the flag.

## The mutation catalog

A workspace may keep a hand-written mutation catalog: `mutations.mjs` lists mutants (a find text, its replacement and
the command that must fail), and `survivors.json` the ones allowed to survive, each with its reason; `quality/gate.json`
sets `"catalog": true`. The fast check's `catalog-plan` step checks that every find text occurs exactly once and every
listed survivor names a mutant; the full check's `catalog` step runs every mutant in as many copies of the workspace as
`mutator.workers` at once. A mutant that times out twice is not known to survive, so a listed one fails the step.
Whoever moves code a find text points at rewrites that mutant in the same commit. Only the kernel has one.

A copy of a workspace, the catalog's and the second look's (`scripts/src/workbench.ts`), holds the workspace's files
as git lists them (tracked and new, not ignored, as they are on disk), a link to the repository's `node_modules`, and a
copy of the repository's `tsconfig.base.json`, each at the same place relative to the workspace as in the repository.
So a workspace's `tsconfig.json` that extends `../../tsconfig.base.json`, and a test that runs tsc on it (the kernel's
`test/types.test.ts`, its tarball test's build), work in the copy and check the copy's files. Nothing else of the
repository is there: a test that reads another file outside its workspace fails in the copies.

Each distinct command first runs once on unmutated code, alone, within 300 s, since nothing tells yet how long it
takes. A run that fails or times out there runs once more, and the log says why (`[baseline] failed once, runs again:
…`): a loaded machine fails a test now and then, and that one failure would otherwise leave the step without a verdict.
Red twice, no mutant runs, since every mutant would count as killed. A mutant's run then gets 60 times as long as that run took, and at least 300 s; a mutant that sets `timeoutMs`
gets that instead. The limit is for a mutant that hangs; the multiple leaves room for one that is killed slowly, and
grows with the suite and the machine. The unmutated run has the copies to itself while the mutants share them, so its
time understates theirs, and the multiple covers that too. The multiple was set by the slowest one measured,
`LC-failed-retried` run against the whole suite: its test processes spun until they ran out of memory, killed after
425 s against 12 s for the unmutated suite, both at two test files at once (35 times). It now runs a test file of its
own and fails by assertion at once (below).

A mutant that makes the kernel loop for good on settled promises starves the event loop of every test process that
reaches the loop: no timer fires there again, the tests' own timeouts included, and the whole suite runs into the
limit. The kernel's `test/bounded.test.ts` runs such scenarios in worker threads with a bound kept by the main thread,
so they fail by assertion, and those mutants run that file alone. `LC-failed-retried` (a failed plugin is activated
again on every evaluation) needs no worker: under it every test whose setup fails every time loops until its process
runs out of memory, so it runs `test/failed-not-retried.test.ts` alone, whose setup fails only once. The retrying
kernel stops on the second run and the test fails in the same thread.

## mutator's second look

mutator runs every mutant in its workers. Then, in full copies of the workspace, the step runs:

1. as many canaries as `workers`, each the worker's tests on unmutated code. One that fails means the machine, not a
   mutant, failed the tests: the step gives no verdict and asks for a quieter machine;
2. with `confirm`, every survivor against the confirm tests the worker did not run (none, when `confirm` runs no file
   `run` leaves out); it is killed when one of them fails. A failure in the tests the worker passed would be load, not
   the mutant, so they are not run again;
3. every baseline survivor that mutator killed, and every kill a migration lists as `new`, again, against all the
   confirm tests (or `run`'s, without `confirm`). Only a mutant that fails again is killed (an entry's is then stale, and
   a `new` one fails the rewrite); one that passes is still a survivor.

A run that times out twice leaves the step without a verdict. A mutator exit other than 0 (all killed) or 3 (some
survived) is no verdict either: 2 means the unmutated tests failed in its worker twice in a row (above), anything else
is a crash of the tool, reported as such. One known crash: on macOS, a test run past its time limit makes mutator kill
its process group, which macOS can refuse (`PermissionError` from `os.killpg`).

## Nothing left behind

A check that is ended midway (Ctrl-C, SIGTERM, a closed terminal, the gate's own process killed) leaves no process
running, and neither does a mutant that makes a test loop for good:

- mutator starts each run of its test command in a session of its own, and kills that process group only when the run
  passes its time limit. A run that ends any other way, or whose mutator is gone, would leave its test files running.
  So the test command first starts a watchdog (`scripts/src/main/watchdog.ts`): a process outside the group, which
  kills the group once its leader (the command's shell, which runs the tests and stays to the end) or mutator no
  longer exists, and then ends. A watchdog that fails to start costs only that cleanup: the tests run all the same,
  and their status is the run's.
- The step runs mutator through `scripts/src/main/mutator.ts`. When that launcher is told to end (SIGINT, SIGTERM,
  SIGHUP), or the gate that started it is gone, it kills mutator; the watchdogs then end the runs.
- The launcher also gives mutator a temporary directory of its own (`TMPDIR`) and deletes it when mutator ends,
  however it ends: a mutant can keep a test from deleting what it created. So a test makes its temporary files under
  `os.tmpdir()`. That directory is longer than the system's (`$TMPDIR/feishu-cc-run-XXXXXX`, 69 bytes on macOS), and a
  socket's path may hold at most 103 bytes there: the bridge's tests that mutator runs make their sockets at
  `<scratch>/s/run/bridge.sock` (98 bytes in all). The bridge's end-to-end tests point `HOME` at their directory, and
  the socket under a home (`.local/state/feishu-cc/run/bridge.sock`) does not fit under that `TMPDIR`; `scratch`
  (`packages/bridge/test/helpers.ts`) then makes the directory under `/tmp` as `feishu-cc-test-*`. mutator does not
  run those tests (`mutator.run.exclude`) and the second look runs them under the system's `TMPDIR`, where the socket
  fits (98 bytes on macOS), so nothing of the step goes to `/tmp`; a run of them under a long `TMPDIR`
  that is killed before its tests end leaves its `/tmp/feishu-cc-test-*`, which nothing deletes.
- The second look and the catalog kill their commands and delete their copies the same way (`untilStopped` in
  `scripts/src/processes.ts`).
- A test that starts processes outside its run's process group cannot leave their end to its `after` hooks: a mutant's
  run ends at its first failed test, before them, and only the run's group is killed. So each script such a test
  starts ends by itself within a time limit (`scripts/test/children.ts`), and one that started a group of its own
  kills that group as it ends, whatever the code under test does in it (`run` in `scripts/test/watchdog.test.ts`,
  ticket 51). A process the code under test starts in a session of its own, such as a real watchdog, still ends only
  by that code.

What does stay: mutator's workers of the run that was ended (`target/mutation-workers/` in the workspace), which the
next mutator step deletes before it starts. And SIGKILL cannot be handled by the process it kills. When it kills the
launcher along with everything else, no process stays, but the launcher's temporary directory (`feishu-cc-run-*` under
`$TMPDIR`) does. When it kills the launcher alone, mutator runs on to its end and the step reports no verdict.

## Coverage

Every file under a workspace's `src/` must be loaded by its tests, and every function in it called. A function is
named as crapper names it (`Runtime.resource`), an inner named function by its name and the function holding it
(`stop in untilStopped`), and an anonymous one by its number there (`anonymous function 4 in Runtime.resource`). Code
that can only run as a process of its own, such as a command-line entry point, is exempted in
`quality/coverage-baseline.json` with a `reason`, and covered by an end-to-end test that runs it.

## Baselines

A baseline lists findings that are known and tolerated, so code that arrives with debt passes and may only get better.
Each is a JSON file of a workspace, sorted, so that rewriting it gives the same bytes:

| File                               | Entry                                                               | Excuses                         |
| ---------------------------------- | ------------------------------------------------------------------- | ------------------------------- |
| `quality/lint-baseline.json`       | `{ file, rule, count }`                                             | `count` findings of the rule    |
| `quality/crap-baseline.json`       | `{ file, function, crap }`                                          | that function up to that score  |
| `quality/coverage-baseline.json`   | `{ file, function?, reason }` (no function: the whole file)         | code the tests never call       |
| `quality/unmeasured-baseline.json` | `{ file, what, line, nth?, reason }`                                | code no scored function holds   |
| `quality/mutation-baseline.json`   | `{ file, function, from, to, line, nth?, class?, catalog?, note? }` | one surviving mutant            |
| `survivors.json` (catalog)         | `{ "<mutant id>": "<reason>" }`                                     | one catalog mutant              |
| `dry-baseline.json` (at the root)  | `{ left, right }` (files)                                           | one duplicate between the files |

An entry names a place in the code (file, function, the trimmed text of its line, and `nth`, its number among equal
entries on that line, written only past 1), never a line number or byte offset: editing other code leaves it standing,
and two entries of one function are not interchangeable. A mutation entry's `class`, `catalog` and `note` (the UB
review's classification) are kept through every rewrite.

No baseline of findings is edited by hand: a rewrite writes it, and prints what changed. That holds for
`quality/mutation-baseline.json` in full, labels included: a label changes, and a survivor is added, only through a
migration (One survivor, below), so that the commit can quote what the rewrite printed. The files that carry reasons
(`coverage-baseline.json`, `unmeasured-baseline.json`, `survivors.json`) are the ones written by hand.

`npm run baselines` runs the full check and, only when every step passed, writes the tightened baselines and names each
file it wrote or deleted. Any step with a finding that got worse fails, and then nothing is written.

A stale mutation entry says which of two things happened. `killed now`: its mutant ran and a test kills it. `gone, no
mutant of this run has this name`: its code was removed, or its line was edited; after an edit the mutant on the new
line shows up as a survivor beside it, and a migration pairs the two. Check that a `gone` entry's code was meant to go.

### Moving code: a migration

Moving code changes the key of every entry for it. A rewrite given a migration pairs them up:

```sh
npm run baselines -- --migrate=/tmp/moves.json
```

```json
{
  "moves": [
    { "from": "packages/kernel/src/runtime.ts", "to": ["packages/kernel/src/spec.ts"] },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.validate",
      "to": ["packages/kernel/src/spec.ts#validateSpec", "packages/kernel/src/spec.ts#validateDeps"]
    }
  ],
  "adopt": []
}
```

A move says where code went: a whole file (each function keeps its name) or one function, to one place or several (a
split), within one workspace. An entry left without a finding may then pair with a finding left without an entry at a
`to` of its `from`, when everything but the place matches: the same rule, the same mutation (`from` and `to`), a CRAP
score no higher, the same unmeasured shape. Pairs are made as many as possible at once (maximum matching), so the order
of the lists decides nothing; what cannot pair is still worse or stale. A moved mutation survivor that mutator killed
gets the second look like any baseline survivor. The rewrite prints every pair as `old -> new` (for lint, `old -> new
rule: N findings`) and every entry it drops as `dropped from <file>: …`; put them in the commit message, so the commit
shows that each old entry found its new finding and nothing slipped in beside them. The migration file is not
committed.

### One survivor: pair it, relabel it, or list a new one

`survivors` in a migration speaks of single mutants of a workspace's `quality/mutation-baseline.json`. Each is named in
full: `in` (`<workspace>/<file>#<function>`), `from`, `to`, `line`, and `nth` when it is not 1.

```json
{
  "moves": [
    { "from": "packages/kernel/src/runtime.ts#Runtime.use", "to": ["packages/kernel/src/runtime.ts#Runtime.use"] }
  ],
  "survivors": [
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.use",
        "from": "??",
        "to": "||",
        "line": "const deps = def.deps ?? def.after ?? []",
        "nth": 2
      },
      "now": { "in": "packages/kernel/src/runtime.ts#Runtime.use", "line": "return def.after ?? []" },
      "class": "equivalent",
      "catalog": null
    },
    {
      "new": {
        "in": "packages/kernel/src/runtime.ts#Runtime.use",
        "from": "??",
        "to": "||",
        "line": "const taps = def.taps ?? []"
      },
      "class": "equivalent",
      "note": "taps is an array or absent, and an array is never falsy"
    }
  ]
}
```

- `entry` names an entry the baseline has. `class`, `catalog` and `note` beside it set that label, and `null` removes
  it; the rewrite prints `relabelled: … class "dead" -> "equivalent" …`.
- `now`, beside an `entry`, names the survivor that entry stands for after the change. Several entries of one function
  with the same mutation otherwise pair with its survivors in no order anyone chose, and the labels follow the wrong
  one. It only chooses among the pairs the moves allow, so the move is still needed; the rewrite prints the pair as
  `old -> new (<where the migration says it>)`.
- `new` names a survivor no entry excuses, which a rewrite otherwise refuses. It is for a mutant that cannot be
  killed and that no entry can pair with: code that moved may leave an equivalent mutant in another shape. It must give
  the `class`, never `gap` (a gap is a test to write), and in `note` the reason no test can kill it; the rewrite prints
  `new: … class none -> "equivalent"; note none -> "…"`. Try to kill the mutant first, and to delete the code second.

A directive that names no entry of the baseline fails before any mutant runs. One that names no survivor of the run, a
`now` no move allows, an `entry` that leaves the baseline because its mutant is killed, a `new` that an entry already
excuses, or a `new` whose mutant mutator killed and its recheck killed again (mutator's second look, above) fails the
rewrite, and nothing is written.

### A first baseline: adopt

A missing baseline excuses nothing. To start one for a workspace, list it under `adopt`
(`{ "moves": [], "adopt": ["packages/x"] }`) and rewrite with the migration: every finding of that workspace goes into
each of its baselines that does not exist yet, and the rewrite prints each as `adopted: …`; `"."` adopts the root's
`dry-baseline.json`. An existing baseline is never adopted into, and coverage exemptions and unmeasured code carry
reasons, so those are written by hand. A baseline that an earlier rewrite deleted because it had emptied does not
exist either, so adopting its workspace again refills it: the printed list is what to check. The commit says why the
code comes in with the debt and how the list was checked.

### Onboarding a workspace

1. Add it to the root `package.json` `workspaces` (the `measured` step fails on a package under `packages/` that is
   not listed).
2. Run `npm run check`. For each failure, fix the code, or record why not:
   - code outside `src/` and `test/`: `outside` in `quality/gate.json`;
   - a test marked `skip`, `todo` or `expectFailure`: `test.uncounted`; a test file the step cannot run: `test.exclude`;
   - code the tools cannot see and that cannot be rewritten yet: `quality/unmeasured-baseline.json`;
   - a function no test calls that only runs as its own process: `quality/coverage-baseline.json`.
3. Run `npm run check -- mutator` once. If mutants time out under load, lower `mutator.workers` or keep the test
   concurrency at 1; if some tests cannot run inside mutator's worker, exclude them from `mutator.run` with the reason
   and add them back in `mutator.confirm`.
4. Record the remaining findings with an adopt migration, then run `npm run check:full`.
