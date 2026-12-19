#!/usr/bin/env bash
# Moves the owner's queue (~/.claude/roles) into the installed ledger (/var/lib/roles-ledger), once.
#
#   sudo bash migrate-arch.sh                 prints the plan and its sha256, and changes nothing
#   sudo bash migrate-arch.sh --apply <sha>   does it, only if the plan is still the one with that sha256
#
# ⚠ This script lives in ~/dotfiles, which a session can write: read its diff before running it, as for setup-arch.sh.
# ⚠ What it moves was written by sessions too. The plan shows what the ledger will then trust: the rows marked
#   trust owner, the stops, the settings and each project's repositories. Read them before --apply.
#
# The old file never enters the ledger: inbox import (the ledger's own code) copies the rows of the known tables,
# column by column, into an empty queue, and refuses an old file holding anything else (a trigger, a view).
# Order: refuse while anything holds the old queue open; write ~/.claude/roles/MOVED (inbox.mjs refuses there
# from then on, and start-role and slack-watch switch to the ledger); register the projects; keep the old log;
# import (one transaction). Any failure puts back the ledger's config.json, removes the kept log and MOVED.
# The old files stay. To go back later, before anything used the ledger: remove ~/.claude/roles/MOVED.
# The "slack" section stays in the old config.json: slack-watch reads it there.
set -euo pipefail

apply=false
want=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) apply=true; want=${2:-}; shift 2 || true ;;
    *) echo "migrate: unknown argument $1 (give --apply <sha256 of the plan>)" >&2; exit 1 ;;
  esac
done
die() { echo "migrate: $*" >&2; exit 1; }
say() { echo "$*"; }
if $apply && ! [[ $want =~ ^[0-9a-f]{64}$ ]]; then die "--apply needs the plan's sha256, as the dry run printed it"; fi

owner=${SUDO_USER:-}
user=roles-ledger
data=/var/lib/roles-ledger
lib=/usr/local/lib/roles-ledger
[ "$(id -u)" -eq 0 ] || die "run it with sudo (it reads SUDO_USER to know the owner)"
[ -n "$owner" ] && [ "$owner" != root ] || die "run it with sudo from the owner's account, not as root directly"
{ [ -x "$lib/inbox-admin" ] && id "$user" >/dev/null 2>&1; } || die "the ledger is not installed. Run setup-arch.sh --apply first"
ownerhome=$(getent passwd "$owner" | cut -d: -f6)
old=$ownerhome/.claude/roles
[ -f "$old/config.json" ] || die "$old/config.json is missing: nothing to move"
[ ! -e "$old/MOVED" ] || die "$old/MOVED exists: already moved ($(cat "$old/MOVED"))"

# Anything holding the old queue open could write after the copy, and a row would be handled twice. Looked for as the
# owner: only the owner's processes can write the file, and root may not read other users' fds (in a container).
holders=$(sudo -u "$owner" find /proc/[0-9]*/fd -maxdepth 1 -lname "$old/queue/queue.db*" 2>/dev/null | cut -d/ -f3 | sort -u | tr '\n' ' ' || true)
[ -z "$holders" ] || die "the old queue is open in process(es) $holders(ps -p ...). Stop the role sessions and slack-watch first"

# Everything is read as the owner, with the ledger's root-owned code, and written by root into its own folder.
asowner() { sudo -u "$owner" -H "$@"; }
stage=$(mktemp -d)
chmod 755 "$stage"
otmp=$(asowner mktemp -d)
cleanup() { rm -r "$stage"; asowner rm -r "$otmp"; }
trap cleanup EXIT

asowner cat "$old/config.json" > "$stage/old-config.json"
chmod 644 "$stage/old-config.json"
entries=$(/usr/bin/node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  for (const p of c.projects ?? []) console.log(JSON.stringify(p));' "$stage/old-config.json") || die "cannot read $old/config.json"
exports=()
while IFS= read -r entry; do
  [ -n "$entry" ] || continue
  if [[ $entry == \"* ]]; then
    dir=$(/usr/bin/node -e 'console.log(JSON.parse(process.argv[1]))' "$entry")
    json=$(asowner /usr/bin/node "$lib/repos.mjs" export "$dir") || die "cannot read the repositories of $dir (fix its AGENTS.md first). Nothing was changed"
  else
    json=$entry
  fi
  exports+=("$json")
done <<<"$entries"

db=-
if [ -f "$old/queue/queue.db" ]; then
  # A consistent copy by the owner (the file is the owner's), turned out of WAL so the ledger can open it read-only,
  # then read by root into its own folder.
  asowner /usr/bin/node -e 'const s=require("node:sqlite"); const db=new s.DatabaseSync(process.argv[1], { readOnly: true });
    s.backup(db, process.argv[2]).then(() => { db.close(); const c=new s.DatabaseSync(process.argv[2]); c.exec("PRAGMA journal_mode = DELETE"); c.close(); },
      (e) => { console.error(e.message); process.exit(1); });' "$old/queue/queue.db" "$otmp/queue.db" || die "the copy of the old queue failed. Nothing was changed"
  asowner cat "$otmp/queue.db" > "$stage/queue.db"
  chmod 644 "$stage/queue.db"
  db=$stage/queue.db
fi
if [ -f "$old/queue/log.jsonl" ]; then asowner cat "$old/queue/log.jsonl" > "$stage/log.jsonl"; fi

check=$(sudo -u "$user" "$lib/inbox-admin" import "$db" "$stage/old-config.json" --dry-run 2>&1) || die "the ledger refuses this queue: $check"
plan=$(printf 'from %s to %s\n' "$old" "$data"; printf '%s\n' "$check"; for json in "${exports[@]}"; do printf 'register %s\n' "$json"; done)
sum=$(printf '%s' "$plan" | sha256sum | cut -d' ' -f1)
say "$plan"
say "plan sha256: $sum"
if ! $apply; then say "Dry run. Nothing changed. Stop the role sessions and slack-watch, read the plan, then: sudo bash $0 --apply $sum"; exit 0; fi
[ "$sum" = "$want" ] || die "the plan changed since the dry run (sha256 $sum, not $want). Nothing was changed. Read it again"

cp -p "$data/config.json" "$stage/ledger-config.json"
finished=false
rollback() {
  $finished && return
  install -o "$user" -g "$user" -m 600 "$stage/ledger-config.json" "$data/config.json" || true
  rm -f "$data/queue/log-before-move.jsonl" "$old/MOVED"
  echo "migrate: failed; the ledger's config.json, the kept log and MOVED were put back. The old queue is in use as before" >&2
}
trap 'rollback; cleanup' EXIT

asowner sh -c 'printf "%s\n" "$1" > "$2"' _ "to $data on $(date -u +%Y-%m-%dT%H:%M:%SZ)" "$old/MOVED"
for json in "${exports[@]}"; do printf '%s\n' "$json" | sudo -u "$user" "$lib/inbox-admin" register >/dev/null; done
if [ -f "$stage/log.jsonl" ]; then
  install -d -o "$user" -g "$user" -m 700 "$data/queue"
  install -o "$user" -g "$user" -m 600 "$stage/log.jsonl" "$data/queue/log-before-move.jsonl"
fi
# MIGRATE_FAIL=import is for setup-test.sh, run as root in a container: sudo drops it from anyone else's environment.
if [ "${MIGRATE_FAIL:-}" = import ]; then die "failing on purpose (MIGRATE_FAIL=import)"; fi
sudo -u "$user" "$lib/inbox-admin" import "$db" "$stage/old-config.json" >/dev/null
finished=true
say "Moved. Start the role sessions and slack-watch again: they use the ledger now."
