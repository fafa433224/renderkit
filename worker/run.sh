#!/usr/bin/env bash
# RenderKit v2 — InstaBox job entrypoint (uploaded by the control plane, together with lib/).
#
#   run.sh preflight               prints a JSON capability report of the machine
#   run.sh render   PAYLOAD.json   scene -> frames -> ffmpeg + audio -> /data/job/out/out.mp4
#   run.sh stitch   PAYLOAD.json   join chapter MP4s with transitions -> out.mp4
#
# Contract with the control plane (edge/queue.js):
#   /data/job/progress.json  {"stage","frame","totalFrames","progress","msg"}  polled while running
#   /data/job/exit           exit code (written on exit, any path)
#   /data/job/stats.json     stats + captions (read after success)
#   /data/job/run.log        stdout/stderr (returned in job.error.log on failure)
set -uo pipefail

RK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export RK_DIR
export JOB_DIR="${RK_JOB_DIR:-/data/job}"
MODE="${1:-render}"
PAYLOAD="${2:-$JOB_DIR/payload.json}"

case "$MODE" in
  preflight)
    exec node "$RK_DIR/lib/preflight.js"
    ;;
  render|stitch)
    mkdir -p "$JOB_DIR/out" "$JOB_DIR/frames"
    rm -f "$JOB_DIR/exit" "$JOB_DIR/progress.json" "$JOB_DIR/stats.json"
    cleanup() {
      local code=$?
      rm -rf "$JOB_DIR/frames"
      echo "$code" > "$JOB_DIR/exit"
    }
    trap cleanup EXIT
    export RK_JOB_DIR="$JOB_DIR"
    echo "RenderKit runtime $(node -p "require('$RK_DIR/package.json').version" 2>/dev/null) mode=$MODE host=$(hostname) cpus=$(nproc)"
    node "$RK_DIR/lib/pipeline.js" "$MODE" "$PAYLOAD"
    ;;
  *)
    echo "usage: run.sh [preflight|render|stitch] [payload.json]" >&2
    exit 2
    ;;
esac
