#!/usr/bin/env bash
set -euo pipefail

# RenderKit v1 — One-Time From-Scratch Snapshot Installer for InstaBox Free Tier
# Installs Google Chrome (CPU Vulkan headless), FFmpeg, SuperCollider + sc3-plugins
# from official source, Kokoro-82M ONNX models under /data/, and Node/Playwright worker deps.

echo "[1/6] Installing system dependencies, FFmpeg, and Vulkan libraries..."
sudo apt-get update
sudo apt-get install -y \
  curl wget gnupg ca-certificates \
  libgl1 libegl1 libgles2 libvulkan1 mesa-vulkan-drivers \
  build-essential cmake git pkg-config \
  libjack-jackd2-dev libsndfile1-dev libfftw3-dev \
  libasound2-dev libavahi-client-dev libicu-dev \
  libreadline-dev libxt-dev libudev-dev \
  ffmpeg

echo "[2/6] Installing Google Chrome Stable..."
if ! command -v google-chrome >/dev/null 2>&1; then
  curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | sudo gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg
  echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" | sudo tee /etc/apt/sources.list.d/google-chrome.list
  sudo apt-get update
  sudo apt-get install -y google-chrome-stable
fi

echo "[2b] Verifying Chrome headless without X server..."
google-chrome --headless=new --no-sandbox --ignore-gpu-blocklist --use-angle=vulkan --dump-dom about:blank >/dev/null

echo "[3/6] Building SuperCollider from source (headless NRT server, no Qt/IDE)..."
sudo mkdir -p /data/src /data/models/kokoro /data/renderkit
sudo chown -R "$(whoami)" /data

cd /data/src
if [ ! -d supercollider ]; then
  git clone --depth 1 --recurse-submodules https://github.com/supercollider/supercollider
fi
cd supercollider && mkdir -p build && cd build
cmake .. -DCMAKE_BUILD_TYPE=Release -DSUPERNOVA=OFF -DSC_QT=OFF -DSC_IDE=OFF -DSC_EL=OFF -DNATIVE=ON
make -j"$(nproc)" && sudo make install

echo "[4/6] Building sc3-plugins (JPverb, MdaPiano) and mi-UGens (MiRings, MiPlaits, MiElements)..."
cd /data/src
if [ ! -d sc3-plugins ]; then
  git clone --depth 1 --recurse-submodules https://github.com/supercollider/sc3-plugins
fi
cd sc3-plugins && mkdir -p build && cd build
cmake .. -DSC_PATH=/data/src/supercollider -DCMAKE_BUILD_TYPE=Release -DSUPERNOVA=OFF
make -j"$(nproc)" && sudo make install

cd /data/src
if [ ! -d mi-UGens ]; then
  git clone --depth 1 --recurse-submodules https://github.com/v7b1/mi-UGens
fi
cd mi-UGens && mkdir -p build && cd build
cmake .. -DSC_PATH=/data/src/supercollider -DCMAKE_BUILD_TYPE=Release
make -j1 && sudo make install
sudo mkdir -p /usr/local/share/SuperCollider/Extensions
sudo cp -r /data/src/mi-UGens/build/mi-UGens /usr/local/share/SuperCollider/Extensions/
sudo ldconfig

echo "[5/6] Downloading Kokoro-82M ONNX & voices under /data/models/kokoro..."
GITHUB_REPO="${GITHUB_REPO:-fafa433224/renderkit}"
curl -fL -o /data/models/kokoro/kokoro-v1.0.onnx \
  "https://github.com/${GITHUB_REPO}/releases/download/models-v1/kokoro-v1.0.onnx" || true
curl -fL -o /data/models/kokoro/voices-v1.0.bin \
  "https://github.com/${GITHUB_REPO}/releases/download/models-v1/voices-v1.0.bin" || true

echo "[6/6] Installing Node.js + RenderKit worker runtime under /data/renderkit..."
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

cd /data/renderkit/worker
if [ -f package.json ]; then
  npm install --omit=dev
fi

# Ensure no X server is left running before snapshotting
pkill -f Xvfb || true
rm -rf /data/src

echo "Snapshot preparation complete. Run scripts/create_snapshot.sh next."
