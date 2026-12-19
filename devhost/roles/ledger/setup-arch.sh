#!/usr/bin/env bash
# Installs the ledger on Arch: a system user that alone owns the queue database, the inbox code where no session can
# write it, and the sudoers rules that let sessions reach it only through inbox-user (no password) and the owner
# through inbox-admin (password, every time).
#
#   sudo bash setup-arch.sh            prints what it would do, and changes nothing
#   sudo bash setup-arch.sh --apply    does it. Run it again after the inbox code changes: it copies the code again.
#
# It moves no data. The queue a session uses today stays where it is until the owner migrates it (not this script).
set -euo pipefail

apply=false
[ "${1:-}" = "--apply" ] && apply=true
owner=${SUDO_USER:-}
src=$(cd "$(dirname "$0")/.." && pwd)
user=roles-ledger
data=/var/lib/roles-ledger
lib=/usr/local/lib/roles-ledger
sudoers=/etc/sudoers.d/roles-ledger

die() { echo "setup: $*" >&2; exit 1; }
say() { echo "$*"; }
run() { if $apply; then "$@"; else say "  would run: $*"; fi; }

[ "$(id -u)" -eq 0 ] || die "run it with sudo (it reads SUDO_USER to know the owner)"
[ -n "$owner" ] && [ "$owner" != root ] || die "run it with sudo from the owner's account, not as root directly"
[ -x /usr/bin/node ] || die "/usr/bin/node is missing. The ledger cannot use a node under a home directory. Install it: pacman -S nodejs"
/usr/bin/node -e 'require("node:sqlite")' 2>/dev/null || die "/usr/bin/node has no node:sqlite. Update it: pacman -Syu nodejs"
command -v visudo >/dev/null || die "visudo is missing (pacman -S sudo)"
for f in inbox.mjs repos.mjs ledger/inbox-user.sh ledger/inbox-admin.sh; do [ -f "$src/$f" ] || die "missing $src/$f"; done

$apply || say "Dry run. Nothing changes. With --apply:"

if id "$user" >/dev/null 2>&1; then say "- $user exists"; else
  say "- create the system user $user (no login, home $data)"
  run useradd --system --user-group --home-dir "$data" --shell /usr/bin/nologin "$user"
fi

say "- $data: owned by $user, mode 700 (only the ledger reads or writes the queue)"
run install -d -o "$user" -g "$user" -m 700 "$data"
if $apply && [ ! -e "$data/config.json" ]; then
  printf '{\n  "projects": []\n}\n' | install -o "$user" -g "$user" -m 600 /dev/stdin "$data/config.json"
elif ! $apply; then say "  would write $data/config.json with no projects, if there is none"; fi

say "- $lib: owned by root, so no session can change the code the ledger runs"
run install -d -o root -g root -m 755 "$lib"
run install -o root -g root -m 644 "$src/inbox.mjs" "$src/repos.mjs" "$lib/"
run install -o root -g root -m 755 "$src/ledger/inbox-user.sh" "$lib/inbox-user"
run install -o root -g root -m 755 "$src/ledger/inbox-admin.sh" "$lib/inbox-admin"

rules=$(cat <<RULES
# Written by devhost/roles/ledger/setup-arch.sh. Sessions reach the ledger only through inbox-user.
Defaults!$lib/inbox-user env_keep += "INBOX_WHO"
Defaults!$lib/inbox-admin timestamp_timeout=0
$owner ALL=($user) NOPASSWD: $lib/inbox-user
$owner ALL=($user) $lib/inbox-admin
RULES
)
say "- $sudoers:"
printf '%s\n' "$rules" | sed 's/^/    /'
if $apply; then
  tmp=$(mktemp)
  printf '%s\n' "$rules" > "$tmp"
  visudo -cf "$tmp" >/dev/null || { rm -f "$tmp"; die "visudo refused the rules; nothing was installed"; }
  install -o root -g root -m 440 "$tmp" "$sudoers"
  rm -f "$tmp"
fi

# The admin wall is the password. If the owner may run anything without one, there is no wall.
if grep -Eq 'NOPASSWD: *ALL' <<<"$(sudo -l -U "$owner" 2>/dev/null || true)"; then
  say "WARNING: $owner may run every command without a password (NOPASSWD: ALL). Then any session can resume or register."
fi

say "Next: roles-admin register <work directory> for each project. The current queue is not moved by this script."
