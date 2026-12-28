#!/usr/bin/env bash
# Serve the gallery exactly like GitHub Pages does — under a /renderkit/ sub-path — with the
# fixture manifests swapped in, WITHOUT touching docs/videos.json or docs/films.json.
#
#   test/fixtures/gallery/preview.sh             # fixtures  → http://localhost:8765/renderkit/
#   test/fixtures/gallery/preview.sh 9000       # another port
#   test/fixtures/gallery/preview.sh --real     # serve the real docs/ data (no fixture swap)
#   test/fixtures/gallery/preview.sh --copy     # snapshot copy instead of live symlinks
#   test/fixtures/gallery/preview.sh --no-serve # only build the preview tree and print its path
#
# By default the site files (index.html, app.js, style.css…) are symlinked to docs/, so edits
# show up on reload; only the manifests and fixture media are copies in the temp dir.
# Serves with serve.py (stdlib http.server + byte-range support, like GitHub Pages, so that
# seeking in <video> works). Ctrl+C stops the server; the temp tree stays in /tmp.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCS="$(cd "$HERE/../../../docs" && pwd)"
PORT=8765
REAL=0
SERVE=1
COPY=0
for arg in "$@"; do
  case "$arg" in
    --real) REAL=1 ;;
    --copy) COPY=1 ;;
    --no-serve) SERVE=0 ;;
    [0-9]*) PORT="$arg" ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

if [ ! -f "$HERE/videos.json" ] || [ ! -d "$HERE/media" ]; then
  echo "fixtures missing — run: node test/fixtures/gallery/make.mjs" >&2
  exit 1
fi

PREVIEW="$(mktemp -d /tmp/renderkit-gallery-preview.XXXXXX)/renderkit"
mkdir -p "$PREVIEW"
if [ "$COPY" -eq 1 ]; then
  cp -R "$DOCS/." "$PREVIEW/"
else
  for f in "$DOCS"/*; do ln -s "$f" "$PREVIEW/"; done
fi
if [ "$REAL" -eq 0 ]; then
  rm -f "$PREVIEW/videos.json" "$PREVIEW/films.json"
  cp "$HERE/videos.json" "$PREVIEW/videos.json"
  cp "$HERE/films.json" "$PREVIEW/films.json"
  mkdir -p "$PREVIEW/_fixtures"
  cp -R "$HERE/media" "$HERE/posters" "$PREVIEW/_fixtures/"
  MODE="fixture manifests"
else
  MODE="real docs/ data"
fi

echo "preview tree: $PREVIEW  ($MODE)"
if [ "$SERVE" -eq 1 ]; then
  echo "open:         http://localhost:$PORT/renderkit/   (Ctrl+C to stop)"
  cd "$PREVIEW/.." && exec python3 "$HERE/serve.py" "$PORT"
fi
