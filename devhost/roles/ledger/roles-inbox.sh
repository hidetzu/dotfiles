#!/bin/sh
# What role sessions call instead of inbox.mjs once the ledger is installed. setup-arch.sh installs it root-owned as
# /usr/local/lib/roles-ledger/roles-inbox, which role settings allow by that path (Claude Code's settings deny sudo).
# It runs this one sudo form and nothing else. Never asks for a password: -n fails instead.
exec sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user "$@"
