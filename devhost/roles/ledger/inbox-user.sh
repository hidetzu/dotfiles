#!/bin/sh
# Installed as /usr/local/lib/roles-ledger/inbox-user (root:root 0755). Runs as roles-ledger, through sudo without a password.
# A session reaches the ledger only through here: the database is roles-ledger's, and this sets INBOX_MODE=user,
# so the owner's commands (resume, register) are refused. Nothing from the caller's environment passes but
# INBOX_WHO (sudoers env_keep; a name the caller gives itself, not an identity) and the directory it stands in.
caller_dir=$PWD
# Whatever the ledger creates (the queue, its log) is the ledger's alone.
umask 077
cd / || exit 1
exec /usr/bin/env -i PATH=/usr/bin:/bin HOME=/var/lib/roles-ledger INBOX_HOME=/var/lib/roles-ledger \
  INBOX_MODE=user INBOX_CWD="$caller_dir" INBOX_WHO="${INBOX_WHO:-${SUDO_USER:-unknown}}" \
  /usr/bin/node /usr/local/lib/roles-ledger/inbox.mjs "$@"
