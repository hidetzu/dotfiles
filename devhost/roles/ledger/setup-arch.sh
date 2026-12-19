#!/usr/bin/env bash
# Installs the ledger on Arch: a system user that alone owns the queue database, the inbox code where no session can
# write it, and the sudoers rules that let sessions reach it only through inbox-user (no password) and the owner
# through inbox-admin (password, every time).
#
#   sudo bash setup-arch.sh            prints what it would do, and changes nothing
#   sudo bash setup-arch.sh --apply    does it. Run it again after the inbox code changes: it copies the code again.
#   sudo bash setup-arch.sh --apply --force   also replaces an /etc/sudoers.d/roles-ledger that differs
#
# ⚠ What it copies comes from ~/dotfiles, which a session can write. Before --apply, read the diff of devhost/roles/
# since the last install (it prints the commit and each file's sha256). It refuses uncommitted changes there.
#
# It moves no data. The queue a session uses today stays where it is until the owner migrates it (not this script).
set -euo pipefail

apply=false
force=false
for arg in "$@"; do
  case "$arg" in
    --apply) apply=true ;;
    --force) force=true ;;
    *) echo "setup: unknown argument $arg (give --apply, and --force to replace a different sudoers file)" >&2; exit 1 ;;
  esac
done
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
grep -Eq '^[@#]includedir /etc/sudoers.d' /etc/sudoers || die "/etc/sudoers does not read /etc/sudoers.d (@includedir), so the rules would not work"
copied=(inbox.mjs repos.mjs ledger.mjs ledger/inbox-user.sh ledger/inbox-admin.sh ledger/roles-inbox.sh)
for f in "${copied[@]}"; do [ -f "$src/$f" ] || die "missing $src/$f"; done

# git runs as the owner, never as root: the repository's own config (hooks, fsmonitor) is the session's to write.
# safe.directory='*' is safe only because of that; never move it to a git run as root.
ownergit() { sudo -u "$owner" git -c safe.directory='*' -C "$src" "$@"; }
head=$(ownergit rev-parse HEAD 2>/dev/null) || die "$src is not a git checkout the owner can read; install only from a commit"
# "-- ." is devhost/roles/, which holds every file copied.
dirty=$(ownergit status --porcelain -- . 2>/dev/null) || die "git status failed in $src"
if [ -n "$dirty" ]; then
  say "Uncommitted changes in $src:"; printf '%s\n' "$dirty" | sed 's/^/    /'
  $apply && die "refusing --apply with uncommitted changes. Install only what is committed, after reading its diff"
fi

# Copied once into a root-owned folder: the sha256 shown is of what gets installed, even if the source changes meanwhile.
stage=$(mktemp -d)
trap 'rm -r "$stage"' EXIT
for f in "${copied[@]}"; do install -D -m 644 "$src/$f" "$stage/$f"; done
say "Source: $src at $head"
for f in "${copied[@]}"; do say "  $(sha256sum "$stage/$f" | cut -d' ' -f1)  $f"; done
if [ -f "$lib/INSTALLED" ]; then
  was=$(cat "$lib/INSTALLED")
  say "Installed now: $was. Read what changes before --apply: git -C $src diff $was $head -- ."
  ownergit diff --stat "$was" "$head" -- . 2>/dev/null | sed 's/^/    /' || say "    (git cannot compare them: read all of $src)"
else
  say "Nothing installed yet. Read all of $src before --apply."
fi

# The admin wall is the owner's password. These make it no wall; they are checked before and after.
warnings() {
  local listed
  listed=$(sudo -l -U "$owner" 2>/dev/null || true)
  if grep -Eq 'NOPASSWD: *ALL' <<<"$listed"; then say "WARNING: $owner may run every command without a password (NOPASSWD: ALL). Then any session can resume or register."; fi
  if grep -q '!authenticate' <<<"$listed"; then say "WARNING: sudo does not ask $owner for a password (!authenticate). Then any session can resume or register."; fi
  # One rule's commands share a line (NOPASSWD: a, b), so split them: anything but inbox-user is a warning.
  local others="" line cmd cmds
  while IFS= read -r line; do
    line=${line#*NOPASSWD:}
    IFS=',' read -ra cmds <<<"${line%%PASSWD:*}"
    for cmd in "${cmds[@]}"; do
      cmd="${cmd#"${cmd%%[![:space:]]*}"}"; cmd="${cmd%"${cmd##*[![:space:]]}"}"
      [ -n "$cmd" ] && [ "$cmd" != "$lib/inbox-user" ] && others+="$cmd"$'\n'
    done
  done < <(grep 'NOPASSWD:' <<<"$listed")
  others=${others%$'\n'}
  if [ -n "$others" ]; then say "WARNING: $owner has password-free rules besides inbox-user:"; printf '    %s\n' "$others"; fi
  local g
  for g in $(id -nG "$owner"); do
    case "$g" in docker|disk|lxd|incus|libvirt) say "WARNING: $owner is in the $g group, which reaches root without a password. Then any session can change the ledger." ;; esac
  done
}
warnings

rules=$(cat <<RULES
# Written by devhost/roles/ledger/setup-arch.sh. Sessions reach the ledger only through inbox-user.
# env_reset here, whatever the rest of sudoers says: the wrapper's env -i starts only after /bin/sh has (LD_PRELOAD).
Defaults!$lib/inbox-user env_reset, !setenv
Defaults!$lib/inbox-user env_keep += "INBOX_WHO"
Defaults!$lib/inbox-admin env_reset, !setenv, timestamp_timeout=0
$owner ALL=($user) NOPASSWD: $lib/inbox-user
$owner ALL=($user) $lib/inbox-admin
RULES
)
say "- $sudoers (checked by visudo):"
printf '%s\n' "$rules" | sed 's/^/    /'
if [ -e "$sudoers" ] && ! diff -q "$sudoers" <(printf '%s\n' "$rules") >/dev/null; then
  say "$sudoers exists and differs:"
  diff "$sudoers" <(printf '%s\n' "$rules") | sed 's/^/    /' || true
  $apply && ! $force && die "refusing to replace $sudoers. Read the difference, then add --force. Nothing was changed"
fi
printf '%s\n' "$rules" > "$stage/sudoers"
visudo -cf "$stage/sudoers" >/dev/null || die "visudo refused the rules; nothing was changed"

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
run install -o root -g root -m 644 "$stage/inbox.mjs" "$stage/repos.mjs" "$stage/ledger.mjs" "$lib/"
run install -o root -g root -m 755 "$stage/ledger/inbox-user.sh" "$lib/inbox-user"
# The role sessions' entry (Claude Code denies them sudo): root's, so the path their settings allow runs only this.
run install -o root -g root -m 755 "$stage/ledger/roles-inbox.sh" "$lib/roles-inbox"
run install -o root -g root -m 755 "$stage/ledger/inbox-admin.sh" "$lib/inbox-admin"
if $apply; then printf '%s\n' "$head" > "$lib/INSTALLED"; fi

if $apply; then
  install -o root -g root -m 440 "$stage/sudoers" "$sudoers"
  # A file read after this one can override it (the last matching rule wins). Check what is in effect now.
  say "In effect now:"
  warnings
fi

say "Next: if ~/.claude/roles/config.json exists, move that queue with migrate-arch.sh (it registers the projects too;"
say "      add --from \$CLAUDE_CONFIG_DIR/roles if Claude Code runs with CLAUDE_CONFIG_DIR)."
say "      Otherwise: roles-admin register <work directory> for each project."
