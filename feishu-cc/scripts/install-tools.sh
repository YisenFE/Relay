#!/bin/sh
# Installs crapper, dryer and mutator, with the uv and Python they run on, into .tools/ at the versions pinned in
# scripts/quality-tools.txt. Nothing is written outside .tools/: uv's cache, Python, tool and bin directories and the
# tree-sitter grammar cache are all pointed there. Safe to re-run: every step checks its result first and skips when it
# is already in place; a run interrupted halfway is finished by the next one.
#
# Afterwards the gates call .tools/bin/crapper, .tools/bin/dryer and .tools/bin/mutator.
set -eu

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
MANIFEST="$ROOT/scripts/quality-tools.txt"
TOOLS="$ROOT/.tools"

fail() { echo "install-tools: $*" >&2; exit 1; }

# Prints the manifest lines whose first field is $1, without comments.
manifest() { sed -e 's/#.*//' "$MANIFEST" | awk -v kind="$1" '$1 == kind'; }

# uv's archive is the one platform-specific pin. Stop before writing anything on any other platform.
[ "$(uname -s) $(uname -m)" = "Darwin arm64" ] ||
  fail "the quality tools are pinned only for Apple silicon macOS (uv's aarch64-apple-darwin archive in" \
    "scripts/quality-tools.txt), and this machine is $(uname -s) $(uname -m). npm run check needs them from its tools" \
    "step on; to run it here, pin uv's archive for this platform in that file."


export UV_CACHE_DIR="$TOOLS/uv-cache"
export UV_PYTHON_INSTALL_DIR="$TOOLS/python"
export UV_PYTHON_BIN_DIR="$TOOLS/bin"
export UV_TOOL_DIR="$TOOLS/uv-tools"
export UV_TOOL_BIN_DIR="$TOOLS/bin"
export UV_NO_CONFIG=1
export UV_MANAGED_PYTHON=1
export TREE_SITTER_LANGUAGE_PACK_CACHE_DIR="$TOOLS/tree-sitter"
mkdir -p "$TOOLS/bin" "$TOOLS/downloads"

# --- uv ---------------------------------------------------------------------------------------------------------------
set -- $(manifest uv)
UV_VERSION=$2 UV_URL=$3 UV_SHA256=$4
UV="$TOOLS/uv/uv"
if [ "$("$UV" --version 2>/dev/null | awk '{print $2}')" != "$UV_VERSION" ]; then
  echo "install-tools: uv $UV_VERSION"
  ARCHIVE="$TOOLS/downloads/uv-$UV_VERSION.tar.gz"
  curl -fsSL -o "$ARCHIVE.part" "$UV_URL"
  ACTUAL=$(shasum -a 256 "$ARCHIVE.part" | awk '{print $1}')
  [ "$ACTUAL" = "$UV_SHA256" ] || fail "uv archive sha256 is $ACTUAL, expected $UV_SHA256"
  mv "$ARCHIVE.part" "$ARCHIVE"
  rm -rf "${TOOLS:?}/uv"
  mkdir -p "$TOOLS/uv"
  tar -xzf "$ARCHIVE" -C "$TOOLS/uv" --strip-components 1
  [ "$("$UV" --version | awk '{print $2}')" = "$UV_VERSION" ] || fail "unpacked uv does not report $UV_VERSION"
fi

# --- Python -----------------------------------------------------------------------------------------------------------
set -- $(manifest python)
PYTHON_VERSION=$2
"$UV" python install --no-bin --quiet "$PYTHON_VERSION"

# --- tool checkouts ---------------------------------------------------------------------------------------------------
manifest git | while read -r _ NAME COMMIT URL; do
  DIR="$TOOLS/$NAME"
  if [ "$(git -C "$DIR" rev-parse HEAD 2>/dev/null)" != "$COMMIT" ]; then
    echo "install-tools: $NAME $COMMIT"
    # Fetch from the manifest's URL itself, not a remote: an init interrupted before a remote was added, or a URL
    # changed in the manifest, then needs nothing repaired by hand.
    git init -q "$DIR"
    git -C "$DIR" fetch -q --depth 1 "$URL" "$COMMIT"
    git -C "$DIR" checkout -q --detach FETCH_HEAD
  fi
  [ "$(git -C "$DIR" rev-parse HEAD)" = "$COMMIT" ] || fail "$NAME is not at $COMMIT"
  git -C "$DIR" diff --quiet HEAD || fail "$DIR has local edits; the gates would not measure with the pinned tool"
done

# --- the venv the three tools share -----------------------------------------------------------------------------------
VENV="$TOOLS/venv"
if [ "$("$VENV/bin/python" -c 'import platform; print(platform.python_version())' 2>/dev/null)" != "$PYTHON_VERSION" ]
then
  "$UV" venv --quiet --clear --python "$PYTHON_VERSION" "$VENV"
fi
set --
while read -r _ PACKAGE VERSION; do set -- "$@" "$PACKAGE==$VERSION"; done <<EOF
$(manifest pypi)
EOF
while read -r _ NAME _; do set -- "$@" -e "$TOOLS/$NAME"; done <<EOF
$(manifest git)
EOF
"$UV" pip install --quiet --python "$VENV/bin/python" "$@"

# --- grammars ---------------------------------------------------------------------------------------------------------
"$VENV/bin/python" -I -c 'import sys
from tree_sitter_language_pack import download
download(sys.argv[1:])' $(manifest grammar | awk '{print $2}')

# --- entry points -----------------------------------------------------------------------------------------------------
# Each wrapper sets the grammar cache, so a gate run does not write the default one under the home directory either.
# The upstream ./crapper style wrappers are not used: on first run they build a venv with whatever python3 is on PATH.
# -I: without it Python puts the working directory first on sys.path, and a workspace file such as dataclasses.py
# would replace the standard library module inside the tool.
for NAME in crapper dryer mutator; do
  cat > "$TOOLS/bin/$NAME" <<EOF
#!/bin/sh
TOOLS=\$(CDPATH='' cd -- "\$(dirname -- "\$0")/.." && pwd)
export TREE_SITTER_LANGUAGE_PACK_CACHE_DIR="\$TOOLS/tree-sitter"
exec "\$TOOLS/venv/bin/python" -I -m $NAME "\$@"
EOF
  chmod +x "$TOOLS/bin/$NAME"
done
# Last, so it exists only after everything above succeeded: npm run check compares it with the manifest and refuses
# to measure with tools installed from another version of it.
shasum -a 256 "$MANIFEST" | awk '{print $1}' > "$TOOLS/manifest.sha256"
echo "install-tools: ready in $TOOLS"
