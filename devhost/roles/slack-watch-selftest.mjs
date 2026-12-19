#!/usr/bin/env node
// Needs only node. The Slack API is a stand-in server on 127.0.0.1; no real Slack is reached.
//   node devhost/roles/slack-watch-selftest.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const file = (name) => fileURLToPath(new URL(name, import.meta.url));
const top = mkdtempSync(join(tmpdir(), "slack-test-"));
const alpha = join(top, "alpha"), beta = join(top, "beta"), home = join(top, "roles");
for (const dir of [alpha, beta, home]) mkdirSync(dir);
writeFileSync(join(alpha, "AGENTS.md"), "## リポジトリ\n- https://github.com/acme/alpha-app.git\n");
writeFileSync(join(beta, "AGENTS.md"), "## リポジトリ\n- https://github.com/acme/beta-app.git\n\n## 振り分け\n- https://sheets.example.invalid/d/beta-sheet\n");
writeFileSync(join(home, "config.json"), JSON.stringify({ projects: [alpha, beta], slack: { user: "UME", listed: ["U3"], intervalSeconds: 1 } }));

// the stand-in Slack
const seen = [];
let answer = () => ({ status: 500, body: "not set" });
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  seen.push({ path: url.pathname, query: url.searchParams.get("query"), page: url.searchParams.get("page"), auth: req.headers.authorization });
  const out = answer(url.searchParams.get("query"), Number(url.searchParams.get("page")));
  res.writeHead(out.status, { "content-type": "application/json", ...(out.headers ?? {}) });
  res.end(typeof out.body === "string" ? out.body : JSON.stringify(out.body));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();

const env = { ...process.env, INBOX_HOME: home, SLACK_API_BASE: `http://127.0.0.1:${port}`, SLACK_USER_TOKEN: "test-token", INBOX_WHO: "test" };
assert.match(env.SLACK_API_BASE, /^http:\/\/127\.0\.0\.1:\d+$/, "the selftest must never point at a real Slack");
// Asynchronous, so the stand-in Slack server in this process can answer it.
const watchWith = (childEnv, ...args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [file("slack-watch.mjs"), ...args], { env: childEnv });
  let stdout = "", stderr = "";
  child.stdout.on("data", (d) => { stdout += d; });
  child.stderr.on("data", (d) => { stderr += d; });
  child.on("close", (status) => resolve({ status, stdout, stderr }));
});
const watch = (...args) => watchWith(env, ...args);
const inbox = (...args) => spawnSync(process.execPath, [file("inbox.mjs"), ...args], { encoding: "utf8", env });
const ok = (name) => console.log(`PASS: ${name}`);

const ts = (secondsAgo) => (Date.now() / 1000 - secondsAgo).toFixed(6);
const hit = (matches, pages = 1) => ({ status: 200, body: { ok: true, messages: { matches, paging: { pages } } } });
const msg = (over) => ({ ts: ts(60), user: "U2", text: "hello", channel: { id: "C1" }, permalink: "https://slack.example.invalid/p1", ...over });

try {
  const prTs = ts(120), sheetTs = ts(100), ownTs = ts(90), friendTs = ts(80);
  const pr = msg({ ts: prTs, text: "review <https://github.com/acme/alpha-app/pull/3|this PR> &amp; thanks" });
  const sheet = msg({ ts: sheetTs, text: "see the sheet", attachments: [{ title: "plan", title_link: "https://sheets.example.invalid/d/beta-sheet/edit" }] });
  const own = msg({ ts: ownTs, user: "UME", text: "my own note https://github.com/acme/alpha-app/issues/1" });
  const friend = msg({ ts: friendTs, user: "U3", text: "no links here" });
  answer = (query) => (query === "<@UME>" ? hit([friend, own, pr]) : hit([sheet, pr]));

  let r = await watch("--once");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fetched 5, queued 3 \(.*\), already seen 1, own 1/);
  assert.ok(seen.every((s) => s.auth === "Bearer test-token" && s.path === "/search.messages"));
  assert.deepEqual([...new Set(seen.map((s) => s.query))].sort(), ["<@UME>", "to:<@UME>"]);
  const counts = inbox("list").stdout;
  assert.match(counts, /^alpha\tnew\tlink:github:acme\/alpha-app\t1$/m);
  assert.match(counts, /^beta\tnew\tlink:prefix:https:\/\/sheets\.example\.invalid\/d\/beta-sheet\t1$/m);
  assert.match(counts, /^owner\tnew\tno-match\t1$/m);
  assert.ok(!counts.includes("issues/1"), "my own message is not queued");
  ok("the stand-in is reached with the token; mentions and DMs are queued, routed, deduplicated, and my own message is left out");

  const friendRow = inbox("next", "--target", "owner").stdout;
  assert.match(friendRow, /trust: listed\n/);
  assert.match(inbox("next", "--target", "alpha").stdout, /trust: other\n/);
  ok("a sender on the listed list is trusted as listed, the rest as other");

  const before = seen.length;
  r = await watch("--once");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /queued 0 .*already seen/);
  assert.ok(seen.length > before);
  ok("fetching the same messages again queues nothing, even after the rows were taken");

  // failures leave the cursor where it was, and the next round fetches the same range again
  const cursorBefore = inbox("cursor", "slack").stdout.trim();
  const fresh = msg({ ts: ts(10), text: "later https://github.com/acme/beta-app/issues/9" });
  for (const bad of [
    { status: 200, body: { ok: false, error: "invalid_auth" }, expect: /invalid_auth/ },
    { status: 500, body: "boom", expect: /HTTP 500/ },
    { status: 200, body: "<html>not json</html>", expect: /not JSON/ },
  ]) {
    answer = () => bad;
    r = await watch("--once");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FAILED, nothing was advanced/);
    assert.match(r.stderr, bad.expect);
    assert.equal(inbox("cursor", "slack").stdout.trim(), cursorBefore);
  }
  answer = () => hit([fresh]);
  r = await watch("--once");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /queued 1 \(beta=1\)/);
  assert.notEqual(inbox("cursor", "slack").stdout.trim(), cursorBefore);
  ok("ok:false, HTTP 500 and a non-JSON answer fail loudly, move nothing, and the next round fetches again");

  // dry run
  const listBefore = inbox("list").stdout, cursorMid = inbox("cursor", "slack").stdout;
  const dryMsg = msg({ ts: ts(5), text: "dry https://github.com/acme/alpha-app/issues/2" });
  answer = () => hit([dryMsg]);
  r = await watch("--once", "--dry-run");
  assert.match(r.stdout, /queued 1 .*\[dry run\]/);
  assert.equal(inbox("list").stdout, listBefore);
  assert.equal(inbox("cursor", "slack").stdout, cursorMid);
  ok("--dry-run shows what would be queued and writes nothing");

  // pagination
  const p1 = msg({ ts: ts(30), text: "page one https://github.com/acme/alpha-app/issues/11" });
  const p2 = msg({ ts: ts(31), text: "page two https://github.com/acme/alpha-app/issues/12" });
  answer = (query, page) => (query === "<@UME>" ? hit([page === 1 ? p1 : p2], 2) : hit([]));
  seen.length = 0;
  r = await watch("--once");
  assert.match(r.stdout, /fetched 2, queued 2/);
  assert.ok(seen.some((s) => s.query === "<@UME>" && s.page === "2"));
  ok("every page is fetched");

  // 429
  let calls = 0;
  const lateMsg = msg({ ts: ts(3), text: "after 429 https://github.com/acme/alpha-app/issues/13" });
  answer = () => (++calls === 1 ? { status: 429, body: "slow down", headers: { "retry-after": "0" } } : hit([lateMsg]));
  r = await watch("--once");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /queued 1/);
  assert.ok(calls >= 3);
  ok("a 429 waits for Retry-After and tries again");

  answer = () => ({ status: 429, body: "slow", headers: { "retry-after": "0" } });
  r = await watch("--once");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /rate limited/);
  ok("a 429 on every try is a failure, not an empty result");

  // the window: since = cursor - 1 hour. A message inside it is fetched; one older is not, and the page walk stops there
  const insideMargin = msg({ ts: ts(1800), text: "inside the hour https://github.com/acme/alpha-app/issues/21" });
  const outsideMargin = msg({ ts: ts(9000), text: "far older https://github.com/acme/alpha-app/issues/22" });
  answer = (query) => (query === "<@UME>" ? hit([insideMargin, outsideMargin], 3) : hit([]));
  seen.length = 0;
  r = await watch("--once");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fetched 1, queued 1/, "only the message inside cursor - 1 hour is taken");
  assert.ok(!seen.some((s) => s.query === "<@UME>" && s.page === "2"), "the walk stopped at the first page that reached past the window");
  assert.ok(!inbox("list").stdout.includes("issues/22"));
  ok("the fetch window starts one hour before the cursor: older messages are left out and the page walk stops there");

  // the window hangs on the stored cursor, not on the clock: with the cursor two hours back, a message 2.5 hours old is inside it
  const oldCursor = spawnSync(process.execPath, [file("inbox.mjs"), "add"], { input: JSON.stringify({ items: [], cursor: { name: "slack", value: ts(7200) } }), encoding: "utf8", env });
  assert.equal(oldCursor.status, 0, oldCursor.stderr);
  const behind = msg({ ts: ts(9000), text: "behind the clock, inside the cursor's window https://github.com/acme/alpha-app/issues/25" });
  answer = (query) => (query === "<@UME>" ? hit([behind]) : hit([]));
  r = await watch("--once");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fetched 1, queued 1/, "the window starts one hour before the cursor, not one hour before now");
  ok("the fetch window is measured from the stored cursor");

  // the first query succeeds and the second fails: the cursor must not move for the half that worked
  const cursorHalf = inbox("cursor", "slack").stdout.trim(), listHalf = inbox("list").stdout;
  const halfNew = msg({ ts: ts(2), text: "half https://github.com/acme/alpha-app/issues/23" });
  answer = (query) => (query === "<@UME>" ? hit([halfNew]) : { status: 500, body: "boom" });
  r = await watch("--once");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /FAILED, nothing was advanced: HTTP 500/);
  assert.equal(inbox("cursor", "slack").stdout.trim(), cursorHalf);
  assert.equal(inbox("list").stdout, listHalf, "the half that worked was not queued either");
  answer = (query) => (query === "<@UME>" ? hit([halfNew]) : hit([]));
  r = await watch("--once");
  assert.match(r.stdout, /queued 1/, "the next round takes it");
  ok("a failure on the second query leaves the first query's messages unqueued and the cursor where it was");

  // a message with no usable ts fails the round: its key and the cursor would be wrong
  const listNoTs = inbox("list").stdout, cursorNoTs = inbox("cursor", "slack").stdout;
  for (const broken of [{ ts: undefined }, { ts: "soon" }]) {
    answer = () => hit([msg({ text: "x https://github.com/acme/alpha-app/issues/24", ...broken })]);
    r = await watch("--once");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no usable ts/);
  }
  assert.equal(inbox("list").stdout, listNoTs);
  assert.equal(inbox("cursor", "slack").stdout, cursorNoTs);
  ok("a message without a usable ts fails the round and moves nothing");

  // the token goes only to slack.com or to this machine
  const reached = seen.length;
  const elsewhere = spawnSync(process.execPath, [file("slack-watch.mjs"), "--once"], { env: { ...env, SLACK_API_BASE: "https://slack.example.invalid/api" }, encoding: "utf8" });
  assert.equal(elsewhere.status, 1);
  assert.match(elsewhere.stderr, /neither slack\.com nor this machine/);
  assert.equal(seen.length, reached, "no request was made");
  ok("an API address that is not slack.com or this machine is refused before any request");

  // a broken config.json is one line, not a stack trace
  const badHome = join(top, "badhome");
  mkdirSync(badHome);
  writeFileSync(join(badHome, "config.json"), "{ not json");
  const badConfig = spawnSync(process.execPath, [file("slack-watch.mjs"), "--once"], { env: { ...env, INBOX_HOME: badHome }, encoding: "utf8" });
  assert.equal(badConfig.status, 1);
  assert.match(badConfig.stderr, /^slack-watch: .*config\.json: /);
  assert.doesNotMatch(badConfig.stderr, /\n\s+at /);
  ok("a config.json that is not JSON is reported in one line");

  // with the ledger installed, rows go through its wrapper (sudo is a stand-in here that records and runs inbox.mjs)
  {
    const bin = join(top, "bin"), cfg = join(top, "cfg"), calls = join(top, "sudo-calls");
    mkdirSync(bin);
    mkdirSync(join(cfg, "roles"), { recursive: true });
    copyFileSync(join(home, "config.json"), join(cfg, "roles", "config.json"));
    const wrapper = join(top, "inbox-user");
    writeFileSync(wrapper, "");
    writeFileSync(join(bin, "sudo"), `#!/bin/sh\necho "$*" >> '${calls}'\nshift 4\nINBOX_HOME='${home}' exec '${process.execPath}' '${file("inbox.mjs")}' "$@"\n`);
    chmodSync(join(bin, "sudo"), 0o755);
    const { INBOX_HOME: _h, ...rest } = env;
    // installed, but the old queue has not moved: the watcher stays on it (inbox.mjs, so it writes no sudo call)
    const mark = join(top, "moved");
    const ledgerEnv = { ...rest, CLAUDE_CONFIG_DIR: cfg, INBOX_LEDGER_WRAPPER: wrapper, INBOX_LEDGER_MOVED: mark, PATH: `${bin}:${process.env.PATH}` };
    const notMoved = await watchWith(ledgerEnv, "--once");
    assert.ok(!existsSync(calls), notMoved.stdout + notMoved.stderr);
    // a MOVED file a session could write is not the mark: only root's list is
    writeFileSync(join(cfg, "roles", "MOVED"), "to the ledger");
    await watchWith(ledgerEnv, "--once");
    assert.ok(!existsSync(calls), "a MOVED file in the session's folder does not switch");
    writeFileSync(mark, `${realpathSync(join(cfg, "roles"))}\n`);
    answer = () => hit([msg({ ts: ts(5), user: "U2", text: "via the ledger https://github.com/acme/alpha-app/issues/42" })]);
    const viaLedger = await watchWith(ledgerEnv, "--once");
    assert.equal(viaLedger.status, 0, viaLedger.stderr);
    const made = readFileSync(calls, "utf8").trim().split("\n");
    assert.ok(made.length >= 2 && made.every((c) => c.startsWith(`-n -u roles-ledger ${wrapper} `)), made.join("\n"));
    assert.ok(made.some((c) => c.endsWith(" add")), made.join("\n"));
    assert.match(viaLedger.stdout, /queued [1-9]\d* \(alpha=/, viaLedger.stdout);
    ok("with the ledger installed and the old queue moved, the watcher queues through sudo -n -u roles-ledger and its wrapper; before the move it stays");

    // a caller that names its own INBOX_HOME (as these tests do) keeps its own queue, ledger or not
    const before = readFileSync(calls, "utf8");
    answer = () => hit([msg({ ts: ts(4), user: "U2", text: "own home https://github.com/acme/alpha-app/issues/43" })]);
    const ownHome = await watchWith({ ...env, INBOX_LEDGER_WRAPPER: wrapper, PATH: `${bin}:${process.env.PATH}` }, "--once");
    assert.equal(ownHome.status, 0, ownHome.stderr);
    assert.equal(readFileSync(calls, "utf8"), before, "sudo was not called");
    ok("with INBOX_HOME given, the watcher uses inbox.mjs even when the ledger is installed");
  }

  assert.equal(spawnSync(process.execPath, [file("slack-watch.mjs"), "--once"], { env: { ...env, SLACK_USER_TOKEN: "" }, encoding: "utf8" }).status, 1);
  ok("without a token it refuses to start");
} finally {
  server.close();
  rmSync(top, { recursive: true, force: true });
}
