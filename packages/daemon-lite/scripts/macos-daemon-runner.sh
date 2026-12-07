#!/usr/bin/env bash
set -euo pipefail

support="$(dirname "$(realpath "$0")")"
bundle="$support/ZTermDaemon.app/Contents/MacOS"
daemon="$bundle/ZTerm Daemon"
media="$bundle/zterm-daemon"
config="$support/terminal-config-command.cjs"
node_bin="${ZTERM_NODE_EXE:-node}"
export ZTERM_MEDIA_RS_BIN="$media"

case "${1:-}" in
  config)
    shift
    exec "$node_bin" "$config" daemon-config "$@"
    ;;
  start|stop|restart)
    action="$1-service"
    shift
    exec "$daemon" "$action" "$@"
    ;;
  service-status)
    shift
    exec "$daemon" status "$@"
    ;;
  ""|help) exec "$daemon" --help ;;
  *) exec "$daemon" "$@" ;;
esac
