#!/usr/bin/env bash
# Build eval/.runs/wv-final: baselines + scu v1 from wv-main, scu (v3) from wv-scu-v3.
set -euo pipefail
R="$(dirname "$0")/.runs"
rm -rf "$R/wv-final" && mkdir -p "$R/wv-final"
cp "$R/wv-main/config.json" "$R/wv-final/config.json"
ln -s ../wv-main/browser-use "$R/wv-final/browser-use"
ln -s ../wv-main/claude-computer-use "$R/wv-final/claude-computer-use"
ln -s ../wv-main/scu "$R/wv-final/scu-v1"
ln -s ../wv-scu-v3/scu "$R/wv-final/scu"
