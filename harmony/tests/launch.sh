#!/bin/bash
# Run only on an unlocked test device with the signed app installed.
set -eu
target=${1:?Pass a connected HDC target}
app=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).app.bundleName" "$(dirname "$0")/../AppScope/app.json5")
layout=/data/local/tmp/zterm-launch-$$.json
device() { "${HDC:-hdc}" -t "$target" shell "$@"; }
trap 'device rm -f "$layout" >/dev/null' EXIT
device aa start -a EntryAbility -b "$app" | grep -i 'start ability successfully'
deadline=$((SECONDS+15))
while (( SECONDS < deadline )); do
  device uitest dumpLayout -b "$app" -p "$layout" >/dev/null
  if device cat "$layout" | grep -Eq '配置服务器|添加第一台服务器|Add first server|Configure servers'; then
    echo "ZTerm connections page visible"
    exit 0
  fi
done
echo 'Launcher did not reach the connections page in 15s' >&2
exit 1
