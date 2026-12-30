#!/usr/bin/env node
// A full-screen, read-only board: every team and what waits for the owner, then one team, then one task.
//
//   node team-board.mjs [--once] [PROJECT]     without PROJECT it opens on all of them
//
// --once prints it one time and exits (also when stdout is not a terminal). NO_COLOR turns colours off.
// It runs `inbox status` through the ledger's password-free wrapper, so it is for the owner's terminal, not a session.
// What counts as stuck is team-state.mjs's; this file only draws, and reads the keys.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ago, clean, judge, overview, ROLES, sessionOf, STALE_MS } from "./team-state.mjs";
import { load as read } from "./team-source.mjs";

const EVERY = 5000;

// --- drawing: a line is a list of [text, style]; styles are applied after the line is cut to the width ------------

const wide = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
const widthOf = (c) => (wide.test(c) ? 2 : /\p{M}/u.test(c) ? 0 : 1);
export const width = (text) => [...text].reduce((n, c) => n + widthOf(c), 0);
export const cut = (text, max) => {
  if (width(text) <= max) return text;
  let out = "", n = 0;
  for (const c of text) { if (n + widthOf(c) > max - 1) break; out += c; n += widthOf(c); }
  return max > 0 ? `${out}…` : "";
};
const cell = (text, w) => { const t = cut(text, w - 1); return t + " ".repeat(w - width(t)); };

const STYLE = { bold: "1", dim: "2", red: "1;31", yellow: "33", green: "32", pick: "7" };
export const paint = (line, cols, color) => {
  let left = cols, out = "";
  for (const [text, style] of line) {
    const t = cut(text, left);
    left -= width(t);
    out += color && style && t ? `\x1b[${STYLE[style]}m${t}\x1b[0m` : t;
    if (t !== text) break;
  }
  return out;
};

const SESSION = {
  busy: ["● 作業中", "green"], waiting: ["■ 返答待ち", "red"], idle: ["○ 手すき", "dim"], absent: ["× いない", "red"], unknown: ["? 不明", "yellow"],
};
const RESULT = { met: ["✓ 合格", "green"], unmet: ["× 不合格", "red"], recheck: ["↻ 再確認", "yellow"], unchecked: ["- 未確認", "dim"] };

const headline = (f) => {
  const facts = [f.count === undefined ? "" : `${f.count}件`,
    f.ms == null ? "" : `${f.seen ? "見始めてから " : f.kind === "stopped" ? "" : "最長 "}${ago(f.ms)}`].filter(Boolean).join("・");
  return `${f.text}${facts ? `  ${facts}` : ""}`;
};

const fill = (top, body, foot, rows) => {
  if (!rows) return [...top, ...body, ...foot];
  const space = Math.max(0, rows - top.length - foot.length);
  return [...top, ...body.slice(0, space), ...Array(Math.max(0, space - body.length)).fill([]), ...foot].slice(0, rows);
};
const crewText = (crew) => (crew === null ? "ワーカー 不明" : `ワーカー ${crew.length}`);

// All teams: a team takes two lines, what it is stuck on and how its sessions are.
export const drawAll = (all, { cols, rows, clock, picked, error }) => {
  const rule = [["─".repeat(cols), "dim"]];
  const top = [[[` ${cell(`全体  ${all.teams.length} 案件`, Math.max(12, cols - 26))}`, "bold"], [clock, "dim"]], rule];
  const foot = [rule, [[" q 終了   r 更新   ↑↓ 案件選択   Enter 案件を開く", "dim"]]];
  if (error) foot.unshift([[` ⚠ ${clean(error)}`, "red"]]);
  const name = Math.min(28, Math.max(...[...all.teams, ...all.asks, { project: "intake" }].map((v) => width(v.project))) + 2);
  const teams = all.teams.map((v) => {
    const f = v.found[0];
    const style = !f ? "green" : ["load", "stopped"].includes(f.kind) ? "yellow" : "red";
    return [
      [[v.project === picked ? " ▶ " : "   ", "bold"], [cell(v.project, name), v.project === picked ? "pick" : "bold"], [f ? headline(f) : "✓ 目立った詰まりはない", style]],
      [[`   ${" ".repeat(name)}`], ...ROLES.map((r) => [`${r} ${SESSION[v.team[r].status][0][0]}   `, SESSION[v.team[r].status][1]]),
        [`${crewText(v.crew)}   タスク ${v.tasks.length}`, "dim"], [v.warnings.length ? `   ⚠ ${v.warnings.length}` : "", "yellow"]],
    ];
  });
  const asks = [[[`   ${cell("intake", name)}`, "bold"], SESSION[all.intake.status]], [], [[` あなたの答えを待っているもの  ${all.asks.length}件`, "bold"]],
    ...all.asks.slice(0, 5).map((a) => [[`   ${cell(a.ms == null ? "今" : ago(a.ms), 13)}`, a.now ? "red" : null], [cell(a.project, name)], [a.title], [`  → ${a.where}`, "yellow"]]),
    ...(all.asks.length > 5 ? [[[`   ほか ${all.asks.length - 5} 件`, "dim"]]] : [])];
  const legend = [[], [[" ● 作業中  ○ 手すき  ■ 返答待ち  × いない  ? 不明", "dim"]]];
  // Teams that do not fit scroll around the picked one.
  const room = rows ? Math.max(1, Math.floor((rows - top.length - foot.length - asks.length - legend.length - 1) / 2)) : teams.length;
  const pos = Math.max(0, all.teams.findIndex((v) => v.project === picked));
  const from = Math.min(Math.max(0, pos - room + 1), Math.max(0, teams.length - room));
  const hidden = teams.length - Math.min(room, teams.length);
  return fill(top, [...teams.slice(from, from + room).flat(), ...(hidden ? [[[`   ほか ${hidden} 案件（↑↓ で動かす）`, "dim"]]] : []), ...asks, ...legend], foot, rows);
};

// One team as lines, exactly `rows` of them when rows is given.
export const draw = (view, { cols, rows, clock, selected, open, error }) => {
  const rule = [["─".repeat(cols), "dim"]];
  const top = [[[` ${cell(view.project, Math.max(12, cols - 26))}`, "bold"], [clock, "dim"]], rule];
  const foot = [rule, [[open ? " q 終了   Esc 戻る   ↑↓ 前後のタスク" : " q 終了   r 更新   Esc 全体   p 次の案件   ↑↓ タスク選択   Enter 合格条件", "dim"]]];
  if (error) foot.unshift([[` ⚠ ${clean(error)}`, "red"]]);
  const body = [];
  const task = view.tasks.find((t) => t.id === selected);

  if (open && task) {
    body.push([[` タスク ${task.id}  ${task.title}`, "bold"]], [],
      [[` 状態 ${task.state}   持ち手 ${task.holder ?? "不明"}   動きなし ${ago(task.idle)}`]],
      [[` 次の一手  ${task.next || "-"}`]], [], [[" 合格条件", "bold"]]);
    for (const c of task.criteria) {
      const [label, style] = RESULT[c.result] ?? ["? 不明", "yellow"];
      body.push([[` ${cell(label, 11)}`, style], [`${c.n}. ${clean(c.text)}`]]);
    }
    if (!task.criteria.length) body.push([[" まだない", "dim"]]);
  } else {
    const [first, second] = view.found;
    if (first) {
      body.push([[` ▶ 詰まり: ${headline(first)}`, "red"]]);
      for (const i of first.items.slice(0, 3)) body.push([[`   ${i.ref ? `${i.ref} ` : ""}${i.title}`], [i.where ? `  → ${i.where}` : "", "yellow"]]);
      if (first.items.length > 3) body.push([[`   ほか ${first.items.length - 3} 件`, "dim"]]);
      if (second) body.push([[`   次点: ${headline(second)}`]]);
    } else body.push([[" ✓ 目立った詰まりはない", "green"]]);
    body.push([]);

    const names = { inbox: "受付", pm: "pm", dispatcher: "dispatcher", reviewer: "reviewer", owner: "オーナー" };
    const keys = Object.keys(names), w = 13;
    const at = first?.role ?? (first?.kind === "owner" ? "owner" : null);
    body.push([[` ${cell("流れ", 7)}`, "bold"], ...keys.map((k) => [cell(names[k], w), k === at ? "red" : "bold"])]);
    body.push([[` ${cell("件数", 7)}`], ...keys.map((k) => [cell(`${view.flow[k].count}${k === at ? " ◀" : ""}`, w), k === at ? "red" : null])]);
    body.push([[` ${cell("最長", 7)}`], ...keys.map((k) => [cell(view.flow[k].longest == null ? "-" : ago(view.flow[k].longest), w), k === at ? "red" : null])]);
    body.push([[` ${cell("状態", 7)}`], ...keys.map((k) => { const [t, s] = ROLES.includes(k) ? SESSION[view.team[k].status] : ["-", "dim"]; return [cell(t, w), s]; })]);
    if (view.crew === null) body.push([[` ${cell("ワーカー", 10)}不明（dispatcher の記録を読めない）`, "yellow"]]);
    else if (view.crew.length) body.push([[` ${cell("ワーカー", 10)}`], ...view.crew.map((c) => [`${c.name}（${ago(c.quiet)}前）  `, c.quiet >= STALE_MS ? "yellow" : null])]);
    body.push([]);

    // The title and the next step share what the fixed columns leave.
    const rest = Math.max(24, cols - 1 - 5 - 18 - 12 - 14), title = Math.ceil(rest * 0.6);
    body.push([[` ${cell("", 5)}${cell("タスク", title)}${cell("状態", 18)}${cell("持ち手", 12)}${cell("動きなし", 14)}次の一手`, "bold"]]);
    const after = [];
    if (view.warnings.length) after.push([], ...view.warnings.map((x) => [[` ⚠ ${x}`, "yellow"]]));
    const list = view.tasks.map((t) => [[` ${cell(String(t.id), 5)}${cell(t.title, title)}${cell(t.state, 18)}${cell(t.holder ?? "不明", 12)}${cell(`${ago(t.idle)}${t.stale ? " ⚠" : ""}`, 14)}${t.next || "-"}`,
      t.id === selected ? "pick" : t.stale ? "yellow" : null]]);
    // What does not fit is scrolled around the selected task, and the count of the hidden ones is said.
    let room = rows ? rows - top.length - foot.length - body.length - after.length : list.length;
    if (list.length > room) {
      room = Math.max(1, room - 1);
      const pos = Math.max(0, view.tasks.findIndex((t) => t.id === selected));
      const from = Math.min(Math.max(0, pos - room + 1), list.length - room);
      body.push(...list.slice(from, from + room), [[`   ほか ${list.length - room} 件（↑↓ で動かす）`, "dim"]]);
    } else body.push(...list);
    if (!list.length) body.push([[" 未完了のタスクはない", "dim"]]);
    body.push(...after);
  }
  return fill(top, body, foot, rows);
};

// --- running -----------------------------------------------------------------------------------------

const main = async () => {
  const die = (why) => { process.stderr.write(`team-board: ${why}\n`); process.exit(1); };
  const args = process.argv.slice(2);
  const has = (f) => { const i = args.indexOf(f); if (i < 0) return false; args.splice(i, 1); return true; };
  const once = has("--once") || !process.stdout.isTTY || !process.stdin.isTTY;
  if (args.length > 1 || args[0]?.startsWith("-")) die("usage: node team-board.mjs [--once] [PROJECT]");

  const color = !process.env.NO_COLOR && process.stdout.isTTY;
  // When each wait was first seen here. A wait that ended is forgotten, so the next one starts from zero.
  let waits = new Map();
  const keyOf = (name, what) => `${name}\n${what ?? ""}`;
  const noteWaits = (now) => {
    waits = new Map((data.sessions ?? []).filter((s) => s.status === "waiting" || s.state === "blocked")
      .map((s) => keyOf(s.name, s.waitingFor)).map((k) => [k, waits.get(k) ?? now]));
  };
  // screen: all -> team -> task. project is the picked team on the first and the open one on the others.
  let data = null, error = "", project = args[0], selected, screen = project ? "team" : "all";
  const all = () => {
    const now = Date.now(), since = (n, w) => waits.get(keyOf(n, w));
    return overview(data.teams.map((d) => judge(d.status, d.sessions, { now, workers: d.workers, since })),
      { unrouted: data.unrouted, intake: sessionOf("intake", data.sessions, since), now });
  };
  const time = () => new Date().toLocaleTimeString("ja-JP", { hour12: false });
  const lines = (a, size) => (screen === "all" ? drawAll(a, { ...size, picked: project, error })
    : draw(a.teams.find((v) => v.project === project), { ...size, selected, open: screen === "task", error }));

  try { data = await read(); } catch (e) { die(e.message); }
  if (!data.teams.length) die("no projects");
  if (project && !data.teams.some((d) => d.status.project === project)) die(`unknown project ${project}. Known: ${data.teams.map((d) => d.status.project).join(", ")}`);
  if (once) {
    const cols = process.stdout.columns ?? 100;
    process.stdout.write(`${lines(all(), { cols, clock: time() }).map((l) => paint(l, cols, color)).join("\n")}\n`);
    return;
  }
  noteWaits(Date.now());

  const render = () => {
    const a = all(), { columns: cols, rows } = process.stdout;
    if (!a.teams.some((v) => v.project === project)) { project = a.teams[0].project; screen = "all"; }
    const { tasks } = a.teams.find((v) => v.project === project);
    if (!tasks.some((t) => t.id === selected)) { selected = tasks[0]?.id; if (screen === "task") screen = "team"; }
    process.stdout.write(`\x1b[H${lines(a, { cols, rows, clock: `${time()}  ${EVERY / 1000}秒ごと` }).map((l) => `${paint(l, cols, color)}\x1b[K`).join("\r\n")}\x1b[J`);
  };
  // One load at a time. A failed one keeps the last screen and says so.
  let loading = false;
  const load = async () => {
    if (loading) return;
    loading = true;
    try {
      const got = await read();
      if (!got.teams.length) throw new Error("案件がない");
      data = got; error = "";
      noteWaits(Date.now());
    } catch (e) { error = `更新できない（前の表示のまま）: ${e.message}`; } finally { loading = false; }
    render();
  };

  const restore = () => { try { process.stdin.setRawMode(false); } catch { /* the terminal is gone */ } process.stdout.write("\x1b[?25h\x1b[?1049l"); };
  const quit = (code = 0) => { restore(); process.exit(code); };
  process.on("SIGTERM", () => quit(143));
  process.on("SIGHUP", () => quit(129));
  process.on("uncaughtException", (e) => { restore(); process.stderr.write(`team-board: ${e.stack}\n`); process.exit(1); });
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  process.stdout.on("resize", render);
  const step = (list, current, by) => list[list.indexOf(current) + by] ?? current;
  const move = (by) => {
    const { teams } = all();
    if (screen === "all") project = step(teams.map((v) => v.project), project, by);
    else selected = step(teams.find((v) => v.project === project).tasks.map((t) => t.id), selected, by);
  };
  process.stdin.on("data", (chunk) => {
    // Several keys may arrive in one chunk.
    for (const key of chunk.match(/\x1b[[O][A-D]|[\s\S]/g) ?? []) {
      if (key === "q" || key === "\x03") quit();
      else if (key === "r") load();
      else if (key === "p" && screen !== "all") {
        const names = all().teams.map((v) => v.project);
        project = names[(names.indexOf(project) + 1) % names.length]; selected = undefined; screen = "team";
      } else if (/^\x1b[[O]A$|^k$/.test(key)) move(-1);
      else if (/^\x1b[[O]B$|^j$/.test(key)) move(1);
      else if (key === "\r") {
        if (screen === "all") { selected = undefined; screen = "team"; } else if (selected !== undefined) screen = "task";
      } else if (key === "\x1b") screen = screen === "task" ? "team" : "all";
      render();
    }
  });
  render();
  setInterval(load, EVERY);
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
