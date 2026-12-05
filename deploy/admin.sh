#!/usr/bin/env bash
# SERVER PORTAL users and address (this Mac only).
#
#   deploy/admin.sh create <name> [owner|admin|viewer]   add a portal user (first one: owner)
#   deploy/admin.sh reset <name>                         set a new password
#   deploy/admin.sh list                                 show portal users
#   deploy/admin.sh url                                  print the portal address
#   deploy/admin.sh open                                 open the portal in the browser
set -euo pipefail
source "$(dirname "$0")/common.sh"

cmd="${1:-}"
case "$cmd" in
  url | open)
    [[ -n "$PM_ADMIN_PORT" ]] || die "no portal port yet: run deploy/install.sh first"
    if [[ "$cmd" == "url" ]]; then admin_url; else open "$(admin_url)"; fi
    ;;
  create | reset | list)
    [[ -f "$APP_DIR/admin-cli.mjs" ]] || die "not installed: run deploy/install.sh first"
    NODE="$(find_node)"
    DATA_DIR="$DATA_DIR" "$NODE" "$APP_DIR/admin-cli.mjs" "$@"
    ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
