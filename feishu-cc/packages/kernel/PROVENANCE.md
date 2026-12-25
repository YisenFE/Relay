# Provenance

This package is the L0 plugin kernel of dreamux-next, the user's private repository, maintained here from M2 on.
dreamux-next is no longer synced. Every change made to the imported code is listed below with its reason, so that
`git diff 094a0c5 -- packages/kernel` reads against this file.

Since 2026-12-24 feishu-cc lives in the Relay repository, whose history begins with the import. The commits named here,
094a0c5 and 011b58d among them, are in the user's local repository simples: run the `git` commands of this file there,
up to its commit a5394e2, which the import equals.

## Source

- Repository: https://github.com/YisenFE/dreamux-next (private, read only).
- Commit: `65b2298c9a27400f7fc385e033309907fee25cc3` (2026-10-15), directory `packages/kernel`, imported with
  `git archive` in commit 094a0c5. Byte for byte equal to the upstream tree.

## Patches

1. **Review fixes** (`docs/research/kernel-review-artifacts/fixes.diff` at the repository root): the three fixes of the
   code review (`docs/research/kernel-code-review.md`):
   - `computeOrder` (`src/order.ts`) prunes leftovers that have no successor before walking the cycle, so a dependent
     of a loop no longer dead-ends the walk and the error names the loop;
   - a fragment built after its scope or generation went away is disposed through `Runtime.retire` (in
     `Runtime.attach`), and a new `Runtime.holdBuilds` makes `settled()` and the wait before re-activation wait for
     builds still running when a generation stops being live or staging (called from `close`, `discard`, `commit` and
     `disable`);
   - a fragment whose setup returned after its timeout reports a failing late `dispose` through `onError` instead of
     dropping it (`Runtime.build`).
2. **Regression tests for those fixes**: `test/review-fixes-2.test.ts`, copied from
   `docs/research/kernel-review-artifacts/`.

After these two steps (commit 011b58d) `src/*.ts`, `package.json`, `mutations.mjs` and `survivors.json` have the
sha256 sums the review recorded for its starting copy, and the test file is identical to the one it ran: the numbers of
`docs/research/kernel-ub-review.md` were measured on exactly this code. The review kept the sums in a scratch directory
(`ub-review/log/pristine.sha256`); they are copied here so that anyone can check them with
`git show 011b58d:./packages/kernel/<file> | shasum -a 256` from feishu-cc/:

```
913529f1f63c28e308d7375bfae5512ff926d076f694ab988ac01390a899d640  src/api.ts
86c6f543321c27a6d9787ea20994a8c178053ba5d2d65abbbabd6d9230c3aa91  src/index.ts
5b311e6f74cbf4fd68ed3561eca84fffe02a439a4ebfb6ddc465af63dc7ddab7  src/order.ts
4314664627ce6ac85a7cbfb7a9e7062ce9166feb29375cd405b486398747ea67  src/runtime.ts
d5d514ae61faaceaca29178fb24f235b51680b75da22c411d422af78f722267a  package.json
bec7580a736c869a0f6952c05886ab98971fa1b1d6ff1e4affe3c66eb6363902  mutations.mjs
baea8470393157f3179af92a8812917d57afa4edc586bc1db6cfc8a44f121990  survivors.json
```

Through M2 `src/*.ts` kept these sums, and the changes below touched only `package.json` and `mutations.mjs`. From
M3 on, `src/` changes on purpose: feishu-cc's M3 removes features and dead code and restructures the kernel
(`docs/plan.md` at the repository root, M3); `docs/kernel-spec.md` §18 lists each change.

## Changes to fit this repository

Each is the smallest change that makes the imported code type-check and pass its tests here. None touches `src/`.

1. **Compiler settings** (`tsconfig.json`, new `test/tsconfig.json`). Upstream's `tsconfig.json` extended the root
   `tsconfig.base.json` of dreamux-next; that file's settings are now inlined in `tsconfig.json`, unchanged. The
   repository's own `tsconfig.base.json` adds `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`,
   `noPropertyAccessFromIndexSignature`, `noImplicitReturns` and more; under it `src/` has 66 findings, and
   fixing them would move the find texts of the mutation catalog. M3 rewrites that code; until then the kernel keeps the
   settings it was written for. `test/tsconfig.json` type-checks `test/` and `src/` without emitting, as upstream's
   root `tsconfig.check.json` did; `tsconfig.json` still builds `dist/` for the tarball test. It sits in `test/`
   because oxlint's type-aware rules take each file's nearest `tsconfig.json`: from one that does not include the
   tests, the package's own name resolves to nothing and every use of the kernel reads as an error type.
   In feishu-cc's M4 (implementation ticket 19) `src/` moved to the repository's `tsconfig.base.json`: `tsconfig.json`
   now extends it and checks `src/` only. The settings copied from dreamux-next, and the build of `dist/`, moved
   unchanged to `tsconfig.build.json` (prepack: `tsc -b tsconfig.build.json --force`); `test/tsconfig.json` and
   `test/types.test.ts` still check the tests with them, since those and the build run in the gate's copies of the
   workspace, which do not hold the repository's `tsconfig.base.json` (`docs/kernel-spec.md` §18.16).
   In implementation ticket 44 the gate's copies came to carry `tsconfig.base.json`, and the rest moved: the tests,
   the type tests and the build of `dist/` all use `tsconfig.json`'s settings, and the settings copied from
   dreamux-next are gone from the package. `tsconfig.build.json` now only adds what emitting needs.
2. **TypeScript 7** (this repository's compiler; the review measured with 5.9.3):
   - `test/types.test.ts`, `test/tarball.test.ts`: TypeScript 7's `package.json` exports no `bin/tsc`, so
     `require.resolve('typescript/bin/tsc')` throws `ERR_PACKAGE_PATH_NOT_EXPORTED`. The path is now built from
     `require.resolve('typescript/package.json')`; it is the same file.
   - `test/types.test.ts` T5: TypeScript 7 no longer heads the message with "not assignable to parameter of type
     'NotInPublishes'"; the elaboration line ("Property '…publishes' is missing in type … but required in type
     'NotInPublishes'") is printed by both 5.9.3 and 7, so the two assertions match that line instead. Checked
     against both compilers' output.
   - `test/mechanisms.test.ts` K11: TypeScript 7's JavaScript API has no `createPrinter`/`createSourceFile`
     (`require('typescript')` exports only `version`). K11 printed a line count normalized by that printer; it asserted
     nothing on it. That count is dropped; the raw count is still printed, and every assertion of K11 is unchanged.
3. **`test/review-fixes-2.test.ts`**: RF1 passed three plain object literals with `deps` to `use()`, a type error under
   5.9.3 as well (the review never type-checked this file). They are wrapped in `host.plugin(…)`, which returns its
   argument unchanged at run time.
4. **`test/tarball.test.ts`**: it copied the repository's `.npmrc` into the scratch app; feishu-cc has no `.npmrc`. The
   app now installs with the user's npm settings, the ones the workspace was installed with, so semver still came from
   npm's cache (until M3 removed the dependency).
5. **`.gitignore`**: `dist/` added. The tarball test's prepack writes it; upstream ignored it at its root.
6. **semver**: the lockfile resolved `^7.8.5` to 7.8.6, the version the review ran with. M3 removed the dependency
   (`docs/kernel-spec.md` §18.5).
7. **`mutations.mjs`, `F-attach-reason`**: its find text was the line the review fix replaced
   (`void this.release(f, …)` in `Runtime.attach`), so it mutated nothing. It now finds the fixed call,
   `this.retire([f], [], f.node.closing ? 'close' : f.gen.end ?? 'rollback'`, and replaces the reason with
   `'rollback'`: the same mutation, the rewrite the code review ran (`kernel-code-review.md`, 320/330). Every other
   find text occurs exactly once in the patched code.

8. **`package.json`**: `"private": true`, since the package is not published from here; the `mutate` script is
   removed, since it ran upstream's `scripts/mutate.mjs`, which this repository does not have (the gate's mutator and
   catalog steps take its place).

## How the tests run here

Upstream's `npm test` ran every test file. The gate runs them as `quality/gate.json` says, each difference with its
reason there:

- the test step, which also measures coverage, leaves out `test/tarball.test.ts` (it packs and installs the package,
  loading no `src/`) and skips R11e by its exact name (its heap threshold always fails under coverage);
- the two R8 tests of `test/known-by-design.test.ts` are `todo` and fail on purpose; the step lists them as uncounted,
  with their reason, instead of reading them as passed;
- mutator's workers leave out the tarball and type tests and R11e, and run the test files with at most four at a time;
  the confirm run in full copies adds the type tests back;
- the catalog step runs each catalog mutant's own command, which includes the tarball test and R11e.

Kept on purpose until M3: the package name `@excitedjs/dreamux-kernel` (the tests import the package by its own name),
the `dreamux-source` export condition, the `dist/` entries of `exports`, and the source formatting. The catalog's find
texts and the tests depend on all of them.
