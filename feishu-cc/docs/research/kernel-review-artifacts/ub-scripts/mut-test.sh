#!/bin/sh
# Mutant test command = the kernel catalog's own RUN (mutations.mjs: every behaviour test file except tarball.test.ts and
# known-by-design.test.ts, --test-timeout=30000 --test-force-exit), plus:
#   --preserve-symlinks --preserve-symlinks-main: mutator's worker links test/ to the real tree, and the tests import the
#     kernel by package name; without these flags Node realpaths each test file and loads the UNMUTATED src/.
#   --test-concurrency=4: several mutator workers share 18 cores.
#   --test-skip-pattern=R11e: a 9 s heap-growth threshold that is load-sensitive; survivors are re-run with it.
#   types.test.ts excluded: it spawns tsc, which realpaths the linked worker and cannot type the package there (every
#     @ts-expect-error turns unused). Mutants are therefore judged by runtime behaviour only; tsc never sees them.
exec node --preserve-symlinks --preserve-symlinks-main --conditions=dreamux-source --test --test-timeout=30000 --test-force-exit \
  --test-concurrency=4 --test-skip-pattern=R11e $(ls test/*.test.ts | grep -v -E 'tarball|known-by-design|types.test')
