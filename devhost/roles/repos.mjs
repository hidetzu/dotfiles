// The repository list of a work directory. The one place that reads it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
