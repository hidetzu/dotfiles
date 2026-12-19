#!/bin/sh
# What sessions call instead of inbox.mjs once the ledger is installed. Never asks for a password: -n fails instead.
exec sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user "$@"
