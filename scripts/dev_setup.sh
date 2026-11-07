#!/usr/bin/env bash
# One-command local dev setup (the sandbox resets installed packages between turns).
set -euo pipefail
cd "$(dirname "$0")/.."

echo "── node ──────────────────────────────────────────"
if [ ! -x /home/user/.tools/node/bin/node ]; then
  mkdir -p /home/user/.tools && cd /home/user/.tools
  curl -sL "https://nodejs.org/dist/v24.11.0/node-v24.11.0-linux-x64.tar.xz" -o node.tar.xz
  tar -xf node.tar.xz && rm node.tar.xz && mv node-v24.11.0-linux-x64 node
  cd -
fi
export PATH=/home/user/.tools/node/bin:$PATH
node --version

echo "── ffmpeg ────────────────────────────────────────"
if ! command -v ffmpeg >/dev/null; then
  sudo -n apt-get update -qq && sudo -n apt-get install -y -qq ffmpeg
fi
ffmpeg -version | head -1

echo "── python deps ───────────────────────────────────"
python3 -m pip install --quiet -r server/requirements-dev.txt
echo "python deps ok"
