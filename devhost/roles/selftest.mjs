#!/usr/bin/env node
// Needs only node and git, so it runs on Windows too. Starts no claude or codex.
//   node devhost/roles/selftest.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  const run = (file, ...args) => spawnSync(process.execPath, [script(file), ...args], { cwd: work, encoding: "utf8" });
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
  assert.match(run("start-role.mjs", "intake", "--model", "opus", "--remote", "--dry-run").stdout, /"--model" "opus" "--remote-control" "intake"/);
  assert.match(run("start-role.mjs", "intake", "codex", "--dry-run").stderr, /need claude/);
  assert.match(run("start-role.mjs", "intake", "--project", "x", "--dry-run").stderr, /no project/);
  assert.match(run("start-role.mjs", "pm", "--model", "opus", "--dry-run").stderr, /intake role/);
  assert.ok(!existsSync(join(work, ".roles")));
  ok("the list is read and a dry run writes nothing");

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
