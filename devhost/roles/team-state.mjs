// Where a team is stuck. Pure: it takes what the ledger and `claude agents` said and returns what the board shows.
// It reads nothing and draws nothing (team-board.mjs does), so the selftest can give it any situation.
//
//   status   {project, stop: {reason, at} | null, queue: [{id, state, title, created_at}],
//             owner: [{id, state, title, reason, created_at}],
//             tasks: [{id, title, state, assignee, next, updated_at, criteria: [{n, text, result}]}]}
//   sessions what `claude agents --json --all` printed, or null when it could not be read (then nobody is called absent)
//   workers  the dispatcher's subagents [{name, finished, moved_at}], or null when they could not be read
//   since    (name, waitingFor) -> ms when that wait was first seen, or undefined. claude does not say when it began
export const ROLES = ["pm", "dispatcher", "reviewer"];
export const STALE_MS = 30 * 60_000;

// Everything shown came from a session or from outside, and a terminal obeys what is printed on it.
// Control characters and the marks that reorder or hide text go; runs of space become one.
export const clean = (text) => String(text ?? "").replace(/\s+/g, " ")
  .replace(/[\p{Cc}\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu, "").trim();

// A task's state is free text, so only names listed here say who holds it. Anything else falls to the assignee,
// then to null (shown as unknown): a wrong name here would point the owner at the wrong role.
const HOLDER = {
  ready: "dispatcher", working: "dispatcher", "in-progress": "dispatcher", doing: "dispatcher", fix: "dispatcher",
  fixing: "dispatcher", "changes-requested": "dispatcher",
  review: "reviewer", "in-review": "reviewer", reviewing: "reviewer", "waiting-review": "reviewer", "ready-for-review": "reviewer",
  approved: "pm", merge: "pm", merging: "pm", "merge-ok": "pm", "waiting-merge": "pm", "ready-to-merge": "pm",
  owner: "owner", "waiting-owner": "owner",
};
export const holderOf = (task, project) => {
  if (Object.hasOwn(HOLDER, task.state)) return HOLDER[task.state];
  const who = clean(task.assignee);
  if (/^worker(-|$)/.test(who)) return "dispatcher"; // a worker is the dispatcher's subagent
  return [...ROLES, "owner"].find((r) => who === r || who === `${project}-${r}`) ?? null;
};

const WAITING = {
  "permission prompt": "許可の確認", "input needed": "質問への答え", "sandbox request": "サンドボックスの許可",
  "worker request": "ワーカーの依頼", "dialog open": "開いたままの画面",
};

// busy | waiting | idle | absent | unknown. A background session may have no process, and then only `state` speaks.
export const sessionOf = (name, sessions, since = () => undefined) => {
  if (!sessions) return { name, status: "unknown" };
  const mine = sessions.filter((s) => s.name === name)
    .map((s) => ({ ...s, status: s.status ?? { blocked: "waiting", working: "busy" }[s.state] }));
  // Two sessions of one name: the one that needs somebody is the one to show.
  const s = ["waiting", "busy", "idle"].map((x) => mine.find((m) => m.status === x)).find(Boolean);
  if (!s) return { name, status: mine.some((m) => m.pid) ? "unknown" : "absent" };
  if (s.status !== "waiting") return { name, status: s.status };
  return { name, status: "waiting", waitingFor: WAITING[s.waitingFor] ?? (clean(s.waitingFor) || "入力"), since: since(name, s.waitingFor) };
};

const MARK = "[answer-in-session]";
const ownerItem = (row, project) => {
  const reason = clean(row.reason).replace(/^escalated: /, "");
  const inSession = reason.startsWith(MARK);
  const named = ROLES.map((r) => `${project}-${r}`).find((n) => reason.includes(n));
  return { ref: `#${row.id}`, title: clean(row.title), at: row.created_at,
    where: inSession ? `${named ?? `${project}-pm`} の端末で答える` : row.state === "working" ? "intake が取り次ぎ中" : "intake で答える" };
};

export const judge = (status, sessions, { now, workers = null, since = () => undefined }) => {
  const { project } = status;
  const age = (at) => Math.max(0, now - at);
  const tasks = status.tasks.map((t) => ({ ...t, title: clean(t.title), state: clean(t.state), next: clean(t.next),
    holder: holderOf(t, project), idle: age(t.updated_at) })).sort((a, b) => b.idle - a.idle || a.id - b.id);
  const team = Object.fromEntries(ROLES.map((r) => [r, sessionOf(`${project}-${r}`, sessions, since)]));

  const held = (role) => tasks.filter((t) => t.holder === role).map((t) => ({ ref: `タスク ${t.id}`, title: t.title, at: t.updated_at }));
  const rows = (state) => status.queue.filter((r) => r.state === state).map((r) => ({ ref: `#${r.id}`, title: clean(r.title), at: r.created_at }));
  const items = {
    inbox: rows("new"),
    pm: [...rows("working"), ...held("pm")],
    dispatcher: held("dispatcher"),
    reviewer: held("reviewer"),
    owner: [...status.owner.map((r) => ownerItem(r, project)), ...held("owner")],
  };
  const flow = Object.fromEntries(Object.entries(items).map(([k, list]) => {
    const sorted = [...list].sort((a, b) => a.at - b.at);
    return [k, { items: sorted, count: list.length, longest: sorted.length ? age(sorted[0].at) : null }];
  }));

  const crew = workers && workers.filter((w) => !w.finished).map((w) => ({ name: clean(w.name), quiet: age(w.moved_at) })).sort((a, b) => b.quiet - a.quiet);
  // The dispatcher waits for its subagents with nothing to do itself, so it is not stuck while one of them moves.
  const carried = (role) => role === "dispatcher" && crew?.some((w) => w.quiet < STALE_MS);

  // An idle session with work that has not moved: it may have stopped without saying so.
  const stale = status.stop ? [] : tasks.filter((t) => t.idle >= STALE_MS && team[t.holder]?.status === "idle" && !carried(t.holder));
  for (const t of stale) t.stale = true;

  // In the order somebody has to act: nothing below a line can move until that line does.
  const found = [];
  if (status.stop) found.push({ kind: "stopped", ms: age(status.stop.at), text: "案件が停止中", items: [{ title: clean(status.stop.reason), where: "オーナーが resume する" }] });
  for (const r of ROLES) if (team[r].status === "absent") found.push({ kind: "absent", role: r, text: `${r} のセッションがいない`, count: flow[r].count, items: flow[r].items });
  for (const r of ROLES) {
    const s = team[r];
    if (s.status === "waiting") found.push({ kind: "waiting", role: r, what: s.waitingFor, text: `${r} が端末で${s.waitingFor}を待っている`, ms: s.since === undefined ? null : age(s.since), seen: true, items: [{ title: `${s.name} の端末を開いて答える` }] });
  }
  if (flow.owner.count) found.push({ kind: "owner", now, text: "オーナーの答え待ち", count: flow.owner.count, ms: flow.owner.longest, items: flow.owner.items });
  // The busiest place is the one with the most waiting in total, so three waiting an hour outweigh one waiting two.
  const NAMES = { inbox: "受付（pm がまだ取っていない）", pm: "pm の手元", dispatcher: "dispatcher の手元", reviewer: "reviewer のレビュー待ち" };
  const weight = (k) => flow[k].items.reduce((sum, i) => sum + age(i.at), 0);
  Object.keys(NAMES).filter((k) => flow[k].longest >= STALE_MS && team[k]?.status !== "absent").sort((a, b) => weight(b) - weight(a))
    .forEach((k) => found.push({ kind: "load", role: k, text: NAMES[k], count: flow[k].count, ms: flow[k].longest, items: flow[k].items }));

  const warnings = ROLES.flatMap((r) => {
    const mine = stale.filter((t) => t.holder === r);
    return mine.length ? [`${r} は手すきなのに、タスク ${mine.map((t) => t.id).join("、")} が最長 ${ago(mine[0].idle)} 動いていない`] : [];
  });
  if (!status.stop && team.pm.status === "idle" && flow.inbox.longest >= STALE_MS) warnings.push(`pm は手すきなのに、受付の依頼が ${ago(flow.inbox.longest)} 取られていない`);
  for (const w of crew ?? []) if (!status.stop && w.quiet >= STALE_MS) warnings.push(`ワーカー ${w.name} が ${ago(w.quiet)} 動いていない`);
  if (!sessions) warnings.push("セッションの状態を読めない（claude agents）。役がいるかどうかは分からない");
  return { project, team, flow, tasks, crew, found, warnings };
};

// Several teams at once: the ones that wait for the owner first, longest wait first. A stopped project comes late,
// because the owner stopped it; within one team it comes first, because nothing else there can move.
// intake (sessionOf("intake", ...)) belongs to no team, so its own wait is told here: while it waits, no answer passes.
const URGENT = ["waiting", "owner", "absent", "load", "stopped"];
export const overview = (views, { unrouted = [], intake = { name: "intake", status: "unknown" }, now = 0 } = {}) => {
  const rank = (v) => { const i = URGENT.indexOf(v.found[0]?.kind); return i < 0 ? URGENT.length : i; };
  const teams = [...views].sort((a, b) => rank(a) - rank(b) || (b.found[0]?.ms ?? 0) - (a.found[0]?.ms ?? 0) || a.project.localeCompare(b.project));
  // Everything only the owner can answer, over all teams, in one list.
  const asks = teams.flatMap((v) => v.found.flatMap((f) => (f.kind === "waiting"
    ? [{ project: v.project, title: f.what, where: `${v.project}-${f.role} の端末で答える`, ms: f.ms, now: true }]
    : f.kind === "owner" ? f.items.map((i) => ({ project: v.project, title: `${i.ref} ${i.title}`, where: i.where ?? `${v.project}-pm に聞く`, ms: f.now - i.at })) : [])))
    .concat(unrouted.map((r) => ({ project: "行き先なし", title: `#${r.id} ${clean(r.title)}`, where: "intake で渡す先を決める", ms: now - r.created_at })))
    .concat(intake.status === "waiting" ? [{ project: "intake", title: intake.waitingFor, where: "intake の端末で答える", ms: intake.since === undefined ? null : Math.max(0, now - intake.since), now: true }] : [])
    .sort((a, b) => Number(Boolean(b.now)) - Number(Boolean(a.now)) || (b.ms ?? 0) - (a.ms ?? 0));
  return { teams, asks, intake };
};

export const ago = (ms) => {
  const min = Math.floor(ms / 60_000), h = Math.floor(min / 60), d = Math.floor(h / 24);
  if (min < 1) return "1分未満";
  if (h < 1) return `${min}分`;
  return d < 1 ? `${h}時間${String(min % 60).padStart(2, "0")}分` : `${d}日${h % 24}時間`;
};
