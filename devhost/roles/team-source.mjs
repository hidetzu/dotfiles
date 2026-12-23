// What the board shows, read from its three places: the ledger (`inbox status`), `claude agents --json --all`, and the
// records Claude Code keeps of the dispatcher's subagents. Reads only. The ledger must answer; the other two may fail,
// and then their part is null, which the board shows as unknown.
import { execFile } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inboxCommand } from "./ledger.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const TIMEOUT = 15_000;
// A worker that was cut off leaves no end mark. After this long without a move it is not counted any more.
const GONE_MS = 6 * 3_600_000;
const TAIL = 256 * 1024;

const run = ([command, ...args]) => new Promise((resolve, reject) => {
  execFile(command, args, { encoding: "utf8", timeout: TIMEOUT, maxBuffer: 32 * 1024 * 1024 }, (e, stdout, stderr) =>
    (e ? reject(new Error(e.killed ? `${TIMEOUT / 1000} 秒で返らなかった` : (stderr.trim().split("\n").at(-1) || e.message))) : resolve(stdout)));
});

const readStatus = async () => {
  let out;
  try { out = await run([...inboxCommand(here), "status", "--json"]); } catch (e) {
    if (/usage: inbox </.test(e.message)) throw new Error("台帳の inbox に status がない。setup-arch.sh で入れ直す（docs/roles-ledger.md）");
    throw e;
  }
  const got = JSON.parse(out);
  if (!Array.isArray(got?.projects)) throw new Error("inbox status の形が違う");
  return got;
};

const readSessions = async () => {
  try {
    const got = JSON.parse(await run(["claude", "agents", "--json", "--all"]));
    return Array.isArray(got) ? got : null;
  } catch { return null; }
};

// This layout is Claude Code's own and is not documented (seen in 2.1.355): <config>/projects/<work directory with
// every other character as ->/<session>/subagents/agent-*.{meta.json,jsonl}. meta's "finished" stays true when a
// worker is resumed, so the end is read from its record instead: the last thing a finished one did was hand its
// result back. Only the tool's name is looked at, never what was said.
const ended = (file) => {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, TAIL));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    for (const line of buf.toString("utf8").split("\n").reverse()) {
      let d;
      try { d = JSON.parse(line); } catch { continue; } // the first line of the tail is cut, the last may be half written
      if (d?.type !== "assistant" || !Array.isArray(d.message?.content)) continue;
      const tool = d.message.content.filter((c) => c.type === "tool_use").at(-1);
      return tool ? tool.name === "SubagentHandback" : d.message.stop_reason === "end_turn";
    }
    return false;
  } finally { closeSync(fd); }
};
const seen = new Map(); // file -> {stamp, finished}: a record that did not change is not read again
export const readWorkers = (session, now = Date.now(), config = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")) => {
  if (!session?.sessionId || !session.cwd) return null;
  const project = join(config, "projects", session.cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  if (!existsSync(project)) return null;
  const dir = join(project, session.sessionId, "subagents");
  if (!existsSync(dir)) return []; // it has started none yet
  try {
    return readdirSync(dir).filter((f) => f.endsWith(".meta.json")).flatMap((f) => {
      const file = join(dir, f.replace(/\.meta\.json$/, ".jsonl"));
      if (!existsSync(file)) return [];
      const fd = openSync(file, "r");
      let stat;
      try { stat = fstatSync(fd); } finally { closeSync(fd); }
      if (now - stat.mtimeMs > GONE_MS) return [];
      const stamp = `${stat.mtimeMs} ${stat.size}`;
      if (seen.get(file)?.stamp !== stamp) seen.set(file, { stamp, finished: ended(file) });
      const meta = JSON.parse(readFileSync(join(dir, f), "utf8"));
      return [{ name: String(meta.description ?? f), finished: seen.get(file).finished, moved_at: stat.mtimeMs }];
    });
  } catch { return null; }
};

export const load = async () => {
  const [ledger, sessions] = await Promise.all([readStatus(), readSessions()]);
  return {
    unrouted: ledger.unrouted ?? [],
    sessions,
    teams: ledger.projects.map((status) => ({ status, sessions,
      workers: readWorkers(sessions?.find((s) => s.name === `${status.project}-dispatcher` && s.pid)) })),
  };
};
