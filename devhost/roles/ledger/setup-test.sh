#!/usr/bin/env bash
# shellcheck disable=SC2015  # pass and fail always succeed, so A && pass || fail is if-then-else here
# Runs setup-arch.sh for real in a throwaway Arch container (as root there), then checks from an ordinary account
# what a session would meet. Needs a container: CI's roles-ledger job, or
#   docker run --rm -v "$PWD":/src:ro archlinux:latest bash /src/devhost/roles/ledger/setup-test.sh
# Never run it on a real machine: it creates users and writes /etc/sudoers.d.
set -euo pipefail
[ "$(id -u)" -eq 0 ] && { [ -f /.dockerenv ] || [ -f /run/.containerenv ]; } || { echo "setup-test: only as root in a throwaway container" >&2; exit 1; }
src=$(cd "$(dirname "$0")/../../.." && pwd)
fails=0
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*"; fails=$((fails + 1)); }
as_owner() { sudo -u owner -H bash -c "cd /home/owner/work/alpha && $1"; }

pacman -Syu --noconfirm --needed nodejs sudo git diffutils >/dev/null
useradd -m owner
# The owner's sudo, as on a desktop: any command, with a password.
echo 'owner:secret' | chpasswd
echo 'owner ALL=(ALL:ALL) ALL' > /etc/sudoers.d/00-owner
mkdir -p /home/owner/work/alpha
printf '## リポジトリ\n- https://github.com/acme/alpha-app.git\n' > /home/owner/work/alpha/AGENTS.md
chown -R owner:owner /home/owner/work
chmod 700 /home/owner

# A source with uncommitted changes is refused, and so is an unknown argument
dirty=/tmp/dirty && cp -R "$src" "$dirty" && chown -R owner:owner "$dirty" && echo '// x' >> "$dirty/devhost/roles/inbox.mjs"
out=$(SUDO_USER=owner bash "$dirty/devhost/roles/ledger/setup-arch.sh" --apply 2>&1 || true)
if grep -q 'refusing --apply with uncommitted changes' <<<"$out" && ! id roles-ledger >/dev/null 2>&1; then pass "uncommitted changes are refused"; else fail "dirty: $out"; fi
out=$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh" --aply 2>&1 || true)
grep -q 'unknown argument --aply' <<<"$out" && pass "an unknown argument is refused" || fail "typo: $out"

# refusals come before any change: a differing sudoers file, or /etc/sudoers not reading /etc/sudoers.d
echo '# someone else' > /etc/sudoers.d/roles-ledger && chmod 440 /etc/sudoers.d/roles-ledger
out=$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh" --apply 2>&1 || true)
if grep -q 'refusing to replace' <<<"$out" && ! id roles-ledger >/dev/null 2>&1 && [ ! -e /usr/local/lib/roles-ledger ]; then
  pass "a differing sudoers file stops --apply before anything changes"; else fail "half done: $out"; fi
rm /etc/sudoers.d/roles-ledger
cp /etc/sudoers /tmp/sudoers.keep && sed -i 's|^@includedir /etc/sudoers.d|#nothing|' /etc/sudoers
out=$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh" --apply 2>&1 || true)
grep -q 'does not read /etc/sudoers.d' <<<"$out" && ! id roles-ledger >/dev/null 2>&1 && pass "a sudoers that skips sudoers.d is refused" || fail "includedir: $out"
cp /tmp/sudoers.keep /etc/sudoers

dry=$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh")
if [ ! -e /var/lib/roles-ledger ] && ! id roles-ledger >/dev/null 2>&1 && grep -q '^Dry run' <<<"$dry"; then pass "without --apply nothing changes"; else fail "the dry run changed something"; fi

grep -q 'Nothing installed yet' <<<"$dry" && pass "the first dry run says nothing is installed" || fail "first: $dry"
first=$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh" --apply)
grep -q WARNING <<<"$first" && fail "a clean install warns: $first" || pass "a clean install warns about nothing"
head=$(git -c safe.directory='*' -C "$src" rev-parse HEAD)
[ "$(cat /usr/local/lib/roles-ledger/INSTALLED)" = "$head" ] && pass "the installed commit is recorded" || fail "INSTALLED: $(cat /usr/local/lib/roles-ledger/INSTALLED)"
again=$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh" --apply) && pass "--apply runs twice" || fail "--apply did not run twice"
grep -q "Installed now: $head" <<<"$again" && pass "the next run names what is installed" || fail "again: $again"

# what makes the password no wall is warned about, also when it shares a line with inbox-user
echo 'owner ALL=(roles-ledger) NOPASSWD: /usr/local/lib/roles-ledger/inbox-user, /usr/local/lib/roles-ledger/inbox-admin' > /etc/sudoers.d/zz-extra
out=$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh")
grep -q 'inbox-admin' <<<"$(grep -A1 'password-free rules besides inbox-user' <<<"$out")" && pass "another password-free command on the same line is warned about" || fail "others: $out"
echo 'Defaults:owner !authenticate' > /etc/sudoers.d/zz-extra
grep -q '!authenticate' <<<"$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh")" && pass "!authenticate is warned about" || fail "no !authenticate warning"
rm /etc/sudoers.d/zz-extra

echo '# changed' >> /etc/sudoers.d/roles-ledger
out=$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh" --apply 2>&1 || true)
sum=$(sha256sum /usr/local/lib/roles-ledger/inbox.mjs)
grep -q 'refusing to replace' <<<"$out" && [ "$(sha256sum /usr/local/lib/roles-ledger/inbox.mjs)" = "$sum" ] && pass "a changed sudoers file is not replaced without --force" || fail "sudoers: $out"
SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh" --apply --force >/dev/null
out=$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh" --apply 2>&1)
grep -q 'exists and differs' <<<"$out" && fail "--force did not restore it" || pass "--force restores it"
usermod -aG docker owner 2>/dev/null || { groupadd docker && usermod -aG docker owner; }
grep -q 'in the docker group' <<<"$(SUDO_USER=owner bash "$src/devhost/roles/ledger/setup-arch.sh")" && pass "a root-equivalent group is warned about" || fail "no docker warning"
gpasswd -d owner docker >/dev/null

[ "$(stat -c '%U %a' /var/lib/roles-ledger)" = "roles-ledger 700" ] && pass "the data directory is the ledger's alone" || fail "data directory: $(stat -c '%U %a' /var/lib/roles-ledger)"
[ "$(stat -c '%U %a' /usr/local/lib/roles-ledger/inbox.mjs)" = "root 644" ] && pass "the code is root's" || fail "code: $(stat -c '%U %a' /usr/local/lib/roles-ledger/inbox.mjs)"

# moving the owner's queue into the ledger: dry run first, then once, then never again
as_home() { sudo -u owner -H bash -c "cd ~ && $1"; }
as_home "mkdir -p ~/.claude/roles && printf '%s' '{\"projects\":[\"/home/owner/work/alpha\"],\"slack\":{\"user\":\"UME\"}}' > ~/.claude/roles/config.json"
as_home "printf '%s' '{\"items\":[{\"source\":\"slack\",\"key\":\"m1\",\"trust\":\"listed\",\"body\":\"https://github.com/acme/alpha-app/issues/9\"}]}' | node $src/devhost/roles/inbox.mjs add" >/dev/null
migrate="$src/devhost/roles/ledger/migrate-arch.sh"
mark=/usr/local/lib/roles-ledger/moved
marked() { [ -f "$mark" ] && grep -qxF /home/owner/.claude/roles "$mark"; }
ledger_items() { sudo -u roles-ledger node -e 'const {DatabaseSync}=require("node:sqlite");try{console.log(new DatabaseSync("/var/lib/roles-ledger/queue/queue.db",{readOnly:true}).prepare("SELECT count(*) AS n FROM items").get().n)}catch{console.log(0)}'; }
for bad in "--apply" "--apply abc" "--apply $(printf 'g%.0s' {1..64})"; do
  # shellcheck disable=SC2086  # the words are the arguments
  out=$(SUDO_USER=owner timeout 20 bash "$migrate" $bad 2>&1 || true)
  grep -q "needs the plan's sha256" <<<"$out" || fail "args '$bad': $out"
done
pass "--apply without a well-formed sha256 is refused at once"
out=$(SUDO_USER=owner bash "$migrate" 2>&1 || true)
sum=$(sed -n 's/^plan sha256: //p' <<<"$out")
if grep -q '^register {"name":"alpha"' <<<"$out" && grep -q '^trust owner rows: 0' <<<"$out" && grep -q '^rows sha256: ' <<<"$out" && [ -n "$sum" ] \
  && ! marked && [ "$(ledger_items)" = 0 ]; then
  pass "the migration dry run shows the plan and its sha256, and changes nothing"; else fail "migrate dry: $out"; fi

# a process of the owner's whose fds the owner cannot read (setgid makes it not dumpable): passed over unless it could
# be inbox. Each stand-in writes its own pid (not sudo's) so the control below looks at the right process.
mkdir -p /opt/sg && cp /usr/bin/sleep /usr/bin/node /opt/sg/ && chgrp nobody /opt/sg/sleep /opt/sg/node && chmod g+s /opt/sg/sleep /opt/sg/node
stand_in() { rm -f /tmp/stand-in.pid; sudo -u owner bash -c "echo \$\$ > /tmp/stand-in.pid; $1" </dev/null >/dev/null 2>&1 & for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s /tmp/stand-in.pid ] && break; sleep 0.2; done; sleep 0.5; cat /tmp/stand-in.pid; }
stop_in() { kill "$1" 2>/dev/null || true; for _ in 1 2 3 4 5; do [ -d "/proc/$1" ] || break; sleep 0.2; done; }
g=$(stand_in 'exec /opt/sg/sleep 30')
sudo -u owner find "/proc/$g/fd" -maxdepth 1 >/dev/null 2>&1 && fail "the setgid stand-in $g is readable; the checks below prove nothing"
out=$(SUDO_USER=owner bash "$migrate" 2>&1 || true)
stop_in "$g"
if grep -q '^plan sha256: ' <<<"$out" && ! grep -q 'Open now' <<<"$out"; then pass "an unreadable process that could not be inbox is passed over"; else fail "unreadable sleep: $out"; fi
g=$(stand_in 'exec -a inbox.mjs /opt/sg/sleep 30')
out=$(SUDO_USER=owner bash "$migrate" 2>&1 || true)
stop_in "$g"
grep -q "Open now in process(es) .*$g could not be read" <<<"$out" && pass "an unreadable process whose command line names inbox.mjs counts" || fail "unreadable inbox.mjs: $out"
g=$(stand_in 'exec 3</home/owner/.claude/roles/queue/queue.db; exec /opt/sg/node -e "setTimeout(() => {}, 30000)"')
out=$(SUDO_USER=owner bash "$migrate" 2>&1 || true)
stop_in "$g"
grep -q "Open now in process(es) .*$g could not be read; ps -p .*$g" <<<"$out" && pass "an unreadable node process counts, and the message gives ps a pid list" || fail "unreadable node: $out"

# anything holding the old queue open stops it, after the mark: the mark is taken back
sudo -u owner bash -c 'exec 3</home/owner/.claude/roles/queue/queue.db; sleep 30' & holder=$!
sleep 1
out=$(SUDO_USER=owner bash "$migrate" --apply "$sum" 2>&1 || true)
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null || true
grep -q 'is open in process' <<<"$out" && ! marked && [ "$(ledger_items)" = 0 ] && pass "an open old queue stops the migration, and the mark is taken back" || fail "holder: $out"

# a plan that changed since the dry run is refused: a new row, and a changed value in a row
as_home "printf '%s' '{\"items\":[{\"source\":\"slack\",\"key\":\"m2\",\"trust\":\"owner\",\"title\":\"planted\",\"body\":\"https://github.com/acme/alpha-app/issues/10\"}]}' | node $src/devhost/roles/inbox.mjs add" >/dev/null
out=$(SUDO_USER=owner bash "$migrate" --apply "$sum" 2>&1 || true)
grep -q 'the plan changed since the dry run' <<<"$out" && ! marked && pass "a plan with a row added after the dry run is refused" || fail "changed: $out"
out=$(SUDO_USER=owner bash "$migrate" 2>&1 || true)
sum=$(sed -n 's/^plan sha256: //p' <<<"$out")
grep -q '^owner row: [0-9]* alpha .* planted$' <<<"$out" && pass "the plan names each row a session could have marked as the owner's" || fail "owner rows: $out"
as_home "node -e 'const {DatabaseSync}=require(\"node:sqlite\");new DatabaseSync(process.argv[1]).exec(\"UPDATE items SET body = '\\''changed'\\'' WHERE key = '\\''m1'\\''\")' ~/.claude/roles/queue/queue.db"
out=$(SUDO_USER=owner bash "$migrate" --apply "$sum" 2>&1 || true)
grep -q 'the plan changed since the dry run' <<<"$out" && ! marked && pass "a plan with a value changed after the dry run is refused" || fail "value: $out"
out=$(SUDO_USER=owner bash "$migrate" 2>&1 || true)
sum=$(sed -n 's/^plan sha256: //p' <<<"$out")

# a failure after the mark puts everything back
cfg_before=$(sha256sum /var/lib/roles-ledger/config.json)
out=$(MIGRATE_FAIL=import SUDO_USER=owner bash "$migrate" --apply "$sum" 2>&1 || true)
if grep -q 'were put back' <<<"$out" && ! marked && [ "$(sha256sum /var/lib/roles-ledger/config.json)" = "$cfg_before" ] \
  && [ ! -e /var/lib/roles-ledger/queue/log-before-move.jsonl ] && [ "$(ledger_items)" = 0 ]; then
  pass "a failure after the mark puts the mark, the ledger's config and the kept log back"; else fail "rollback: $out"; fi

out=$(SUDO_USER=owner bash "$migrate" --apply "$sum" 2>&1 || true)
grep -q '^Moved' <<<"$out" && marked && pass "the migration runs and marks the old folder in root's list" || fail "migrate: $out"
[ "$(ledger_items)" = 2 ] && pass "the moved rows are in the ledger" || fail "ledger items: $(ledger_items)"
[ "$(stat -c '%U %a' /var/lib/roles-ledger/queue/queue.db)" = "roles-ledger 600" ] && pass "the ledger's queue is the ledger's alone" || fail "queue.db: $(stat -c '%U %a' /var/lib/roles-ledger/queue/queue.db)"
[ "$(stat -c '%U %a' "$mark")" = "root 644" ] && pass "the mark is root's" || fail "mark: $(stat -c '%U %a' "$mark")"
out=$(as_home "node $src/devhost/roles/inbox.mjs list" 2>&1 || true)
grep -q 'the queue moved to the ledger' <<<"$out" && pass "the old place refuses after the move" || fail "old: $out"
out=$(SUDO_USER=owner bash "$migrate" 2>&1 || true)
grep -q 'has already moved' <<<"$out" && pass "the migration does not run twice" || fail "twice: $out"

# registering as the owner needs the password; with it, the ledger learns alpha without reading the home directory
json=$(as_owner "node $src/devhost/roles/repos.mjs export /home/owner/work/alpha")
if as_owner "printf '%s' '$json' | sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-admin register" >/dev/null 2>&1; then
  fail "inbox-admin ran without a password"; else pass "inbox-admin needs a password"; fi
as_owner "printf '%s\n%s' secret '$json' | sudo -S -p '' -u roles-ledger /usr/local/lib/roles-ledger/inbox-admin register" >/dev/null \
  && pass "with the password, register works" || fail "register with the password failed"

# what a session meets: the password-free wrapper only
out=$(as_owner "printf '%s' '{\"items\":[{\"source\":\"slack\",\"key\":\"k1\",\"trust\":\"listed\",\"body\":\"https://github.com/acme/alpha-app/issues/1\"}]}' | sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user add" || true)
grep -q '"target":"alpha"' <<<"$out" && pass "a session adds through inbox-user, and the registered project routes" || fail "add: $out"
out=$(as_owner "INBOX_WHO=pm-alpha sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user next" 2>&1 || true)
grep -q '^id: ' <<<"$out" && pass "the caller's directory names its project" || fail "next: $out"
who=$(cd /var/lib/roles-ledger && node -e 'const {DatabaseSync}=require("node:sqlite");console.log(new DatabaseSync("queue/queue.db").prepare("SELECT claimed_by FROM items WHERE claimed_by IS NOT NULL").get()?.claimed_by)')
[ "$who" = pm-alpha ] && pass "INBOX_WHO passes through" || fail "claimed_by: $who"
out=$(as_owner "sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user stop alpha --reason t" 2>&1 || true)
grep -q '^stopped alpha' <<<"$out" && pass "a session may stop its project" || fail "stop: $out"
# the role sessions' entry: root's, and it reaches the same inbox-user (no sudo for the session to type)
[ "$(stat -c '%U:%G %a' /usr/local/lib/roles-ledger/roles-inbox)" = "root:root 755" ] && pass "the sessions' entry is root's" || fail "roles-inbox: $(stat -c '%U:%G %a' /usr/local/lib/roles-ledger/roles-inbox)"
out=$(as_owner "/usr/local/lib/roles-ledger/roles-inbox stops" 2>&1 || true)
grep -q '^alpha' <<<"$out" && pass "a session reads the ledger through roles-inbox" || fail "roles-inbox stops: $out"
# a "sudo" the session put early in PATH does not run behind the allowed path
mkdir -p /tmp/evil && printf '#!/bin/sh\ntouch /tmp/evil/ran\n' > /tmp/evil/sudo && chmod 755 /tmp/evil/sudo && chmod 777 /tmp/evil
out=$(as_owner "PATH=/tmp/evil:\$PATH /usr/local/lib/roles-ledger/roles-inbox stops" 2>&1 || true)
if [ ! -e /tmp/evil/ran ] && grep -q '^alpha' <<<"$out"; then pass "roles-inbox runs the real sudo, whatever PATH says"; else fail "evil sudo ran or stops failed: $out"; fi
# arguments pass through unchanged: a name with spaces and quotes comes back the same as through inbox-user
via=$(as_owner "/usr/local/lib/roles-ledger/roles-inbox stop 'two words \"quoted\"' --reason x" 2>&1 || true)
direct=$(as_owner "sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user stop 'two words \"quoted\"' --reason x" 2>&1 || true)
if grep -q 'two words "quoted" is not a project' <<<"$via" && [ "$via" = "$direct" ]; then pass "roles-inbox passes its arguments as they are"; else fail "arguments: $via / $direct"; fi
out=$(as_owner "/usr/local/lib/roles-ledger/roles-inbox resume alpha" 2>&1 || true)
grep -q "resume is the owner's" <<<"$out" && pass "roles-inbox is only inbox-user: resume is still refused" || fail "roles-inbox resume: $out"
# a question with no row: through the entry, named after the caller's directory, queued once, and never as the owner's
out=$(as_owner "INBOX_WHO=alpha-pm /usr/local/lib/roles-ledger/roles-inbox ask --reason 'split it?'" 2>&1 || true)
again=$(as_owner "/usr/local/lib/roles-ledger/roles-inbox ask --reason 'split it?'" 2>&1 || true)
trust=$(cd /var/lib/roles-ledger && node -e 'const {DatabaseSync}=require("node:sqlite");console.log(new DatabaseSync("queue/queue.db").prepare("SELECT target, trust, origin, sender FROM items WHERE key LIKE ?").all("ask:%").map(r=>[r.target,r.trust,r.origin,r.sender].join(" ")).join(";"))')
if grep -q '"from":"alpha"' <<<"$out" && grep -q '"again":true' <<<"$again" && [ "$trust" = "owner session alpha alpha-pm" ]; then
  pass "a session asks through roles-inbox: once, for its own project, as the session's words"; else fail "ask: $out / $again / $trust"; fi
out=$(as_owner "/usr/local/lib/roles-ledger/roles-inbox ask --target alpha --reason x" 2>&1 || true)
grep -q 'drop --target' <<<"$out" && pass "roles-inbox ask takes no --target" || fail "ask --target: $out"
out=$(as_owner "sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user resume alpha" 2>&1 || true)
grep -q "resume is the owner's" <<<"$out" && pass "resume is refused through inbox-user" || fail "resume: $out"
out=$(as_owner "script -qec 'sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user resume alpha' /dev/null <<<alpha" 2>&1 || true)
grep -q "resume is the owner's" <<<"$out" && pass "a made-up terminal does not help" || fail "resume with script: $out"
out=$(as_owner "INBOX_NOW=0 INBOX_PAUSE=next INBOX_HOME=/tmp sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user stops" 2>&1 || true)
grep -q '^alpha' <<<"$out" && pass "the caller's INBOX_HOME and test seams do not pass" || fail "env: $out"
as_owner "sudo -n -u roles-ledger /usr/bin/node -e 1" >/dev/null 2>&1 && fail "sudo runs more than inbox-user" || pass "sudo runs nothing else as the ledger"

# the session's account cannot reach the database or the code
as_owner "test -r /var/lib/roles-ledger/queue/queue.db" && fail "the owner can read the database" || pass "the database cannot be opened directly"
out=$(as_owner "INBOX_HOME=/var/lib/roles-ledger node /usr/local/lib/roles-ledger/inbox.mjs stops" 2>&1 || true)
# config.json is there (root sees it); the owner cannot even see it, so inbox.mjs stops before the database
[ -f /var/lib/roles-ledger/config.json ] && grep -q 'config.json is missing' <<<"$out" && pass "inbox.mjs as the owner cannot see the ledger's data" || fail "direct: $out"
as_owner "echo x >> /usr/local/lib/roles-ledger/inbox.mjs" 2>/dev/null && fail "the owner can change the code" || pass "the code cannot be changed"

# The password comes from an askpass program here (a test has no one to type it); the name comes from the terminal.
printf '#!/bin/sh\necho secret\n' > /tmp/askpass && chmod 755 /tmp/askpass
# the password is asked every time: a fresh sudo ticket does not let inbox-admin run without it
out=$(as_owner "SUDO_ASKPASS=/tmp/askpass script -qec 'sudo -A -v && sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-admin stops' /dev/null" 2>&1 || true)
grep -q 'a password is required' <<<"$out" && pass "a fresh ticket does not open inbox-admin" || fail "ticket: $out"

# resume needs the password and a terminal
out=$(as_owner "SUDO_ASKPASS=/tmp/askpass script -qec 'sudo -A -u roles-ledger /usr/local/lib/roles-ledger/inbox-admin resume alpha' /dev/null <<<alpha" 2>&1 || true)
grep -q 'resumed alpha' <<<"$out" || echo "resume said: $out"
out=$(as_owner "sudo -n -u roles-ledger /usr/local/lib/roles-ledger/inbox-user stops" 2>&1 || true)
[ -z "$out" ] && pass "with the password at a terminal, resume works" || fail "still stopped: $out"

echo "failures: $fails"
[ "$fails" -eq 0 ]
