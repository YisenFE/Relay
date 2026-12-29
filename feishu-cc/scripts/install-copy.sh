#!/bin/sh
# npm run install:feishu-cc, at the root of the Relay checkout: copies the committed feishu-cc to
# ~/.local/share/feishu-cc/app, with its own node_modules, and runs `feishu-cc install` from there, the arguments passed
# on. The bridge and the permission hook run from that copy for as long as it is installed, so the checkout may be
# worked in and change its branch meanwhile. The copy is made whole beside the installed one before it takes its place:
# when that fails, the installed one is as it was.
set -eu

SOURCE=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
BASE="$HOME/.local/share/feishu-cc"
APP="$BASE/app"
NEXT="$BASE/app.next"

COMMIT=$(git -C "$SOURCE" rev-parse --short HEAD)
echo "✓ 要装的提交：$(git -C "$SOURCE" log -1 --format='%h %s')"
[ -z "$(git -C "$SOURCE" status --porcelain -- .)" ] || echo "- feishu-cc/ 里有没提交的改动，这次不会装上"

rm -rf "${NEXT:?}"
mkdir -p "$NEXT"
git -C "$SOURCE" archive --output "$NEXT/source.tar" HEAD
tar -xf "$NEXT/source.tar" -C "$NEXT"
rm "${NEXT:?}/source.tar"
echo "$COMMIT" > "$NEXT/COMMIT"
npm ci --prefix "$NEXT" --omit=dev --no-audit --no-fund --loglevel=error

rm -rf "${APP:?}"
mv "$NEXT" "$APP"
echo "✓ 代码：复制到了 $APP"
exec "$APP/packages/bridge/src/cli/feishu-cc.ts" install "$@"
