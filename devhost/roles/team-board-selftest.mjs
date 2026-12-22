#!/usr/bin/env node
// Needs only node. A stand-in claude and a queue of its own: no real session, ledger or record is read.
//   node devhost/roles/team-board-selftest.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ago, clean, holderOf, judge, overview, sessionOf } from "./team-state.mjs";
import { cut, draw, drawAll, paint, width } from "./team-board.mjs";
import { readWorkers } from "./team-source.mjs";

const ok = (name) => console.log(`PASS: ${name}`);
const MIN = 60_000, NOW = Date.UTC(2026, 0, 2), at = (min) => NOW - min * MIN;
const task = (id, state, min, over = {}) => ({ id, title: `t${id}`, state, assignee: null, next: "", updated_at: at(min), criteria: [], ...over });
const status = (over = {}) => ({ project: "p", stop: null, queue: [], owner: [], tasks: [], ...over });
const team = (...s) => ["pm", "dispatcher", "reviewer"].flatMap((r, i) => (s[i] ? [{ name: `p-${r}`, pid: 1, status: s[i] }] : []));
const see = (st, sessions = team("busy", "busy", "busy"), over = {}) => judge(status(st), sessions, { now: NOW, workers: [], ...over });
const kinds = (v) => v.found.map((f) => f.kind);

{
  const everything = { stop: { reason: "x", at: at(5) }, owner: [{ id: 1, state: "new", title: "q", reason: "escalated: x", created_at: at(9) }], tasks: [task(1, "review", 40)] };
  const sessions = [{ name: "p-pm", pid: 1, status: "waiting", waitingFor: "permission prompt" }, { name: "p-reviewer", pid: 2, status: "busy" }];
  assert.deepEqual(kinds(see(everything, sessions)), ["stopped", "absent", "waiting", "owner", "load"]);
  assert.match(see(everything, sessions).found[2].text, /pm が端末で許可の確認/);
  assert.deepEqual(kinds(see({ tasks: [task(1, "working", 5)] })), [], "young work is not a bottleneck");
  ok("what is stuck comes in the order somebody has to act");
}
{
  // three waiting 40 minutes outweigh one waiting 60
  const v = see({ tasks: [task(1, "working", 60), task(2, "review", 40), task(3, "review", 40), task(4, "review", 40)] });
  assert.deepEqual(v.found.map((f) => f.role), ["reviewer", "dispatcher"]);
  assert.equal(v.found[0].count, 3);
  ok("the busiest role is the one with the most waiting in total");
}
{
  const work = { tasks: [task(1, "working", 45)] }, idle = team("busy", "idle", "busy");
  assert.equal(see(work, idle).warnings.length, 1);
  assert.equal(see(work, team("busy", "busy", "busy")).warnings.length, 0);
  assert.equal(see(work, idle, { workers: [{ name: "w", finished: false, moved_at: at(2) }] }).warnings.length, 0, "a moving worker carries it");
  assert.equal(see(work, idle, { workers: [{ name: "w", finished: true, moved_at: at(2) }] }).warnings.length, 1, "a finished one does not");
  assert.match(see({}, idle, { workers: [{ name: "w", finished: false, moved_at: at(50) }] }).warnings[0], /ワーカー w が 50分/);
  assert.equal(see({ ...work, stop: { reason: "x", at: at(1) } }, idle).warnings.length, 0, "a stopped team is meant to stand still");
  ok("an idle role with old work is warned about, unless its workers move or the project is stopped");
}
{
  assert.equal(holderOf(task(1, "on-hold", 1), "p"), null);
  assert.equal(holderOf(task(1, "constructor", 1), "p"), null);
  assert.equal(holderOf(task(1, "on-hold", 1, { assignee: "p-reviewer" }), "p"), "reviewer");
  assert.equal(holderOf(task(1, "on-hold", 1, { assignee: "worker-3" }), "p"), "dispatcher");
  assert.equal(holderOf(task(1, "review", 1, { assignee: "worker-3" }), "p"), "reviewer");
  ok("a state this does not know is unknown, not guessed");
}
{
  const v = see({}, null, { workers: null });
  assert.deepEqual(kinds(v), []);
  assert.equal(v.team.pm.status, "unknown");
  assert.match(v.warnings[0], /claude agents/);
  assert.equal(see({}, [...team("busy", null, "busy"), { name: "p-dispatcher", kind: "background", state: "blocked", waitingFor: "input needed" }]).team.dispatcher.status, "waiting");
  assert.equal(see({}, [...team("busy", null, "busy"), { name: "p-dispatcher", kind: "background", state: "failed" }]).team.dispatcher.status, "absent");
  ok("sessions that cannot be read are unknown, never called absent");
}
{
  const o = (id, reason, state = "new") => ({ id, state, title: `q${id}`, reason, created_at: at(10 - id) });
  const items = see({ owner: [o(1, "escalated: [answer-in-session] p-dispatcher で答える"), o(2, "escalated: [answer-in-session] x"), o(3, "escalated: A か B"), o(4, "escalated: C", "working")] }).found[0].items;
  assert.deepEqual(items.map((i) => i.where), ["p-dispatcher の端末で答える", "p-pm の端末で答える", "intake で答える", "intake が取り次ぎ中"]);
  ok("each question says where to answer it");
}
{
  const other = (project, st, sessions) => judge({ ...status(st), project }, sessions, { now: NOW, workers: [], since: () => at(3) });
  const names = (p, s) => ["pm", "dispatcher", "reviewer"].map((r, i) => ({ name: `${p}-${r}`, pid: 1, status: s[i], waitingFor: "input needed" }));
  const all = overview([other("clear", {}, names("clear", ["idle", "idle", "idle"])),
    other("stopped", { stop: { reason: "x", at: at(900) } }, names("stopped", ["idle", "idle", "idle"])),
    other("asks", { owner: [{ id: 1, state: "new", title: "q", reason: "escalated: x", created_at: at(90) }] }, names("asks", ["busy", "busy", "busy"])),
    other("prompt", {}, names("prompt", ["waiting", "busy", "busy"]))], { unrouted: [{ id: 9, title: "z", created_at: at(30) }], now: NOW });
  assert.deepEqual(all.teams.map((v) => v.project), ["prompt", "asks", "stopped", "clear"]);
  assert.deepEqual(all.asks.map((a) => [a.project, a.ms / MIN]), [["prompt", 3], ["asks", 90], ["行き先なし", 30]]);
  for (const rows of [8, 12, 24, 50]) assert.equal(drawAll(all, { cols: 80, rows, clock: "", picked: "clear" }).length, rows);
  assert.ok(drawAll(all, { cols: 80, rows: 16, clock: "", picked: "clear" }).some((l) => paint(l, 80, false).startsWith(" ▶ clear")), "the picked team stays on screen");
  ok("over all teams, those that wait for the owner come first, and the screen is never longer than the terminal");
}
{
  const board = (sessions, since) => overview([see({})], { now: NOW, intake: sessionOf("intake", sessions, since) });
  const shown = (all) => drawAll(all, { cols: 100, clock: "", picked: "p" }).map((l) => paint(l, 100, false)).join("\n");
  const waiting = board([{ name: "intake", pid: 1, status: "waiting", waitingFor: "permission prompt" }], () => at(4));
  assert.deepEqual(waiting.asks.map((a) => [a.project, a.title, a.where, a.ms / MIN]), [["intake", "許可の確認", "intake の端末で答える", 4]]);
  assert.match(shown(waiting), /intake +■ 返答待ち/);
  for (const [sessions, mark] of [[[{ name: "intake", pid: 1, status: "idle" }], "○ 手すき"], [[], "× いない"], [null, "\\? 不明"]]) {
    assert.equal(board(sessions).asks.length, 0);
    assert.match(shown(board(sessions)), new RegExp(`intake +${mark}`));
  }
  ok("intake belongs to no team, but its own wait is told");
}
{
  const evil = "a\x1b]0;x\x07\x1b[2Jb\u202ec\u200b\r\nd\x9b1m";
  assert.equal(clean(evil), "a]0;x[2Jbc d1m");
  const v = see({ stop: { reason: evil, at: at(1) }, queue: [{ id: 1, state: "new", title: evil, created_at: at(60) }],
    owner: [{ id: 2, state: "new", title: evil, reason: evil, created_at: at(60) }],
    tasks: [task(1, evil, 60, { title: evil, next: evil, assignee: evil, criteria: [{ n: 1, result: "met", text: evil }] })] },
  [{ name: "p-pm", pid: 1, status: "waiting", waitingFor: evil }], { workers: [{ name: evil, finished: false, moved_at: at(60) }] });
  const size = { cols: 120, clock: "", error: evil };
  for (const lines of [draw(v, size), draw(v, { ...size, selected: 1, open: true }), drawAll(overview([v], { unrouted: [{ id: 1, title: evil, created_at: at(1) }], now: NOW, intake: sessionOf("intake", [{ name: "intake", pid: 1, status: "waiting", waitingFor: evil }]) }), size)]) {
    const text = lines.map((l) => paint(l, 120, false)).join("");
    assert.ok(!/[\p{Cc}\u202e\u200b]/u.test(text), JSON.stringify(text));
  }
  ok("nothing from a title, a reason or a worker's name can drive the terminal");
}
{
  assert.equal(width("aあ●"), 4);
  assert.equal(cut("あいう", 5), "あい…");
  const many = see({ tasks: Array.from({ length: 40 }, (_, i) => task(i + 1, "working", i, { title: "長い題名".repeat(9) })) });
  for (const [cols, rows] of [[60, 24], [100, 30], [30, 10]]) {
    const lines = draw(many, { cols, rows, clock: "", selected: 1 });
    assert.equal(lines.length, rows);
    for (const l of lines) assert.ok(width(paint(l, cols, false)) <= cols);
  }
  assert.ok(draw(many, { cols: 100, rows: 30, clock: "", selected: 1 }).some((l) => l[0]?.[1] === "pick"), "the selected task stays on screen");
  assert.deepEqual([0, 5, 65, 1500].map((m) => ago(m * MIN)), ["1分未満", "5分", "1時間05分", "1日1時間"]);
  ok("lines fit the terminal, wide characters included");
}

const top = mkdtempSync(join(tmpdir(), "team-board-test-"));
try {
  const here = dirname(fileURLToPath(import.meta.url));
  const work = join(top, "work.dir"), home = join(top, "roles"), config = join(top, "claude"), bin = join(top, "bin");
  for (const d of [work, home, bin]) mkdirSync(d);
  writeFileSync(join(home, "config.json"), JSON.stringify({ projects: [{ name: "p", dir: work, repos: [{ name: "app", url: "https://github.com/acme/app" }], prefixes: [] }] }));
  const sessions = ["pm", "dispatcher", "reviewer"].map((r) => ({ name: `p-${r}`, pid: 1, cwd: work, kind: "interactive", sessionId: `s-${r}`, status: "idle" }));
  sessions.push({ name: "intake", pid: 1, cwd: "/", kind: "interactive", sessionId: "s-intake", status: "waiting", waitingFor: "permission prompt" });
  const subs = join(config, "projects", work.replace(/[^a-zA-Z0-9]/g, "-"), "s-dispatcher", "subagents");
  mkdirSync(subs, { recursive: true });
  const worker = (id, name, tool, min) => {
    writeFileSync(join(subs, `agent-${id}.meta.json`), JSON.stringify({ description: name, finished: true }));
    const file = join(subs, `agent-${id}.jsonl`);
    writeFileSync(file, [{ type: "assistant", message: { content: [{ type: "tool_use", name: tool }] } }, { type: "user", message: { content: [{ type: "tool_result" }] } }].map((x) => JSON.stringify(x)).join("\n") + "\n{\"half");
    const when = Date.now() / 1000 - min * 60;
    utimesSync(file, when, when);
  };
  worker("a", "worker-1 runs", "Bash", 1);
  worker("b", "worker-2 done", "SubagentHandback", 1);
  worker("c", "worker-3 cut off", "Bash", 600);
  assert.deepEqual(readWorkers(sessions[1], Date.now(), config).map((w) => [w.name, w.finished]), [["worker-1 runs", false], ["worker-2 done", true]]);
  worker("b", "worker-2 done", "Bash", 0);
  assert.equal(readWorkers(sessions[1], Date.now(), config)[1].finished, false, "resumed: meta still says finished");
  assert.equal(readWorkers({ ...sessions[1], cwd: "/elsewhere" }, Date.now(), config), null);
  assert.deepEqual(readWorkers(sessions[2], Date.now(), config), []);
  ok("a worker's end is read from its record, and an unreadable place is unknown");

  writeFileSync(join(bin, "claude"), `#!/bin/sh\ncat <<'X'\n${JSON.stringify(sessions)}\nX\n`, { mode: 0o755 });
  const env = { ...process.env, INBOX_HOME: home, CLAUDE_CONFIG_DIR: config, PATH: `${bin}:${process.env.PATH}`, INBOX_WHO: "test" };
  const node = (file, args, input = "", more = {}) => spawnSync(process.execPath, [join(here, file), ...args], { cwd: work, input, encoding: "utf8", env: { ...env, ...more } });
  const inbox = (args, input) => { const r = node("inbox.mjs", args, input); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const secret = "BODY-NOT-SHOWN";
  const say = (title) => inbox(["say", "--to", "p", "--title", title], secret);
  say("first");
  const claim = /^claim: (\w+)$/m.exec(inbox(["next"]))[1];
  inbox(["task", "new", "1", "--claim", claim, "--repo", "app", "--title", "a task", "--criterion", "it works"]);
  inbox(["task", "set", "1", "--rev", "1", "--state", "review", "--next", "read it"]);
  say("second");
  say("third");
  const held = /^claim: (\w+)$/m.exec(inbox(["next"]))[1];
  inbox(["ask", "--reason", "which one", "--title", "a question"]);
  inbox(["add"], JSON.stringify({ items: [{ source: "slack", key: "k", trust: "other", title: "nowhere", body: secret }] }));
  const before = readFileSync(join(home, "queue", "log.jsonl"), "utf8");
  const out = inbox(["status", "--json"]);
  assert.ok(!out.includes(secret) && !out.includes(held), "no body and no claim token");
  const got = JSON.parse(out), [p] = got.projects;
  assert.deepEqual(p.queue.map((r) => [r.title, r.state]), [["second", "working"], ["third", "new"]]);
  assert.deepEqual(p.owner.map((r) => r.title), ["a question"]);
  assert.deepEqual(p.tasks.map((t) => [t.title, t.state, t.next, t.criteria.length]), [["a task", "review", "read it", 1]]);
  assert.deepEqual(got.unrouted.map((r) => r.title), ["nowhere"]);
  const later = node("inbox.mjs", ["status", "--json"], "", { INBOX_NOW: String(Date.now() + 2 * 3_600_000) });
  assert.equal(JSON.parse(later.stdout).projects[0].queue[0].state, "new", "a lease that ended reads as new");
  assert.equal(JSON.parse(inbox(["status", "--json"])).projects[0].queue[0].state, "working", "and reading it changed nothing");
  assert.equal(readFileSync(join(home, "queue", "log.jsonl"), "utf8"), before);
  inbox(["stop", "--all", "--reason", "pause"]);
  assert.equal(JSON.parse(inbox(["status", "--json"])).projects[0].stop.reason, "pause");
  ok("inbox status gives the board what it needs, changes nothing, and shows no body and no token");

  let r = node("team-board.mjs", ["--once"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /案件が停止中/);
  assert.match(r.stdout, /行き先なし/);
  assert.match(r.stdout, /intake +許可の確認 +→ intake の端末で答える/);
  r = node("team-board.mjs", ["--once", "p"]);
  assert.match(r.stdout, /worker-1 runs/);
  assert.doesNotMatch(r.stdout, /worker-3/);
  assert.match(node("team-board.mjs", ["--once", "nope"]).stderr, /unknown project nope/);
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 1\n");
  r = node("team-board.mjs", ["--once", "p"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\? 不明/);
  writeFileSync(join(home, "config.json"), "{");
  assert.equal(node("team-board.mjs", ["--once"]).status, 1);
  ok("the board runs end to end; without claude the sessions are unknown, without the ledger it says so");
} finally {
  rmSync(top, { recursive: true, force: true });
}
