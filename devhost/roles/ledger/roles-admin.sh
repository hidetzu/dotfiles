#!/bin/sh
# The owner's commands, typed at a terminal. Each asks for the sudo password (sudoers sets timestamp_timeout=0).
#   roles-admin register <work directory> [--project NAME]   copy its repositories and routing into the ledger
#   roles-admin resume <PROJECT|--all>
#   roles-admin stop <PROJECT|--all> --reason TEXT | stops
set -eu
here=$(dirname "$(readlink -f "$0")")
admin="sudo -u roles-ledger /usr/local/lib/roles-ledger/inbox-admin"
case "${1:-}" in
  register)
    shift
    [ $# -ge 1 ] || { echo "usage: roles-admin register <work directory> [--project NAME]" >&2; exit 1; }
    dir=$(readlink -f "$1"); shift
    # Read as the owner (the ledger cannot read a home directory), shown, then handed to the ledger.
    json=$(node "$here/../repos.mjs" export "$dir" "$@")
    printf '%s\n' "$json"
    printf '%s\n' "$json" | $admin register
    ;;
  resume|stop|stops) $admin "$@" ;;
  *) echo "usage: roles-admin register|resume|stop|stops ..." >&2; exit 1 ;;
esac
