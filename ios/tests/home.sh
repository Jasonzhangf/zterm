#!/bin/bash
# Use a screenshot from a clean simulator with the Chinese connections page open.
# xcrun simctl io "$UDID" screenshot home.png
# pnpm --dir ios run test:home "$PWD/home.png"
set -euo pipefail
capture=${1:?Pass a full-resolution screenshot of the empty connections page}
text=$(tesseract "$capture" stdout -l chi_sim --psm 11 | tr -d '[:space:]')
for label in 设置 网络策略 添加服务器; do
  if [[ "$text" != *"$label"* ]]; then
    echo "Missing readable text on the iOS connections page: $label" >&2
    exit 1
  fi
done
echo "Chinese connections page and actions are readable."
