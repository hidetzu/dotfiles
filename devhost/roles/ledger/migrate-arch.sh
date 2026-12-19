#!/usr/bin/env bash
# Moves the owner's queue (~/.claude/roles) into the installed ledger (/var/lib/roles-ledger), once.
#
#   sudo bash migrate-arch.sh [--from DIR]                prints the plan and its sha256, and changes nothing
#   sudo bash migrate-arch.sh [--from DIR] --apply <sha>  does it, only if the plan is still the one with that sha256
#
# --from is the old queue folder when the owner runs Claude Code with CLAUDE_CONFIG_DIR (then $CLAUDE_CONFIG_DIR/roles).
#
# ⚠ This script lives in ~/dotfiles, which a session can write: read its diff before running it, as for setup-arch.sh.
# ⚠ What it moves was written by sessions too. The plan shows what the ledger will then trust: the rows marked trust
#   owner (each one), the rows being worked on, the stops, the settings, each project's repositories, and a sha256 of
#   every value that comes over. Read it before --apply.
#
# The old file never enters the ledger: inbox import (the ledger's own code) copies the rows of the known tables,
# column by column, into an empty queue, and refuses an old file holding anything else (a trigger, a view).
# --apply: the old folder goes into root's list /usr/local/lib/roles-ledger/moved first (inbox.mjs refuses there from
# then on, and start-role and slack-watch switch to the ledger; a session cannot take it back). Then: refuse if
# anything still holds the old queue open; copy it; make the plan again and refuse unless it is the one shown;
# register the projects; keep the old log; import the rows (one transaction, the last step that can fail).
# Any failure puts back the ledger's config.json, the kept log and root's list. The old files stay.
# The "slack" section stays in the old config.json: slack-watch reads it there.
set -euo pipefail

apply=false
want=""
old=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) apply=true; [ $# -ge 2 ] || { echo "migrate: --apply needs the plan's sha256, as the dry run printed it" >&2; exit 1; }; want=$2; shift 2 ;;
    --from) [ $# -ge 2 ] || { echo "migrate: --from needs a folder" >&2; exit 1; }; old=$2; shift 2 ;;
    *) echo "migrate: unknown argument $1 (give --apply <sha256 of the plan>, and --from DIR if not ~/.claude/roles)" >&2; exit 1 ;;
  esac
done
die() { echo "migrate: $*" >&2; exit 1; }
say() { echo "$*"; }
if $apply && ! [[ $want =~ ^[0-9a-f]{64}$ ]]; then die "--apply needs the plan's sha256 (64 hex digits), as the dry run printed it"; fi

owner=${SUDO_USER:-}
user=roles-ledger
data=/var/lib/roles-ledger
lib=/usr/local/lib/roles-ledger
mark=$lib/moved
[ "$(id -u)" -eq 0 ] || die "run it with sudo (it reads SUDO_USER to know the owner)"
[ -n "$owner" ] && [ "$owner" != root ] || die "run it with sudo from the owner's account, not as root directly"
{ [ -x "$lib/inbox-admin" ] && [ -f "$lib/ledger.mjs" ] && id "$user" >/dev/null 2>&1; } || die "the ledger is not installed, or is older than this script. Run setup-arch.sh --apply first"
ownerhome=$(getent passwd "$owner" | cut -d: -f6)
old=$(readlink -f "${old:-$ownerhome/.claude/roles}")
[ -f "$old/config.json" ] || die "$old/config.json is missing: nothing to move"
if [ -f "$mark" ] && grep -qxF "$old" "$mark"; then die "$old has already moved (it is in $mark)"; fi

asowner() { sudo -u "$owner" -H "$@"; }
stage=$(mktemp -d)
chmod 755 "$stage"
otmp=$(asowner mktemp -d)
cleanup() { rm -r "$stage"; asowner rm -r "$otmp"; }
trap cleanup EXIT

# Anything of the owner's holding the old queue open could write after the copy, and a row would be lost or handled
# twice. Looked for as the owner (root may not read other users' fds in a container).
# Some of the owner's processes guard their fds even from the owner (sshd-session, gpg-agent, systemd --user: they
# are not dumpable). An unreadable process still counts when it could be inbox: its comm is node (node-MainThread in
# newer node), its command line names inbox.mjs, or its comm cannot be read either ("not seen" is not "not open").
# Other unreadable processes are passed over. Prints "<pid> open" or "<pid> unreadable", one per line.
holders() {
  asowner bash -c 'for p in /proc/[0-9]*; do
      [ -O "$p" ] || continue
      if out=$(find "$p/fd" -maxdepth 1 -lname "$1*" 2>/dev/null); then [ -z "$out" ] || echo "${p#/proc/} open"
      elif [ -d "$p" ]; then
        comm=$(cat "$p/comm" 2>/dev/null) || comm=""
        cmd=$(tr "\0" " " < "$p/cmdline" 2>/dev/null) || cmd=""
        case "$comm" in ""|node|node-*) echo "${p#/proc/} unreadable"; continue ;; esac
        case "$cmd" in *inbox.mjs*) echo "${p#/proc/} unreadable" ;; esac
      fi
    done' _ "$old/queue/queue.db"
}
# "process(es) 12 34 (34 could not be read; ps -p 12,34)"
describe() {
  local pids unread
  pids=$(cut -d' ' -f1 <<<"$1" | paste -sd' ')
  unread=$(awk '$2 == "unreadable" { print $1 }' <<<"$1" | paste -sd' ')
  printf 'process(es) %s (%sps -p %s)' "$pids" "${unread:+$unread could not be read; }" "${pids// /,}"
}

# Everything is read as the owner, with the ledger's root-owned code, and written by root into its own folder.
make_plan() {
  asowner cat "$old/config.json" > "$stage/old-config.json"
  chmod 644 "$stage/old-config.json"
  local entries entry dir json
  entries=$(/usr/bin/node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
    for (const p of c.projects ?? []) console.log(JSON.stringify(p));' "$stage/old-config.json") || die "cannot read $old/config.json"
  exports=()
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    if [[ $entry == \"* ]]; then
      dir=$(/usr/bin/node -e 'console.log(JSON.parse(process.argv[1]))' "$entry")
      json=$(asowner /usr/bin/node "$lib/repos.mjs" export "$dir") || die "cannot read the repositories of $dir (fix its AGENTS.md first)"
    else
      json=$entry
    fi
    printf '%s\n' "$json" | sudo -u "$user" "$lib/inbox-admin" register --dry-run >/dev/null 2>"$stage/err" || die "this project would not register: $json: $(cat "$stage/err")"
    exports+=("$json")
  done <<<"$entries"
  db=-
  rm -f "$stage/queue.db" "$stage/log.jsonl"
  if [ -f "$old/queue/queue.db" ]; then
    # A consistent copy by the owner, out of WAL so the ledger can open it read-only, then read by root into its folder.
    asowner rm -f "$otmp/queue.db"
    asowner /usr/bin/node -e 'const s=require("node:sqlite"); const db=new s.DatabaseSync(process.argv[1], { readOnly: true });
      s.backup(db, process.argv[2]).then(() => { db.close(); const c=new s.DatabaseSync(process.argv[2]); c.exec("PRAGMA journal_mode = DELETE"); c.close(); },
        (e) => { console.error(e.message); process.exit(1); });' "$old/queue/queue.db" "$otmp/queue.db" || die "the copy of the old queue failed"
    asowner cat "$otmp/queue.db" > "$stage/queue.db"
    chmod 644 "$stage/queue.db"
    db=$stage/queue.db
  fi
  if [ -f "$old/queue/log.jsonl" ]; then asowner cat "$old/queue/log.jsonl" > "$stage/log.jsonl"; fi
  local check
  check=$(sudo -u "$user" "$lib/inbox-admin" import "$db" "$stage/old-config.json" --dry-run 2>&1) || die "the ledger refuses this queue: $check"
  plan=$(printf 'from %s to %s\n' "$old" "$data"; printf '%s\n' "$check"; for json in "${exports[@]}"; do printf 'register %s\n' "$json"; done)
  sum=$(printf '%s' "$plan" | sha256sum | cut -d' ' -f1)
}

if ! $apply; then
  open=$(holders)
  make_plan
  say "$plan"
  say "plan sha256: $sum"
  [ -z "$open" ] || say "Open now in $(describe "$open"): stop them before --apply."
  say "Dry run. Nothing changed. Stop the role sessions and slack-watch, read the plan, then: sudo bash $0${old:+ --from $old} --apply $sum"
  exit 0
fi

cp -p "$data/config.json" "$stage/ledger-config.json"
finished=false
rollback() {
  $finished && return
  install -o "$user" -g "$user" -m 600 "$stage/ledger-config.json" "$data/config.json" || true
  rm -f "$data/queue/log-before-move.jsonl"
  if [ -f "$mark" ]; then grep -vxF "$old" "$mark" > "$stage/moved" || true; install -o root -g root -m 644 "$stage/moved" "$mark"; fi
  echo "migrate: failed; the ledger's config.json, the kept log and $mark were put back. The old queue is in use as before" >&2
}
trap 'rollback; cleanup' EXIT

# First the mark, so nothing new starts on the old queue; then nothing may still hold it.
{ [ -f "$mark" ] && cat "$mark"; printf '%s\n' "$old"; } > "$stage/moved"
install -o root -g root -m 644 "$stage/moved" "$mark"
open=$(holders)
[ -z "$open" ] || die "the old queue is open in $(describe "$open"). Stop the role sessions and slack-watch first"
make_plan
[ "$sum" = "$want" ] || die "the plan changed since the dry run (sha256 $sum, not $want). Read it again"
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
