// The repository list of a work directory. The one place that reads it.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

// Letters and digits of any script, plus _ . -
export const UNSAFE = /[^\p{L}\p{M}\p{N}_.-]/gu;
const HEADING = /^##\s+(リポジトリ|Repositories)\s*$/;

const entries = (text) => {
  const found = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^##?\s/.test(line)) inside = HEADING.test(line);
    else if (inside && /^\s*[-*]\s/.test(line)) {
      const body = line.replace(/^\s*[-*]\s+/, "").trim();
      const named = /^([^\s:]+):\s+(\S+)$/.exec(body);
      const url = (named ? named[2] : body).replace(/^<|>$/g, "");
      const last = url.replace(/[/\\]+$/, "").split(/[/\\:]/).pop().replace(/\.git$/, "");
      const name = named ? named[1] : last;
      if (/\s/.test(url) || url.startsWith("-") || !name || name.startsWith(".") || name.search(UNSAFE) >= 0) {
        throw new Error(`cannot read this repository line: ${line.trim()}`);
      }
      if (found.some((r) => r.name === name)) throw new Error(`two repositories are named ${name}. Write "- name: URL"`);
      found.push({ name, url });
    }
  }
  return found;
};

// AGENTS.md is the home of the list. CLAUDE.md may both carry the list, but two lists must be the same.
export const readRepos = (dir) => {
  const lists = ["AGENTS.md", "CLAUDE.md"]
    .filter((file) => existsSync(join(dir, file)))
    .map((file) => ({ file, repos: entries(readFileSync(join(dir, file), "utf8")) }))
    .filter((list) => list.repos.length);
  if (!lists.length) throw new Error(`no repository list in ${dir}. Add "## リポジトリ" and "- URL" lines to AGENTS.md`);
  if (lists.some((list) => JSON.stringify(list.repos) !== JSON.stringify(lists[0].repos))) {
    throw new Error("AGENTS.md and CLAUDE.md list different repositories");
  }
  return lists[0];
};

// The name of a work directory: --project as saved in .roles/project, else the folder name.
// start-role.mjs and inbox.mjs must agree on it, so it is written once, here.
export const projectName = (work, given = "") => {
  const stored = join(work, ".roles", "project");
  const kept = existsSync(stored) ? readFileSync(stored, "utf8").trim() : "";
  return (given || kept || basename(work)).replace(UNSAFE, "-");
};

// What the ledger keeps of a work directory: written once by the owner (inbox register), so the ledger never reads
// the work directory itself, and a session that edits AGENTS.md does not change where rows go.
export const exportProject = (dir, given = "") => {
  const list = readRepos(dir);
  return { name: projectName(dir, given), dir, repos: list.repos, prefixes: readRouting(dir, list.file) };
};

// "## 振り分け" lists URL prefixes that send a message to this work directory (a spreadsheet, a project page).
const ROUTING = /^##\s+(振り分け|Routing)\s*$/;
export const readRouting = (dir, file) => {
  const found = [];
  let inside = false;
  for (const line of readFileSync(join(dir, file), "utf8").split(/\r?\n/)) {
    if (/^##?\s/.test(line)) inside = ROUTING.test(line);
    else if (inside && /^\s*[-*]\s/.test(line)) {
      const prefix = line.replace(/^\s*[-*]\s+/, "").trim().replace(/^<|>$/g, "");
      if (!/^https?:\/\/\S+$/.test(prefix)) throw new Error(`cannot read this routing line: ${line.trim()}`);
      found.push(prefix);
    }
  }
  return found;
};

// node repos.mjs export <work directory> [--project NAME]: the JSON inbox register reads. Run as the owner.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === "export") {
  const [dir, flag, name] = process.argv.slice(3);
  if (!dir) { process.stderr.write("usage: repos.mjs export <work directory> [--project NAME]\n"); process.exit(1); }
  try { console.log(JSON.stringify(exportProject(dir, flag === "--project" ? name : ""))); }
  catch (e) { process.stderr.write(`repos: ${e.message}\n`); process.exit(1); }
}
