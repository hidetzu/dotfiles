#!/usr/bin/env node
// Start one resident role session in this terminal. Open one tab or pane per role.
//
//   node ~/.claude/roles/start-role.mjs <pm|dispatcher|reviewer> [claude|codex] [--project NAME] [--remote] [--dry-run]
//   node ~/.claude/roles/start-role.mjs intake [--model NAME] [--remote] [--dry-run]
//
// intake is the one session the owner talks to (from the phone, through Remote Control). It belongs to no project,
// runs on a lighter model (sonnet unless --model says otherwise), and only queues what the owner says, through inbox.mjs.
// --remote starts the session with Remote Control on, named after the session. Not yet tried against a real claude.
//
// The other roles: run it in the work directory, a folder whose AGENTS.md lists repository URLs.
// It needs no git repository. Each session starts there and gets its code with checkout.mjs.
// --project names the sessions, for two work directories with the same name. It is kept in
// .roles/project, so it is given once. Without it the directory name is used.
// What each role does is owned by roles.md next to this script. The first prompt only points there.
//
// What a role may do without asking is a Claude Code settings file the owner writes, outside every repository:
//   <home>/projects/<project>/<role>.settings.json   (pm, dispatcher, reviewer)
//   <home>/intake.settings.json                      (intake)
// <home> is $INBOX_HOME, else ($CLAUDE_CONFIG_DIR or ~/.claude)/roles, the same as inbox.mjs.
// It is passed with --settings, so it holds for that session and its subagents (both seen to hold with
// Claude Code 2.1.353, 2026-12-19). Its deny rules win over any allow.
// Only a file that is not there at all (ENOENT) counts as absent: the session then starts with nothing approved
// in advance. Anything else stops the start, because starting without its deny rules is the unsafe way to fail:
// a file that cannot be read (no permission, a link to nothing) and a file that is not a JSON object.
// The contents are not checked yet: {} passes and denies nothing.
// codex reads none of it, neither the allow nor the deny rules.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inboxCommand, ledgerInstalled, sessionEntry } from "./ledger.mjs";
import { projectName, readRepos, UNSAFE } from "./repos.mjs";

const die = (why) => { process.stderr.write(`start-role: ${why}\n`); process.exit(1); };
const argv = process.argv.slice(2);
const usage = "usage: node start-role.mjs <pm|dispatcher|reviewer> [claude|codex] [--project NAME] [--remote] [--dry-run]\n"
  + "       node start-role.mjs intake [--model NAME] [--remote] [--dry-run]";
const dry = argv.includes("--dry-run");
const remote = argv.includes("--remote");
const rest = argv.filter((a) => a !== "--dry-run" && a !== "--remote");
const take = (flag) => {
  const at = rest.indexOf(flag);
  if (at < 0) return "";
  const [, value] = rest.splice(at, 2);
  return value && !value.startsWith("--") ? value : die(usage);
};
const given = take("--project");
const model = take("--model");
const [role, engine = "claude", ...extra] = rest;
if (!["pm", "dispatcher", "reviewer", "intake"].includes(role) || !["claude", "codex"].includes(engine) || extra.length) {
  die(usage);
}
if ((role === "intake" || remote || model) && engine !== "claude") die("--remote, --model and the intake role need claude");
if (model && role !== "intake") die("--model is for the intake role");
if (role === "intake" && given) die("the intake role belongs to no project, so it takes no --project");

const work = process.cwd();
const here = dirname(fileURLToPath(import.meta.url));
const slash = (path) => path.replaceAll("\\", "/");
const withRemote = (name) => (remote ? ["--remote-control", name] : []);
const home = process.env.INBOX_HOME ?? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "roles");
const note = (line) => process.stderr.write(`start-role: ${line}\n`);
// The settings file for one session, as --settings arguments. Checked before anything is written or started.
const settingsFor = (file) => {
  try { lstatSync(file); } catch (e) {
    if (e.code !== "ENOENT") die(`cannot look at ${slash(file)} (${e.code}). Fix it first`);
    note(`no settings at ${slash(file)}, so nothing is approved in advance`);
    return [];
  }
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) { die(`cannot read ${slash(file)} (${e.code}). Fix it first`); }
  if (engine !== "claude") {
    note(`${engine} does not read ${slash(file)}: neither its allow nor its deny rules hold for this session`);
    return [];
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) { die(`${slash(file)} is not JSON (${e.message}). Fix it first`); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) die(`${slash(file)} is not a JSON object. Fix it first`);
  if (/["%]/.test(slash(file))) die("the settings path holds a quote or a percent sign");
  return ["--settings", slash(file)];
};

// What a session is told to run for `inbox`: the ledger's wrapper once installed, else inbox.mjs with node.
const queueTool = () => {
  if (ledgerInstalled()) {
    const entry = sessionEntry();
    if (!existsSync(entry)) die(`${entry} is missing: the ledger was installed before it had one. Run setup-arch.sh --apply again`);
    return `the command \`${entry}\` (the ledger; give it the inbox arguments, and never type sudo yourself)`;
  }
  return `${slash(inboxCommand(here)[1])}; run it with node`;
};
// A settings file copied before the entry existed does not allow it: the session would then be asked every time.
// Told at the start, so the owner sees the missing line instead of a stream of prompts.
const entryAllowed = (file) => {
  if (!ledgerInstalled() || engine !== "claude") return;
  const rule = `Bash(${sessionEntry()}:*)`;
  let allow = [];
  try { allow = JSON.parse(readFileSync(file, "utf8")).permissions?.allow ?? []; } catch { /* absent or checked by settingsFor */ }
  if (!allow.includes(rule)) note(`${slash(file)} does not allow ${rule}, so each inbox call will ask. Add it to allow`);
};
// The templates deny scheduling an auto-merge, which would merge before CI ends. A copy made before they did lacks it.
// Told, not refused: the copy is the owner's, and the rule against --auto still holds in roles.md.
const AUTO = ["Bash(gh pr merge --auto*)", "Bash(gh pr merge * --auto*)"];
const autoDenied = (file) => {
  if (engine !== "claude") return;
  let deny;
  try { deny = JSON.parse(readFileSync(file, "utf8")).permissions?.deny ?? []; } catch { return; /* absent or checked by settingsFor */ }
  // A copy that denies every gh pr merge (dispatcher, reviewer, intake) already stops --auto.
  if (deny.includes("Bash(gh pr merge*)")) return;
  const missing = AUTO.filter((rule) => !deny.includes(rule));
  if (missing.length) note(`${slash(file)} does not deny ${missing.join(" and ")}: it was copied before the templates did. Add them to deny`);
};

if (role === "intake") {
  const rules = slash(join(here, "roles.md"));
  const inbox = queueTool();
  if (!existsSync(rules)) die(`${rules} is missing. Run make deploy again`);
  if (/["%]/.test(rules + inbox)) die("a path holds a quote or a percent sign");
  const prompt = `You are the intake session, named intake. Read the file ${rules} and act only as that role (its intake section). `
    + `The request queue tool is ${inbox}. Run its projects command to see the projects. Then wait for the owner.`;
  const args = ["-n", "intake", "--model", model || "sonnet", ...withRemote("intake"),
    ...settingsFor(join(home, "intake.settings.json")), prompt];
  entryAllowed(join(home, "intake.settings.json"));
  autoDenied(join(home, "intake.settings.json"));
  if (dry) {
    console.log(`directory: ${work} (the intake session belongs to no project)`);
    console.log(`command:   claude ${args.map((a) => JSON.stringify(a)).join(" ")}`);
    process.exit(0);
  }
  const intakeEnv = { ...process.env };
  for (const key of ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_PROJECT_DIR"]) delete intakeEnv[key];
  const intakeOptions = { cwd: work, env: intakeEnv, stdio: "inherit" };
  const started = process.platform === "win32"
    ? spawnSync(["claude", ...args.map((a) => `"${a}"`)].join(" "), { ...intakeOptions, shell: true })
    : spawnSync("claude", args, intakeOptions);
  if (started.error) die(`could not start claude: ${started.error.message}`);
  process.exit(started.status ?? 1);
}

let list;
try { list = readRepos(work); } catch (e) { die(e.message); }
if (given && given.search(UNSAFE) >= 0) die("--project takes letters, digits, _ . and - only");
const state = join(work, ".roles");
const stored = join(state, "project");
const project = projectName(work, given);
const name = `${project}-${role}`;

// On Windows this goes through cmd.exe, so nothing in it may close the quotes or expand a variable.
const rules = slash(join(here, "roles.md"));
const checkout = slash(join(here, "checkout.mjs"));
const listed = slash(join(work, list.file));
if (!existsSync(rules)) die(`${rules} is missing. Run make deploy again`);
if (/["%]/.test(rules + listed + project)) die("a path or the project name holds a quote or a percent sign");
const peers = `The other sessions are named ${project}-pm, ${project}-dispatcher and ${project}-reviewer.`;
const prompt = `You are the ${role} session, named ${name}. Read the file ${rules} and act only as that role. ${peers} `
  + (existsSync(join(work, "AGENTS.md")) ? `Also read and follow ${slash(join(work, "AGENTS.md"))}. ` : "")
  + `The work directory is ${slash(work)}, its repositories are listed in ${listed}, and the checkout script is ${checkout}. `
  + (role === "reviewer"
    ? "Wait until you are asked to review a PR."
    : "Read your handoff state if there is one, report the current state in three lines, then wait."
      + (role === "pm" ? ` The request queue tool is ${queueTool()}; follow the queue section of roles.md.` : ""));

if (project.startsWith(".")) die("the project name may not start with a dot. Give another with --project");
const settings = settingsFor(join(home, "projects", project, `${role}.settings.json`));
if (role === "pm") entryAllowed(join(home, "projects", project, `${role}.settings.json`));
autoDenied(join(home, "projects", project, `${role}.settings.json`));
const args = engine === "claude" ? ["-n", name, ...withRemote(name), ...settings, prompt]
  : role === "reviewer" ? ["--sandbox", "read-only", prompt]
  : [prompt];

if (dry) {
  console.log(`directory: ${work} (repositories: ${list.repos.map((r) => r.name).join(", ")})`);
  console.log(`command:   ${engine} ${args.map((a) => JSON.stringify(a)).join(" ")}`);
  process.exit(0);
}

mkdirSync(join(state, role), { recursive: true });
writeFileSync(join(state, ".gitignore"), "*\n");
if (given) writeFileSync(stored, `${given}\n`);

// Started from inside a Claude Code session, the new one would otherwise count as its child.
const env = { ...process.env };
for (const key of ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_PROJECT_DIR"]) delete env[key];

const options = { cwd: work, env, stdio: "inherit" };
// Windows installs may be .cmd shims, which Node only runs through a shell.
const run = process.platform === "win32"
  ? spawnSync([engine, ...args.map((a) => `"${a}"`)].join(" "), { ...options, shell: true })
  : spawnSync(engine, args, options);
if (run.error) die(`could not start ${engine}: ${run.error.message}`);
process.exit(run.status ?? 1);
