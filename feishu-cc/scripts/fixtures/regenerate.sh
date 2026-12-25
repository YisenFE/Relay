#!/bin/sh
# Runs the installed quality tools (npm run tools:install) on fixtures/sample, and scripts/tool-view.py on it and on
# fixtures/blind, and keeps what they write in fixtures/out/, the input of the gate tests in scripts/test/. Run it again
# after the tools change; scripts/test/e2e.test.ts fails while the tool views here are out of date.
set -eu
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
TOOLS="$HERE/../../.tools/bin"
cd "$HERE/sample"
rm -rf coverage .metrics target
mkdir -p coverage
node --test --experimental-test-coverage --test-coverage-include='src/**' \
  --test-reporter=lcov --test-reporter-destination=coverage/lcov.info test/sample.fixture.ts
"$TOOLS/crapper" --no-coverage src > /dev/null
mkdir -p "$HERE/out-tmp"
cp .metrics/crap.edn "$HERE/out-tmp/crap-no-coverage.edn"
"$TOOLS/crapper" --use-existing-coverage src > /dev/null
"$TOOLS/dryer" --threshold 0.8 src > /dev/null
set +e
"$TOOLS/mutator" --mutate-all --use-existing-coverage --max-workers 4 --test-command 'node --test test/sample.fixture.ts' src > /dev/null
[ $? -eq 3 ] || { echo 'regenerate: expected mutator to report survivors (exit 3)' >&2; exit 1; }
set -e
OUT="$HERE/out"
rm -rf "${OUT:?}"
mkdir -p "$OUT"
cp coverage/lcov.info .metrics/crap.edn .metrics/dry.edn "$OUT/"
cp .metrics/mutate/*.edn "$OUT/"
mv "$HERE/out-tmp/crap-no-coverage.edn" "$OUT/"
rmdir "$HERE/out-tmp"
rm -rf coverage .metrics target
ROOT="$HERE/../.."
for NAME in sample blind; do
  "$ROOT/.tools/venv/bin/python" -I "$ROOT/scripts/tool-view.py" "$ROOT" "scripts/fixtures/$NAME" > "$OUT/tool-view-$NAME.json"
done
# Laid out the way the format step wants it.
"$ROOT/node_modules/.bin/oxfmt" "$OUT"/tool-view-*.json
ls "$OUT"
