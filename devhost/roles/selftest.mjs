#!/usr/bin/env node
// Needs only node and git, so it runs on Windows too. Starts no claude or codex.
//   node devhost/roles/selftest.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = (file) => fileURLToPath(new URL(file, import.meta.url));
const top = mkdtempSync(join(tmpdir(), "roles-test-"));
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid",
  "-c", "core.hooksPath=none", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
try {
  const origin = join(top, "origin.git"), seed = join(top, "seed"), work = join(top, "日本語フォルダ");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "trunk", origin]);
  execFileSync("git", ["init", "--quiet", "-b", "trunk", seed]);
  mkdirSync(work);
  git(seed, "commit", "--quiet", "--allow-empty", "-m", "chore: one");
  git(seed, "push", "--quiet", origin, "trunk");
  const first = git(seed, "rev-parse", "HEAD");
  const list = (file, body) => writeFileSync(join(work, file), body);
  const home = join(top, "home");
  const env = { ...process.env, INBOX_HOME: home };
  const run = (file, ...args) => spawnSync(process.execPath, [script(file), ...args], { cwd: work, encoding: "utf8", env });
  const get = (...args) => run("checkout.mjs", work, ...args);
  const ok = (name) => console.log(`PASS: ${name}`);

  assert.match(run("start-role.mjs", "pm", "--dry-run").stderr, /no repository list/);
  ok("a work directory without a list is refused");
  list("CLAUDE.md", `# x\r\n## リポジトリ\r\n- app: ${origin}\r\n## other\r\n- not-a-repo\r\n`);
  const started = run("start-role.mjs", "pm", "--dry-run");
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /repositories: app\)/);
  assert.match(started.stdout, /named 日本語フォルダ-pm/);
  assert.match(started.stdout, /request queue tool is .*inbox\.mjs/);
  assert.doesNotMatch(run("start-role.mjs", "reviewer", "--dry-run").stdout, /request queue tool/);
  const remoteDry = run("start-role.mjs", "pm", "--remote", "--dry-run").stdout;
  assert.match(remoteDry, /"--remote-control" "日本語フォルダ-pm"/);
  assert.doesNotMatch(started.stdout, /remote-control/);
  const intakeDry = run("start-role.mjs", "intake", "--dry-run");
  assert.equal(intakeDry.status, 0, intakeDry.stderr);
  assert.match(intakeDry.stdout, /"-n" "intake" "--model" "sonnet" "You are the intake session/);
  assert.match(intakeDry.stdout, /request queue tool is .*inbox\.mjs/);
  // once the ledger is installed, sessions are told its wrapper instead of inbox.mjs
  {
    const lib = join(top, "ledger-lib");
    mkdirSync(lib);
    const fake = join(lib, "inbox-user");
    writeFileSync(fake, "");
    const { INBOX_HOME: _h, ...rest } = env;
    const ledgerEnv = { ...rest, CLAUDE_CONFIG_DIR: join(top, "config"), INBOX_LEDGER_WRAPPER: fake };
    const dryAs = (role) => spawnSync(process.execPath, [script("start-role.mjs"), role, "--dry-run"], { cwd: work, encoding: "utf8", env: ledgerEnv });
    // installed before the entry existed: the session would be told a command that is not there
    assert.match(dryAs("pm").stderr, /roles-inbox is missing: the ledger was installed before it had one/);
    writeFileSync(join(lib, "roles-inbox"), "");
    for (const role of ["pm", "intake"]) {
      const out = dryAs(role);
      assert.equal(out.status, 0, out.stderr);
      assert.ok(out.stdout.includes("request queue tool is the command `" + join(lib, "roles-inbox") + "` (the ledger; give it the inbox arguments, and never type sudo yourself)"), out.stdout);
      assert.doesNotMatch(out.stdout, /inbox\.mjs|sudo -n/);
    }
    // a settings file copied before the entry existed: the start says so (and still starts)
    const pmSettings = join(top, "config", "roles", "projects", "日本語フォルダ", "pm.settings.json");
    mkdirSync(dirname(pmSettings), { recursive: true });
    writeFileSync(pmSettings, JSON.stringify({ permissions: { allow: [], deny: [] } }));
    let out = dryAs("pm");
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stderr, /pm\.settings\.json does not allow Bash\(.*ledger-lib\/roles-inbox:\*\), so each inbox call will ask/);
    writeFileSync(pmSettings, JSON.stringify({ permissions: { allow: [`Bash(${join(lib, "roles-inbox")}:*)`], deny: [] } }));
    out = dryAs("pm");
    assert.doesNotMatch(out.stderr, /does not allow/);
    assert.doesNotMatch(dryAs("reviewer").stderr, /does not allow/, "reviewer does not use the queue");
    // a copy made before the templates denied --auto: the start says which rules are missing (and still starts)
    assert.match(out.stderr, /pm\.settings\.json does not deny Bash\(gh pr merge --auto\*\) and Bash\(gh pr merge \* --auto\*\): it was copied before/);
    writeFileSync(pmSettings, JSON.stringify({ permissions: { allow: [`Bash(${join(lib, "roles-inbox")}:*)`],
      deny: ["Bash(gh pr merge --auto*)"] } }));
    out = dryAs("pm");
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stderr, /does not deny Bash\(gh pr merge \* --auto\*\): it was copied/);
    writeFileSync(pmSettings, JSON.stringify({ permissions: { allow: [`Bash(${join(lib, "roles-inbox")}:*)`],
      deny: ["Bash(gh pr merge --auto*)", "Bash(gh pr merge * --auto*)"] } }));
    assert.doesNotMatch(dryAs("pm").stderr, /does not deny/);
    assert.doesNotMatch(dryAs("reviewer").stderr, /does not deny/, "no settings file: nothing to point at");
    // a copy that denies every gh pr merge (as dispatcher, reviewer and intake do) already stops --auto: nothing to say
    const reviewerSettings = join(dirname(pmSettings), "reviewer.settings.json");
    writeFileSync(reviewerSettings, JSON.stringify({ permissions: { allow: [], deny: ["Bash(gh pr merge*)"] } }));
    assert.doesNotMatch(dryAs("reviewer").stderr, /does not deny/, "gh pr merge* covers --auto");
    writeFileSync(reviewerSettings, JSON.stringify({ permissions: { allow: [], deny: [] } }));
    assert.match(dryAs("reviewer").stderr, /reviewer\.settings\.json does not deny Bash\(gh pr merge --auto\*\)/);
    rmSync(join(top, "config", "roles", "projects"), { recursive: true });
    ok("with the ledger installed, pm and intake are told its root entry (no sudo to type), a missing entry stops the start, and settings that do not allow it are pointed out");
  }
  assert.match(run("start-role.mjs", "intake", "--model", "opus", "--remote", "--dry-run").stdout, /"--model" "opus" "--remote-control" "intake"/);
  // start-roles opens one WezTerm tab per role through `wezterm cli`; a stand-in wezterm records what it was asked
  if (process.platform !== "win32") {
    const bin = join(top, "wezterm-bin"), calls = join(top, "wezterm-calls"), spawnedFile = join(top, "wezterm-panes");
    mkdirSync(bin);
    writeFileSync(join(bin, "wezterm"), `#!${process.execPath}
const fs = require("node:fs");
const [, sub] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(" ") + "\\n");
const fail = process.env.STUB_FAIL;
const panes = fs.existsSync(${JSON.stringify(spawnedFile)}) ? fs.readFileSync(${JSON.stringify(spawnedFile)}, "utf8").split("\\n").filter(Boolean).map(Number) : [];
if (sub === "list") {
  if (fail === "list") { process.stderr.write("no mux\\n"); process.exit(1); }
  if (fail === "listjson") { process.stdout.write("not json"); process.exit(0); }
  const close = process.env.STUB_CLOSE === "1";
  process.stdout.write(JSON.stringify([...JSON.parse(process.env.STUB_LIST || "[]"), ...(close ? [] : panes.map((pane_id) => ({ pane_id, tab_title: "" })))]));
} else if (sub === "spawn" || sub === "split-pane") {
  if (fail === "spawn") { process.stderr.write("cannot spawn\\n"); process.exit(1); }
  if (fail === "split" && sub === "split-pane" && process.argv.join(" ").endsWith("start-role.mjs dispatcher")) { process.stderr.write("cannot split\\n"); process.exit(1); }
  if (fail === "pane") { process.stdout.write("oops"); process.exit(0); }
  const id = 100 + panes.length;
  fs.appendFileSync(${JSON.stringify(spawnedFile)}, id + "\\n");
  process.stdout.write(id + "\\n");
} else if (sub === "set-tab-title" && fail === "title") process.exit(1);
`);
    chmodSync(join(bin, "wezterm"), 0o755);
    // the process list start-roles sees (found first on PATH): the real one plus STUB_PS lines, without this machine's
    // own intake
    writeFileSync(join(bin, "ps"), `#!/bin/sh\ncommand -p ps "$@" | grep -v ' -n intake' ; [ -n "$STUB_PS" ] && printf '%s\\n' "$STUB_PS"\nexit 0\n`);
    chmodSync(join(bin, "ps"), 0o755);
    const config = join(top, "config");
    // an old queue that has not moved, so start-role in the tab stays off a ledger this machine may have installed
    mkdirSync(join(config, "roles"), { recursive: true });
    writeFileSync(join(config, "roles", "config.json"), '{"projects": []}\n');
    const roles = (extra, ...args) => {
      rmSync(calls, { force: true });
      rmSync(spawnedFile, { force: true });
      const r = spawnSync(process.execPath, [script("start-roles.mjs"), ...args], { cwd: work, encoding: "utf8",
        env: { ...env, PATH: `${bin}:${process.env.PATH}`, WEZTERM_UNIX_SOCKET: "x", CLAUDE_CONFIG_DIR: config,
          SLACK_USER_TOKEN: "xoxp-secret", START_ROLES_SETTLE_MS: "50", ...extra } });
      return { ...r, calls: existsSync(calls) ? readFileSync(calls, "utf8") : "" };
    };
    const all = roles({});
    assert.equal(all.status, 0, all.stderr);
    // one tab: pm on the left (a new tab), dispatcher split off to its right, reviewer split below dispatcher
    const where = { pm: "cli spawn", dispatcher: "cli split-pane --pane-id 100 --right --percent 50", reviewer: "cli split-pane --pane-id 101 --bottom --percent 50" };
    for (const [role, how] of Object.entries(where)) {
      const line = all.calls.split("\n").find((l) => l.endsWith(`start-role.mjs ${role}`));
      assert.ok(line, all.calls);
      assert.ok(line.startsWith(`${how} --cwd ${work} -- /usr/bin/env -i `), line);
      assert.ok(line.includes(` CLAUDE_CONFIG_DIR=${config} `), line);
      assert.match(all.stdout, new RegExp(`^日本語フォルダ-${role}: started in pane \\d+$`, "m"));
    }
    assert.deepEqual(all.calls.split("\n").filter((l) => l.startsWith("cli set-tab-title")), ["cli set-tab-title --pane-id 100 日本語フォルダ"], "the one tab is named after the project");
    assert.doesNotMatch(all.calls, /xoxp-secret|SLACK_USER_TOKEN|INBOX_HOME/);
    assert.doesNotMatch(all.calls, /intake/);
    ok("start-roles lays pm, dispatcher and reviewer out in one tab named after the project, under env -i, and no token goes along");
    // pm runs already: dispatcher opens the new tab (named after the project), reviewer goes below it
    const pmRuns = roles({ STUB_PS: "claude -n 日本語フォルダ-pm x" });
    assert.equal(pmRuns.status, 0, pmRuns.stderr);
    assert.doesNotMatch(pmRuns.calls, /start-role\.mjs pm$/m);
    assert.match(pmRuns.calls, /^cli spawn --cwd .*start-role\.mjs dispatcher$/m);
    assert.match(pmRuns.calls, /^cli split-pane --pane-id 100 --bottom --percent 50 --cwd .*start-role\.mjs reviewer$/m);
    assert.match(pmRuns.calls, /^cli set-tab-title --pane-id 100 日本語フォルダ$/m);
    assert.match(pmRuns.stdout, /日本語フォルダ-pm run elsewhere, so the new tab holds only 日本語フォルダ-dispatcher, 日本語フォルダ-reviewer/);
    // reviewer runs already: dispatcher still goes to pm's right
    const reviewerRuns = roles({ STUB_PS: "claude -n 日本語フォルダ-reviewer x" });
    assert.match(reviewerRuns.calls, /^cli split-pane --pane-id 100 --right --percent 50 --cwd .*start-role\.mjs dispatcher$/m);
    assert.doesNotMatch(reviewerRuns.calls, /start-role\.mjs reviewer$/m);
    // all run already: nothing opens, and there is no new tab to speak of
    const allRun = roles({ STUB_PS: "claude -n 日本語フォルダ-pm x\nclaude -n 日本語フォルダ-dispatcher x\nclaude -n 日本語フォルダ-reviewer x" });
    assert.equal(allRun.status, 0, allRun.stderr);
    assert.doesNotMatch(allRun.calls, /spawn|split-pane|set-tab-title/);
    assert.doesNotMatch(allRun.stdout, /run elsewhere/);
    ok("start-roles keeps the layout for the roles it starts when others run already, and opens nothing when all do");
    // dispatcher runs already (claude titles its pane "<mark> <name>"): the other two share a new tab, reviewer on the right
    const some = roles({ STUB_LIST: JSON.stringify([{ pane_id: 1, tab_title: "", title: "✳ 日本語フォルダ-dispatcher" }]) });
    assert.equal(some.status, 0, some.stderr);
    assert.doesNotMatch(some.calls, /start-role\.mjs dispatcher/);
    assert.match(some.calls, /^cli spawn --cwd .*start-role\.mjs pm$/m);
    assert.match(some.calls, /^cli split-pane --pane-id 100 --right --percent 50 --cwd .*start-role\.mjs reviewer$/m);
    assert.match(some.stdout, /日本語フォルダ-dispatcher: a tab or pane of that name is open already/);
    assert.match(some.stdout, /日本語フォルダ-dispatcher run elsewhere, so the new tab holds only 日本語フォルダ-pm, 日本語フォルダ-reviewer/);
    {
      const fakeSession = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", "claude", "-n", "日本語フォルダ-reviewer"], { stdio: "ignore" });
      let byProcess;
      try { byProcess = roles({}); } finally { fakeSession.kill(); }
      assert.equal(byProcess.status, 0, byProcess.stderr);
      assert.match(byProcess.stdout, /日本語フォルダ-reviewer: a claude named 日本語フォルダ-reviewer is running already/);
      assert.doesNotMatch(byProcess.calls, /start-role\.mjs reviewer/);
    }
    ok("start-roles does not start a role whose tab is open, or whose claude runs already");
    const withIntake = roles({}, "--intake", "--remote");
    assert.match(withIntake.calls, /^cli spawn --cwd .*start-role\.mjs intake --remote$/m, "intake gets a tab of its own");
    const intakeRuns = roles({ STUB_PS: "claude -n intake --model sonnet x" }, "--intake");
    assert.match(intakeRuns.stdout, /^intake: a claude named intake is running already/m);
    assert.doesNotMatch(intakeRuns.calls, /start-role\.mjs intake/);
    assert.match(withIntake.calls, /start-role\.mjs pm --remote$/m);
    assert.match(withIntake.calls, /set-tab-title --pane-id \d+ intake$/m);
    const dryRoles = roles({}, "--dry-run");
    assert.equal(dryRoles.status, 0, dryRoles.stderr);
    assert.doesNotMatch(dryRoles.calls, /spawn|set-tab-title/);
    ok("start-roles --intake adds intake, and --dry-run opens nothing");
    const notWez = roles({ WEZTERM_UNIX_SOCKET: "", WEZTERM_PANE: "" });
    assert.notEqual(notWez.status, 0);
    assert.match(notWez.stderr, /not WezTerm[\s\S]*start-role\.mjs pm/);
    assert.equal(notWez.calls, "");
    const badProject = roles({}, "--project", "bad/name");
    assert.notEqual(badProject.status, 0);
    assert.match(badProject.stderr, /start-role refused pm, so no tab was opened/);
    assert.equal(badProject.calls, "");
    // the check runs with what the tab gets: INBOX_HOME (kept by this test's env) does not reach it
    // (a broken settings file under that INBOX_HOME would refuse pm, if the check saw it)
    const leaked = join(top, "leaked-home");
    mkdirSync(join(leaked, "projects", "日本語フォルダ"), { recursive: true });
    writeFileSync(join(leaked, "projects", "日本語フォルダ", "pm.settings.json"), "not json");
    assert.match(spawnSync(process.execPath, [script("start-role.mjs"), "pm", "--dry-run"], { cwd: work, encoding: "utf8",
      env: { ...env, INBOX_HOME: leaked } }).stderr, /is not JSON/, "the broken file refuses pm when INBOX_HOME is seen");
    const checked = roles({ INBOX_HOME: leaked }, "--dry-run");
    assert.equal(checked.status, 0, checked.stderr);
    ok("start-roles opens nothing outside WezTerm, or when start-role refuses a role, and checks with the tab's environment");
    const failures = [
      ["list", /wezterm cli list failed: no mux/],
      ["listjson", /wezterm cli list gave no JSON/],
      ["spawn", /日本語フォルダ-pm was not started: cannot spawn/],
      ["pane", /日本語フォルダ-pm was not started: pane id "oops"/],
    ];
    for (const [fail, text] of failures) {
      const r = roles({ STUB_FAIL: fail });
      assert.equal(r.status, 1, `${fail}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, text);
    }
    // dispatcher's split fails: it is reported with the pane it split, and reviewer goes to pm's right instead
    const splitFails = roles({ STUB_FAIL: "split" });
    assert.equal(splitFails.status, 1);
    assert.match(splitFails.stderr, /日本語フォルダ-dispatcher was not started \(splitting pane 100, which may have closed already\): cannot split/);
    assert.match(splitFails.calls, /^cli split-pane --pane-id 100 --right --percent 50 --cwd .*start-role\.mjs reviewer$/m);
    const untitled = roles({ STUB_FAIL: "title" });
    assert.equal(untitled.status, 0, untitled.stderr);
    assert.match(untitled.stderr, /the tab of 日本語フォルダ-pm could not be named 日本語フォルダ/);
    const closed = roles({ STUB_CLOSE: "1" });
    assert.equal(closed.status, 1);
    assert.match(closed.stderr, /日本語フォルダ-pm: the pane closed at once/);
    assert.doesNotMatch(closed.stdout, /started in pane/);
    ok("start-roles reports a failed list, spawn or title, and a pane that closed at once");
  }
  assert.match(run("start-role.mjs", "intake", "codex", "--dry-run").stderr, /need claude/);
  assert.match(run("start-role.mjs", "intake", "--project", "x", "--dry-run").stderr, /no project/);
  assert.match(run("start-role.mjs", "pm", "--model", "opus", "--dry-run").stderr, /intake role/);
  assert.ok(!existsSync(join(work, ".roles")));
  ok("the list is read and a dry run writes nothing");

  assert.doesNotMatch(started.stdout, /--settings/);
  assert.match(started.stderr, /no settings at .*projects\/日本語フォルダ\/pm\.settings\.json, so nothing is approved/);
  const settings = join(home, "projects", "日本語フォルダ");
  mkdirSync(settings, { recursive: true });
  writeFileSync(join(settings, "pm.settings.json"), '{"permissions":{"deny":["Bash(git push --force *)"]}}');
  const withSettings = run("start-role.mjs", "pm", "--dry-run");
  assert.equal(withSettings.status, 0, withSettings.stderr);
  assert.match(withSettings.stdout, /"-n" "日本語フォルダ-pm" "--settings" ".*projects\/日本語フォルダ\/pm\.settings\.json" "You are/);
  assert.match(run("start-role.mjs", "dispatcher", "--dry-run").stderr, /no settings at .*dispatcher\.settings\.json/);
  const codex = run("start-role.mjs", "pm", "codex", "--dry-run");
  assert.doesNotMatch(codex.stdout, /--settings/);
  assert.match(codex.stderr, /codex does not read/);
  writeFileSync(join(home, "intake.settings.json"), "{}");
  assert.match(run("start-role.mjs", "intake", "--dry-run").stdout, /"--model" "sonnet" "--settings" ".*intake\.settings\.json"/);
  ok("a role's settings file is passed with --settings, and its absence is said");

  for (const broken of ["{not json", "[]", "null"]) {
    writeFileSync(join(settings, "pm.settings.json"), broken);
    const refused = run("start-role.mjs", "pm", "--dry-run");
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /pm\.settings\.json is not (JSON|a JSON object)/);
  }
  writeFileSync(join(home, "intake.settings.json"), "{not json");
  assert.match(run("start-role.mjs", "intake", "--dry-run").stderr, /intake\.settings\.json is not JSON/);
  assert.match(run("start-role.mjs", "pm", "codex", "--dry-run").stderr, /neither its allow nor its deny rules/);
  writeFileSync(join(home, "intake.settings.json"), "{}");
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    // There but unreadable is not absent: it stops the start instead of starting without the deny rules.
    const pmFile = join(settings, "pm.settings.json");
    writeFileSync(pmFile, "{}");
    // Put the modes back even when an assertion fails, or the cleanup below cannot remove the folder
    // and its EACCES hides the assertion's own message.
    try {
      chmodSync(pmFile, 0o000);
      assert.match(run("start-role.mjs", "pm", "--dry-run").stderr, /cannot read .*pm\.settings\.json \(EACCES\)/);
    } finally { chmodSync(pmFile, 0o644); }
    try {
      chmodSync(settings, 0o000);
      assert.match(run("start-role.mjs", "pm", "--dry-run").stderr, /cannot look at .*pm\.settings\.json \(EACCES\)/);
    } finally { chmodSync(settings, 0o755); }
    rmSync(pmFile);
    symlinkSync(join(settings, "nowhere.json"), pmFile);
    assert.match(run("start-role.mjs", "pm", "--dry-run").stderr, /cannot read .*pm\.settings\.json \(ENOENT\)/);
    rmSync(pmFile);
  }
  if (process.platform !== "win32") {
    // A stand-in claude that records its arguments, so a real start is observable and starts nothing.
    const bin = join(top, "bin"), seen = join(top, "claude-args");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${seen}'\n`, { mode: 0o755 });
    const real = (...args) => spawnSync(process.execPath, [script("start-role.mjs"), ...args],
      { cwd: work, encoding: "utf8", env: { ...env, PATH: `${bin}:${process.env.PATH}` } });
    writeFileSync(join(settings, "pm.settings.json"), "{not json");
    const refused = real("pm");
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /pm\.settings\.json is not JSON/);
    assert.ok(!existsSync(seen), "claude was started with a broken settings file");
    assert.ok(!existsSync(join(work, ".roles")));
    writeFileSync(join(settings, "pm.settings.json"), "{}");
    const startedReal = real("pm");
    assert.equal(startedReal.status, 0, startedReal.stderr);
    assert.match(readFileSync(seen, "utf8"), /^--settings\n.*pm\.settings\.json$/m);
    rmSync(join(work, ".roles"), { recursive: true, force: true });
  }
  assert.match(run("start-role.mjs", "pm", "--project", "..", "--dry-run").stderr, /may not start with a dot/);

  // The templates the owner copies. Each must start its role. The denies every role shares are written
  // four times, so the four are cross-checked against pm's: one left out of one file fails here.
  // This checks the words of the rules, not that Claude Code matches them.
  const own = { pm: [], dispatcher: ["Bash(gh pr merge*)"], reviewer: ["Bash(git push*)", "Bash(git commit*)", "Bash(gh pr merge*)"],
    intake: ["Bash(git push*)", "Bash(git commit*)", "Bash(gh pr merge*)", "Edit(//**)"] };
  const { INBOX_LEDGER_WRAPPER: _w, ...noSeam } = process.env;
  const entry = execFileSync(process.execPath, ["--input-type=module", "-e",
    `import { sessionEntry } from ${JSON.stringify(script("ledger.mjs"))}; console.log(sessionEntry())`], { encoding: "utf8", env: noSeam }).trim();
  assert.equal(entry, "/usr/local/lib/roles-ledger/roles-inbox");
  const denyOf = (role) => JSON.parse(readFileSync(script(`settings/${role}.settings.json`), "utf8")).permissions;
  const shared = denyOf("pm").deny;
  for (const rule of ["Bash(git push * --force*)", "Bash(git push * main)", "Bash(git -C * push*)",
    "Bash(gh pr merge --admin*)", "Bash(gh pr merge --auto*)", "Bash(gh pr merge * --auto*)",
    "Bash(gh api *merge*)", "Edit(~/dotfiles/**)"]) {
    assert.ok(shared.includes(rule), `pm lacks ${rule}`);
  }
  for (const [role, extra] of Object.entries(own)) {
    const permissions = denyOf(role);
    // pm and intake use the queue, and only they allow the ledger's entry: the very path ledger.mjs tells sessions
    assert.deepEqual(permissions.allow, ["pm", "intake"].includes(role) ? [`Bash(${entry}:*)`] : [],
      `${role}: the template approves only the ledger's entry, and only for pm and intake`);
    assert.deepEqual(permissions.deny.filter((r) => !extra.includes(r)), shared, `${role}: the shared denies differ from pm's`);
    for (const rule of extra) assert.ok(permissions.deny.includes(rule), `${role} lacks ${rule}`);
    assert.equal(new Set(permissions.deny).size, permissions.deny.length, `${role} repeats a rule`);
    // Claude Code matches no file rule written as Write(path), and warns at start; Edit(path) covers every file-writing tool.
    assert.ok(!permissions.deny.some((r) => r.startsWith("Write(")), `${role} has a Write(path) rule, which is never matched`);
    // Measured with Claude Code 2.1.353: Bash(git push * :*) did not stop "git push origin :feat/del", and
    // Edit(./AGENTS.md) also stopped sub/AGENTS.md, which would keep workers from editing a clone's own file.
    assert.ok(!permissions.deny.some((r) => r.endsWith(":*)")), `${role} has a rule ending in :*, which did not match`);
    assert.ok(!permissions.deny.some((r) => /^Edit\((\.\/|[^~/])/.test(r)), `${role} has a relative path rule, which matches at every depth`);
    const target = role === "intake" ? join(home, "intake.settings.json") : join(settings, `${role}.settings.json`);
    writeFileSync(target, readFileSync(script(`settings/${role}.settings.json`)));
    const dry = run("start-role.mjs", role, "--dry-run");
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, new RegExp(`"--settings" "[^"]*${role}\\.settings\\.json"`));
  }
  ok("each template starts its role and carries the denies every role shares");
  ok("a settings file that is not a JSON object stops the start before anything is written");

  const one = get("worker-1", "app", "--branch", "feat/a");
  assert.equal(one.status, 0, one.stderr);
  const clone = one.stdout.trim();
  assert.equal(git(clone, "branch", "--show-current"), "feat/a");
  const two = get("worker-2", "app", "--branch", "feat/b");
  assert.notEqual(two.stdout.trim(), clone);
  ok("each owner gets its own clone on its own branch");

  git(seed, "commit", "--quiet", "--allow-empty", "-m", "chore: two");
  git(seed, "push", "--quiet", origin, "trunk");
  const review = get("reviewer", "app").stdout.trim();
  assert.equal(git(review, "rev-parse", "HEAD"), git(seed, "rev-parse", "HEAD"));
  assert.equal(git(get("reviewer", "app", "--ref", first).stdout.trim(), "rev-parse", "HEAD"), first);
  ok("the reviewer gets the latest default branch or the named commit");

  writeFileSync(join(clone, "wip"), "x");
  assert.equal(get("worker-1", "app", "--branch", "feat/a").status, 0);
  assert.match(get("worker-1", "app").stderr, /has changes/);
  assert.equal(git(clone, "branch", "--show-current"), "feat/a");
  ok("a clone with changes is not switched");

  assert.match(get("worker-1", "other").stderr, /not listed/);
  assert.match(get("../x", "app").stderr, /owner takes/);
  ok("an unlisted repository and a path as owner are refused");
  list("AGENTS.md", `## Repositories\n- app: ${origin}x\n`);
  assert.match(get("worker-1", "app").stderr, /different repositories/);
  ok("two differing lists are refused");
} finally {
  rmSync(top, { recursive: true, force: true });
}
