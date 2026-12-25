#!/bin/sh
# Coverage for crapper: every behaviour test except tarball.test.ts (it only packs and installs dist/; it loads no src/
# in-process and its prepack writes dist/), with R11e skipped (a heap-growth threshold that V8 coverage instrumentation
# breaks). Raw LCOV is merged per file, because src/api.ts is imported three times (twice with ?copy=).
set -e
cd /private/tmp/claude-501/s/647837354025/scratchpad/ub-review/kernel-ws/packages/kernel
rm -rf coverage && mkdir -p coverage
node --conditions=dreamux-source --test --experimental-test-coverage --test-coverage-include='src/**' \
  --test-skip-pattern=R11e \
  --test-reporter=lcov --test-reporter-destination=coverage/raw.lcov \
  --test-reporter=spec --test-reporter-destination=coverage/spec.txt \
  $(ls test/*.test.ts | grep -v tarball)
node /private/tmp/claude-501/s/647837354025/scratchpad/ub-review/scripts/merge-lcov.mjs coverage/raw.lcov > coverage/lcov.info
