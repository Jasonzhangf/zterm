#!/usr/bin/env bash
set -euo pipefail

# Prune old release archives on the public Relay updates directory,
# keeping only the latest N versions per platform (default: 10).
KEEP_COUNT="${ZTERM_RELAY_KEEP_COUNT:-10}"
RELAY_SSH_HOST="${ZTERM_RELAY_SSH_HOST:-159.75.134.56}"
RELAY_SSH_USER="${ZTERM_RELAY_SSH_USER:-root}"
RELAY_SSH_KEY="${ZTERM_RELAY_SSH_KEY:-$HOME/.ssh/claw.pem}"
RELAY_UPDATES_DIR="${ZTERM_RELAY_UPDATES_DIR:-/var/lib/zterm-traversal-relay/updates}"

ssh -o ConnectTimeout=10 -o IdentitiesOnly=yes -i "$RELAY_SSH_KEY" \
  "${RELAY_SSH_USER}@${RELAY_SSH_HOST}" \
  "KEEP_COUNT=${KEEP_COUNT} RELAY_UPDATES_DIR='${RELAY_UPDATES_DIR}' python3 - <<'PY'
import os, re

updates_dir = os.environ['RELAY_UPDATES_DIR']
keep = max(1, int(os.environ.get('KEEP_COUNT', '10')))
entries = os.listdir(updates_dir)

# 1) Android versioned APKs: zterm-X.Y.Z.BUILD.apk and zterm-X.Y.Z.BUILD.1.apk
android_re = re.compile(r'^zterm-(\d+)\.(\d+)\.(\d+)\.(\d+)(?:\.1)?\.apk$')
android_by_build = {}
for name in entries:
    m = android_re.match(name)
    if not m:
        continue
    key = tuple(int(g) for g in m.groups())
    android_by_build.setdefault(key, []).append(name)

android_sorted = sorted(android_by_build.keys(), reverse=True)
deleted_android = 0
for key in android_sorted[keep:]:
    for name in android_by_build[key]:
        os.remove(os.path.join(updates_dir, name))
        deleted_android += 1

# 2) Mac archives: zterm-mac-X.Y.Z.BUILD-arm64.tar.gz
mac_re = re.compile(r'^zterm-mac-(\d+)\.(\d+)\.(\d+)\.(\d+)-.*\.tar\.gz$')
mac_items = []
for name in entries:
    m = mac_re.match(name)
    if not m:
        continue
    key = tuple(int(g) for g in m.groups())
    mac_items.append((key, name))

mac_items.sort(key=lambda x: x[0], reverse=True)
deleted_mac = 0
for _, name in mac_items[keep:]:
    os.remove(os.path.join(updates_dir, name))
    deleted_mac += 1

remaining = len(os.listdir(updates_dir))
# 3) HarmonyOS Web-OTA archives: zterm-harmony-web-X.Y.Z.BUILD.zip
harmony_re = re.compile(r'^zterm-harmony-web-(\d+)\.(\d+)\.(\d+)\.(\d+)\.zip$')
harmony_items = []
for name in entries:
    m = harmony_re.match(name)
    if not m:
        continue
    key = tuple(int(g) for g in m.groups())
    harmony_items.append((key, name))

harmony_items.sort(key=lambda x: x[0], reverse=True)
deleted_harmony = 0
for _, name in harmony_items[keep:]:
    os.remove(os.path.join(updates_dir, name))
    deleted_harmony += 1

remaining = len(os.listdir(updates_dir))
print(f'[relay-prune] keep={keep} deleted_android={deleted_android} deleted_mac={deleted_mac} deleted_harmony={deleted_harmony} remaining_files={remaining}')
PY"
