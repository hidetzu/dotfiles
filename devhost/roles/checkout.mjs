#!/usr/bin/env node
// Get one repository of the work directory into a clone that only one session uses.
//
//   node checkout.mjs <work-dir> <owner> <repository> [--branch NAME | --ref COMMIT]
//
// The clone is <work-dir>/.roles/<owner>/<repository>. Its path is the only thing printed on stdout.
//   (no option)  detached at the latest default branch
//   --branch     on that branch: kept if it is checked out, else from origin's branch, else new from the default
//   --ref        detached at that commit
// A clone with uncommitted changes is never switched.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readRepos, UNSAFE } from "./repos.mjs";

const die = (why) => { process.stderr.write(`checkout: ${why}\n`); process.exit(1); };
const usage = "usage: node checkout.mjs <work-dir> <owner> <repository> [--branch NAME | --ref COMMIT]";
const [dir, owner, repository, flag, value, ...extra] = process.argv.slice(2);
if (!repository || extra.length || (flag && (!["--branch", "--ref"].includes(flag) || !value || value.startsWith("-")))) die(usage);
if (owner.startsWith(".") || owner.search(UNSAFE) >= 0) die("the owner takes letters, digits, _ . and - only");

let repos;
try { ({ repos } = readRepos(resolve(dir))); } catch (e) { die(e.message); }
const repo = repos.find((r) => r.name === repository)
  ?? die(`${repository} is not listed. Listed: ${repos.map((r) => r.name).join(", ")}`);

const run = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const fail = (args, e) => die(`git ${args.join(" ")} failed: ${String(e.stderr ?? e.message).trim()}`);
const git = (...args) => { try { return run(args); } catch (e) { return fail(args, e); } };
const has = (ref) => { try { run(["-C", to, "rev-parse", "--verify", "--quiet", ref]); return true; } catch { return false; } };

const state = join(resolve(dir), ".roles");
mkdirSync(join(state, owner), { recursive: true });
writeFileSync(join(state, ".gitignore"), "*\n");
const to = join(state, owner, repo.name);
if (!existsSync(to)) git("clone", "--quiet", "--", repo.url, to);
else {
  if (git("-C", to, "remote", "get-url", "origin") !== repo.url) die(`${to} is a clone of another URL. Look at it first`);
  git("-C", to, "fetch", "--quiet", "--prune", "origin");
}

const current = git("-C", to, "branch", "--show-current");
if (!(flag === "--branch" && current === value)) {
  if (git("-C", to, "status", "--porcelain") !== "") die(`${to} has changes. Look at them first`);
  git("-C", to, "remote", "set-head", "origin", "--auto");
  if (flag === "--ref") git("-C", to, "switch", "--quiet", "--detach", value);
  else if (!flag) git("-C", to, "switch", "--quiet", "--detach", "origin/HEAD");
  else if (has(`refs/heads/${value}`)) git("-C", to, "switch", "--quiet", value);
  else if (has(`refs/remotes/origin/${value}`)) git("-C", to, "switch", "--quiet", "--track", `origin/${value}`);
  else git("-C", to, "switch", "--quiet", "--no-track", "-c", value, "origin/HEAD");
}
console.log(to);
