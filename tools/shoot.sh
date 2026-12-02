#!/usr/bin/env bash
# Rebuild out/ from the snapshot, then capture the four screenshots (board, detail, filtered, model check) the entry hands in, straight from
# the rendered dashboard in headless Chrome (1440x900, within the gate's 1440 long / 800 short sides).
#   tools/shoot.sh <snapshot.json> [detail-slug] [filter-hash]
set -euo pipefail

SNAPSHOT="${1:?usage: tools/shoot.sh <snapshot.json> [detail-slug] [filter-hash]}"
DETAIL="${2:-steakhouse-financial}"
FILTER="${3:-verdict=Farm&sort=verdict&dir=desc}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PROFILE="$(mktemp -d)"
trap 'rm -rf "$PROFILE"' EXIT

cd "$ROOT"
rm -rf out && mkdir -p out screenshots
# The first run may stop at the screenshot check; board.json, data.js and dashboard/ are written by then.
MAKEFUN_OUTPUT_DIR=out node main.ts --input "$SNAPSHOT" || true

page="file://$ROOT/out/dashboard/index.html"
shoot() {
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --no-first-run --no-default-browser-check \
    --user-data-dir="$PROFILE" --window-size=1440,900 --virtual-time-budget=3000 \
    --screenshot="$ROOT/screenshots/$1" "$2" >/dev/null 2>&1
  local size; size=$(wc -c < "$ROOT/screenshots/$1")
  if (( size > 524288 )); then echo "screenshots/$1 is $size bytes, over the 512 KiB cap" >&2; exit 1; fi
  echo "screenshots/$1: $size bytes"
}
shoot 1-board.png "$page"
shoot 2-detail.png "$page#p=$DETAIL"
shoot 3-filtered.png "$page#$FILTER"
shoot 4-model.png "$page#tab=model"

MAKEFUN_OUTPUT_DIR=out node main.ts --input "$SNAPSHOT"
