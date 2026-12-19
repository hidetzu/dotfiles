#!/usr/bin/env bash
# Moves the owner's queue (~/.claude/roles) into the installed ledger (/var/lib/roles-ledger), once.
#
#   sudo bash migrate-arch.sh            prints what it would do, and changes nothing
#   sudo bash migrate-arch.sh --apply    does it
#
# Order, so no row is lost or written twice:
#   1. ~/.claude/roles/MOVED is written: from then on inbox.mjs refuses there (a running watch or session gets an error,
#      not a copy nobody reads). Stop the role sessions and slack-watch first anyway.
#   2. queue.db is copied with SQLite's backup (a consistent copy, WAL included) and log.jsonl alongside.
#   3. Each work directory in the old config.json is registered (read as the owner, written by the ledger).
# The old files stay where they are. To undo before anything uses the ledger: remove ~/.claude/roles/MOVED.
# The "slack" section stays in the old config.json: slack-watch reads it there.
set -euo pipefail

apply=false
for arg in "$@"; do
  case "$arg" in
    --apply) apply=true ;;
    *) echo "migrate: unknown argument $arg (give --apply)" >&2; exit 1 ;;
  esac
done
die() { echo "migrate: $*" >&2; exit 1; }
say() { echo "$*"; }

owner=${SUDO_USER:-}
user=roles-ledger
data=/var/lib/roles-ledger
lib=/usr/local/lib/roles-ledger
[ "$(id -u)" -eq 0 ] || die "run it with sudo (it reads SUDO_USER to know the owner)"
[ -n "$owner" ] && [ "$owner" != root ] || die "run it with sudo from the owner's account, not as root directly"
{ [ -x "$lib/inbox-admin" ] && id "$user" >/dev/null 2>&1; } || die "the ledger is not installed. Run setup-arch.sh --apply first"
ownerhome=$(getent passwd "$owner" | cut -d: -f6)
old=${OLD_HOME:-$ownerhome/.claude/roles}
[ -f "$old/config.json" ] || die "$old/config.json is missing: nothing to move"
[ ! -e "$old/MOVED" ] || die "$old/MOVED exists: already moved ($(cat "$old/MOVED"))"
[ ! -e "$data/queue/queue.db" ] || die "$data/queue/queue.db exists: the ledger already has a queue. Nothing was changed"

# Everything below reads the owner's files as the owner, with the ledger's root-owned code, never the session-writable copy.
asowner() { sudo -u "$owner" -H "$@"; }
dirs=$(asowner /usr/bin/node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  for (const p of c.projects ?? []) if (typeof p === "string") console.log(p);' "$old/config.json") || die "cannot read $old/config.json"
exports=()
while IFS= read -r dir; do
  [ -n "$dir" ] || continue
  json=$(asowner /usr/bin/node "$lib/repos.mjs" export "$dir") || die "cannot read the repositories of $dir (fix its AGENTS.md first). Nothing was changed"
  exports+=("$json")
done <<<"$dirs"

say "From $old to $data:"
if [ -f "$old/queue/queue.db" ]; then say "- the queue (queue.db, by SQLite backup) and log.jsonl"; else say "- no queue.db there: the ledger starts empty"; fi
say "- register ${#exports[@]} project(s):"
for json in "${exports[@]}"; do say "    $json"; done
say "- write $old/MOVED, so inbox.mjs refuses there from now on"
$apply || { say "Dry run. Nothing changed. Stop the role sessions and slack-watch, then add --apply."; exit 0; }

when=$(date -u +%Y-%m-%dT%H:%M:%SZ)
asowner sh -c 'printf "%s\n" "$1" > "$2"' _ "to $data on $when" "$old/MOVED"
installed=false
undo() {
  if $installed; then rm -f "$data/queue/queue.db" "$data/queue/log.jsonl"; fi
  rm -f "$old/MOVED"
  die "$1. The ledger's copy and $old/MOVED were removed again; the old queue is in use as before"
}

stage=$(mktemp -d)
trap 'rm -r "$stage"' EXIT
chown "$owner" "$stage"
if [ -f "$old/queue/queue.db" ]; then
  asowner /usr/bin/node -e 'const s=require("node:sqlite"); const db=new s.DatabaseSync(process.argv[1]);
    s.backup(db, process.argv[2]).then(() => db.close(), (e) => { console.error(e.message); process.exit(1); });' \
    "$old/queue/queue.db" "$stage/queue.db" || undo "the backup failed"
  install -d -o "$user" -g "$user" -m 700 "$data/queue"
  installed=true
  install -o "$user" -g "$user" -m 600 "$stage/queue.db" "$data/queue/queue.db" || undo "cannot install queue.db"
  if [ -f "$old/queue/log.jsonl" ]; then install -o "$user" -g "$user" -m 600 "$old/queue/log.jsonl" "$data/queue/log.jsonl"; fi
fi
for json in "${exports[@]}"; do
  printf '%s\n' "$json" | sudo -u "$user" "$lib/inbox-admin" register || undo "register failed"
done
say "Moved. Sessions and slack-watch use the ledger once they are started again (start-role and slack-watch see it is installed)."
