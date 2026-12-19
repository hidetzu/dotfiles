#!/usr/bin/env node
// Start the role sessions of one work directory together, one WezTerm tab each. Run it in the work directory.
//
//   node ~/.claude/roles/start-roles.mjs [--project NAME] [--intake] [--remote] [--dry-run]
//
// It opens tabs for pm, dispatcher and reviewer (and intake with --intake), each running start-role.mjs, and names
// each tab after its session (<project>-<role>, intake). It only opens tabs: what each session is and may do is
// start-role.mjs's, and nothing here changes it.
// - Every role is first run through start-role.mjs --dry-run. If any is refused, no tab is opened.
// - A role whose tab (by that name) is already open is not started again: two sessions of one role would both work
//   the queue.
// - The tabs come from the WezTerm mux, so they do not inherit this shell's environment. PATH is passed on (claude and
//   node are found the same way), and CLAUDE_CONFIG_DIR when set. Nothing else: slack-watch, which needs
//   SLACK_USER_TOKEN, is not started here.
// - The tab closes when its session ends.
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

// Every role is checked first, so a refusal opens nothing. The session name is read from what start-role would run.
const names = {};
for (const role of roles) {
  const r = spawnSync(process.execPath, [startRole, ...argsFor(role), "--dry-run"], { cwd: work, encoding: "utf8" });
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
const listed = wezterm("list", "--format", "json");
if (listed.error || listed.status !== 0) die(`wezterm cli list failed: ${listed.error?.message ?? listed.stderr.trim()}`);
let open;
try { open = new Set(JSON.parse(listed.stdout).map((p) => p.tab_title)); } catch (e) { die(`wezterm cli list gave no JSON: ${e.message}`); }

const env = ["PATH", "CLAUDE_CONFIG_DIR"].filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]}`);
let failed = false;
for (const role of roles) {
  const name = names[role];
  if (open.has(name)) { console.log(`${name}: a tab of that name is open already, so it is not started again`); continue; }
  const command = ["/usr/bin/env", ...env, process.execPath, startRole, ...argsFor(role)];
  if (dry) { console.log(`${name}: wezterm cli spawn --cwd ${work} -- ${command.join(" ")}`); continue; }
  const spawned = wezterm("spawn", "--cwd", work, "--", ...command);
  const pane = spawned.stdout?.trim();
  if (spawned.error || spawned.status !== 0 || !/^\d+$/.test(pane ?? "")) {
    process.stderr.write(`start-roles: ${name} was not started: ${spawned.error?.message ?? spawned.stderr.trim()}\n`);
    failed = true;
    continue;
  }
  const titled = wezterm("set-tab-title", "--pane-id", pane, name);
  console.log(`${name}: started in pane ${pane}${titled.status === 0 ? "" : " (the tab could not be named, so a second run will not see it)"}`);
}
process.exit(failed ? 1 : 0);
