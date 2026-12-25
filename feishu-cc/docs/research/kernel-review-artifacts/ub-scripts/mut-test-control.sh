#!/bin/sh
# Control for the canary: the same command WITHOUT --preserve-symlinks.
exec node --conditions=dreamux-source --test --test-timeout=30000 --test-force-exit \
  --test-concurrency=4 --test-skip-pattern=R11e $(ls test/*.test.ts | grep -v -E 'tarball|known-by-design')
