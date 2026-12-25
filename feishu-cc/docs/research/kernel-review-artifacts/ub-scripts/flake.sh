#!/bin/sh
# Flake check: the mutant test command, on the UNMUTATED pristine copy, 4 loops in parallel (the mutator ran 4 workers),
# 4 runs each = 16 runs. Any failure here would be a false kill in the mutation run.
cd /private/tmp/claude-501/s/647837354025/scratchpad/ub-review/kernel-ws/experiments/_pristine || exit 1
mkdir -p /private/tmp/claude-501/s/647837354025/scratchpad/ub-review/log/flake
for w in 1 2 3 4; do
  ( for i in 1 2 3 4; do
      /private/tmp/claude-501/s/647837354025/scratchpad/ub-review/scripts/mut-test.sh > /private/tmp/claude-501/s/647837354025/scratchpad/ub-review/log/flake/w$w-$i.txt 2>&1
      echo "w$w-$i exit=$?"
    done ) &
done
wait
