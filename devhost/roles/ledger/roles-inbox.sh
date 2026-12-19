#!/bin/sh
# What role sessions call instead of inbox.mjs once the ledger is installed. setup-arch.sh installs it root-owned as
# /usr/local/lib/roles-ledger/roles-inbox, which role settings allow by that path (Claude Code's settings deny sudo).
# It runs this one sudo form and nothing else. Never asks for a password: -n fails instead.
# It runs with the session's environment, so nothing is looked up through it: a "sudo" the session put early in PATH
# would otherwise run, unasked, behind the path the settings allow.
PATH=/usr/bin:/bin
export PATH
unset ENV BASH_ENV
exec /usr/bin/sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user "$@"
