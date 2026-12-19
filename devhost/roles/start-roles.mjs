#!/usr/bin/env node
// Start the role sessions of one work directory together, one WezTerm tab each. Run it in the work directory.
//
//   node ~/.claude/roles/start-roles.mjs [--project NAME] [--intake] [--remote] [--dry-run]
//
// It opens one tab for the team, pm on the left, dispatcher top right and reviewer bottom right, each pane running
// start-role.mjs, and names the tab after the project; with --intake, intake gets a tab of its own. It only opens tabs: what each session is and may do is
// start-role.mjs's, and nothing here changes it.
// - Every role is first run through start-role.mjs --dry-run. If any is refused, no tab is opened.
// - A role is not started again when a tab or pane shows its name, or a claude named after it runs (ps). Roles that
//   run already are left where they are; the ones started go into a new tab together.
// - Each tab runs under env -i with a fixed list (KEEP below) taken from this shell, so neither the mux server's
//   environment nor anything else of this shell (SLACK_USER_TOKEN, say) reaches a role. slack-watch is not started here.
// - A pane closes when its session ends. One that closed within a moment of starting is reported as a failure.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const die = (why) => { process.stderr.write(`start-roles: ${why}\n`); process.exit(1); };
const usage = "usage: node start-roles.mjs [--project NAME] [--intake] [--remote] [--dry-run]";
const argv = process.argv.slice(2);
const flag = (name) => { const at = argv.indexOf(name); if (at < 0) return false; argv.splice(at, 1); return true; };
const dry = flag("--dry-run"), remote = flag("--remote"), intake = flag("--intake");
let project = "";
{
  const at = argv.indexOf("--project");
  if (at >= 0) {
    project = argv[at + 1] ?? "";
    if (!project || project.startsWith("--")) die(usage);
    argv.splice(at, 2);
  }
}
if (argv.length) die(usage);

const here = dirname(fileURLToPath(import.meta.url));
const startRole = join(here, "start-role.mjs");
const work = process.cwd();
const roles = ["pm", "dispatcher", "reviewer", ...(intake ? ["intake"] : [])];
const argsFor = (role) => [role, ...(role !== "intake" && project ? ["--project", project] : []), ...(remote ? ["--remote"] : [])];

// What a tab gets: env -i and these, so nothing else of the mux server's environment (a token, say) reaches a role.
// The check below runs with the same, so it checks what the tab will run.
const KEEP = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TERM", "COLORTERM", "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME", "SSH_AUTH_SOCK", "CLAUDE_CONFIG_DIR"];
const kept = Object.fromEntries(KEEP.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));

// Every role is checked first, so a refusal opens nothing. The session name is read from what start-role would run.
const names = {};
for (const role of roles) {
  const r = spawnSync(process.execPath, [startRole, ...argsFor(role), "--dry-run"], { cwd: work, encoding: "utf8", env: kept });
  if (r.status !== 0) die(`start-role refused ${role}, so no tab was opened:\n${(r.stderr || r.stdout).trim()}`);
  const named = /"-n" "([^"]+)"/.exec(r.stdout);
  if (!named) die(`could not read the session name of ${role} from start-role --dry-run`);
  names[role] = named[1];
}

const wezterm = (...args) => spawnSync("wezterm", ["cli", ...args], { encoding: "utf8" });
if (!process.env.WEZTERM_UNIX_SOCKET && !process.env.WEZTERM_PANE) {
  die("this terminal is not WezTerm, so tabs cannot be opened from here. Open one tab per role and run:\n"
    + roles.map((role) => `  node ${startRole} ${argsFor(role).join(" ")}`).join("\n"));
}
const panes = () => {
  const listed = wezterm("list", "--format", "json");
  if (listed.error || listed.status !== 0) die(`wezterm cli list failed: ${listed.error?.message ?? listed.stderr.trim()}`);
  try { return JSON.parse(listed.stdout); } catch (e) { return die(`wezterm cli list gave no JSON: ${e.message}`); }
};
// A session already running is not started again: its tab or pane carries its name (start-roles names an intake tab
// after it; claude titles its pane "<mark> <name>"), and its claude carries -n <name> in the process list.
const shown = panes();
const onScreen = (name) => shown.some((p) => p.tab_title === name || p.title === name || p.title?.endsWith(` ${name}`));
// A session started some other way (by hand, in another terminal) may show neither, so the process list is looked at
// as well. A process list that cannot be read stops it.
// START_ROLES_PS names another command to list them (the self-test, so the owner's own intake does not decide its
// outcome). It loosens nothing a caller could not do anyway by running start-role.mjs directly.
const ps = spawnSync(process.env.START_ROLES_PS || "ps", ["-eo", "args="], { encoding: "utf8" });
if (ps.error || ps.status !== 0) die(`could not list processes (ps: ${ps.error?.message ?? ps.stderr.trim()}), so a running session would not be seen`);
const running = (name) => ps.stdout.split("\n").some((line) => /(^|\/|\s)claude\s/.test(line)
  && (line.includes(` -n ${name} `) || line.endsWith(` -n ${name}`)));

const env = Object.entries(kept).map(([k, v]) => `${k}=${v}`);
let failed = false;
const started = [];
// Where each role goes. The team shares one tab: pm on the left, dispatcher top right, reviewer bottom right
// (the owner's layout, 2026-12-19). intake keeps a tab of its own.
const panesOf = {};
const placeOf = (role) => {
  if (role === "intake") return { how: ["spawn"], title: "intake" };
  const team = ["pm", "dispatcher", "reviewer"].filter((r) => panesOf[r] !== undefined);
  if (!team.length) return { how: ["spawn"], title: project || names.pm.replace(/-pm$/, "") };
  const base = panesOf[team[0]];
  if (role === "reviewer" && panesOf.dispatcher !== undefined) return { how: ["split-pane", "--pane-id", panesOf.dispatcher, "--bottom", "--percent", "50"] };
  return { how: ["split-pane", "--pane-id", base, "--right", "--percent", "50"] };
};
const skipped = [];
for (const role of roles) {
  const name = names[role];
  if (onScreen(name)) { console.log(`${name}: a tab or pane of that name is open already, so it is not started again`); skipped.push(role); continue; }
  if (running(name)) { console.log(`${name}: a claude named ${name} is running already, so it is not started again`); skipped.push(role); continue; }
  const command = ["/usr/bin/env", "-i", ...env, process.execPath, startRole, ...argsFor(role)];
  const { how, title } = placeOf(role);
  if (dry) {
    console.log(`${name}: wezterm cli ${how.join(" ")} --cwd ${work} -- ${command.join(" ")}`);
    if (role !== "intake") panesOf[role] = `<${role}>`;
    continue;
  }
  const spawned = wezterm(...how, "--cwd", work, "--", ...command);
  const pane = spawned.stdout?.trim();
  if (spawned.error || spawned.status !== 0 || !/^\d+$/.test(pane ?? "")) {
    process.stderr.write(`start-roles: ${name} was not started: ${spawned.error?.message ?? (spawned.stderr.trim() || `pane id ${JSON.stringify(pane)}`)}\n`);
    failed = true;
    continue;
  }
  if (role !== "intake") panesOf[role] = pane;
  if (title) {
    const titled = wezterm("set-tab-title", "--pane-id", pane, title);
    if (titled.error || titled.status !== 0) process.stderr.write(`start-roles: the tab of ${name} could not be named ${title}\n`);
  }
  started.push({ name, pane: Number(pane) });
}
const teamSkipped = skipped.filter((r) => r !== "intake");
if (teamSkipped.length && Object.keys(panesOf).length) {
  console.log(`${teamSkipped.map((r) => names[r]).join(", ")} run elsewhere, so the new tab holds only ${Object.keys(panesOf).map((r) => names[r]).join(", ")}`);
}
// A tab whose session fails at once (claude not found, not logged in) closes with its message. Looked for again
// after a moment, so that is reported here instead of looking like a start.
if (started.length) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.START_ROLES_SETTLE_MS ?? 2000));
  const still = new Set(panes().map((p) => p.pane_id));
  for (const { name, pane } of started) {
    if (still.has(pane)) console.log(`${name}: started in pane ${pane}`);
    else { process.stderr.write(`start-roles: ${name}: the pane closed at once. Run node ${startRole} in a tab by hand to see why\n`); failed = true; }
  }
}
process.exit(failed ? 1 : 0);
