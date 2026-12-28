#!/usr/bin/env bash
set -euo pipefail

# RenderKit v1 — InstaBox Job Entrypoint
# Runs SuperCollider NRT + Kokoro TTS in parallel, renders deterministic Chrome frames
# into FFmpeg libx264, muxes audio with FFmpeg sidechaincompress ducking, cleans temp frames,
# and writes the exit status to /data/job/exit.

PAYLOAD_PATH="${1:-/data/job/payload.json}"
JOB_DIR="/data/job"
OUT_DIR="${JOB_DIR}/out"
WORKER_DIR="/data/renderkit/worker"

mkdir -p "${OUT_DIR}" "${JOB_DIR}/frames"

cleanup_exit() {
  local code=$?
  rm -rf "${JOB_DIR}/frames"
  echo "${code}" > "${JOB_DIR}/exit"
  exit "${code}"
}
trap cleanup_exit EXIT

# 1. Run SuperCollider NRT + Kokoro TTS in parallel
node "${WORKER_DIR}/audio_sc.js" "${PAYLOAD_PATH}" "${OUT_DIR}" > "${OUT_DIR}/sc_meta.json" &
PID_SC=$!

node "${WORKER_DIR}/tts_kokoro.js" "${PAYLOAD_PATH}" "${OUT_DIR}" > "${OUT_DIR}/vo_meta.json" &
PID_VO=$!

wait "${PID_SC}"
wait "${PID_VO}"

# Extract generated timeline events so Chrome visual shaders match SuperCollider timestamps
node -e '
const fs = require("fs");
const meta = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
fs.writeFileSync(process.argv[2], JSON.stringify(meta.events || []));
' "${OUT_DIR}/sc_meta.json" "${OUT_DIR}/events.json"

# 2. Deterministic Frame-by-Frame Chrome Capture -> video_only.mp4
node "${WORKER_DIR}/renderer.js" "${PAYLOAD_PATH}" "${OUT_DIR}" "${OUT_DIR}/events.json"

# 3. Mux Video + SuperCollider Mix (+ optional Kokoro Voiceover with sidechaincompress ducking)
if [ -f "${OUT_DIR}/vo.wav" ]; then
  ffmpeg -y \
    -i "${OUT_DIR}/video_only.mp4" \
    -i "${OUT_DIR}/sc_mix.wav" \
    -i "${OUT_DIR}/vo.wav" \
    -filter_complex "[2:a]apad[vo_pad];[vo_pad]asplit=2[vo_sc][vo_mix];[1:a][vo_sc]sidechaincompress=threshold=0.04:ratio=6:attack=10:release=220[ducked];[ducked][vo_mix]amix=inputs=2:duration=first:normalize=0[aout]" \
    -map 0:v:0 -map "[aout]" \
    -c:v copy -c:a aac -b:a 192k \
    -shortest -movflags +faststart \
    "${OUT_DIR}/out.mp4"
else
  ffmpeg -y \
    -i "${OUT_DIR}/video_only.mp4" \
    -i "${OUT_DIR}/sc_mix.wav" \
    -map 0:v:0 -map 1:a:0 \
    -c:v copy -c:a aac -b:a 192k \
    -shortest -movflags +faststart \
    "${OUT_DIR}/out.mp4"
fi

rm -f "${OUT_DIR}/video_only.mp4"
echo "RenderKit job completed: ${OUT_DIR}/out.mp4"
