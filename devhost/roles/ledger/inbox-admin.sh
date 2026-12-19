#!/bin/sh
# Installed as /usr/local/lib/roles-ledger/inbox-admin (root:root 0755). Runs as roles-ledger, through sudo WITH the
# owner's password (sudoers, timestamp_timeout=0): the one way to resume a project or register one.
caller_dir=$PWD
# Whatever the ledger creates (the queue, its log) is the ledger's alone.
umask 077
cd / || exit 1
exec /usr/bin/env -i PATH=/usr/bin:/bin HOME=/var/lib/roles-ledger INBOX_HOME=/var/lib/roles-ledger \
  INBOX_MODE=admin INBOX_CWD="$caller_dir" INBOX_WHO=owner \
  /usr/bin/node /usr/local/lib/roles-ledger/inbox.mjs "$@"
