#!/usr/bin/env node
// Watches Slack for messages addressed to me and queues them with `inbox add`. It routes nothing and judges nothing.
//
//   node slack-watch.mjs [--once] [--dry-run]
//
// Settings: <home>/config.json, key "slack": { "user": "<my Slack user id>", "intervalSeconds": 120, "listed": ["<user id>"] }.
// The token is read from SLACK_USER_TOKEN (a user token with search:read). It is never written anywhere.
// SLACK_API_BASE changes the API address. It exists so the selftest can talk to a local stand-in, never to Slack.
//
// Not confirmed against the real API: whether the `to:<@id>` modifier works there (it did through the connector).
// Slack documents search.messages as a legacy method, and says that when several matches are close together
// only one is returned. A burst of mentions can therefore lose some. That is Slack's behaviour, not caught here.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inboxCommand } from "./ledger.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const home = process.env.INBOX_HOME ?? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "roles");
const fail = (why) => { process.stderr.write(`slack-watch: ${why}\n`); process.exit(1); };
const argv = process.argv.slice(2);
const once = argv.includes("--once");
const dry = argv.includes("--dry-run");
if (argv.some((a) => !["--once", "--dry-run"].includes(a))) fail("usage: slack-watch.mjs [--once] [--dry-run]");

const configFile = join(home, "config.json");
if (!existsSync(configFile)) fail(`${configFile} is missing`);
let parsedConfig;
try { parsedConfig = JSON.parse(readFileSync(configFile, "utf8")); } catch (e) { fail(`${configFile}: ${e.message}`); }
const config = parsedConfig.slack ?? fail(`${configFile} needs a "slack" section`);
const me = config.user ?? fail('"slack.user" is missing');
const listed = new Set(config.listed ?? []);
const token = process.env.SLACK_USER_TOKEN || fail("SLACK_USER_TOKEN is not set");
const base = (process.env.SLACK_API_BASE ?? "https://slack.com/api").replace(/\/$/, "");
// The token goes to this address. Only Slack's own, or this machine (a stand-in for tests), may receive it.
{
  let url;
  try { url = new URL(base); } catch { fail("SLACK_API_BASE is not an address"); }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!(url.protocol === "https:" && url.hostname === "slack.com") && !loopback) {
    fail(`SLACK_API_BASE points at ${url.hostname}, which is neither slack.com nor this machine, so the token would leave it. Unset it`);
  }
}
const MARGIN_S = 3600;      // fetch again from an hour before the last message, so a late-indexed one is not lost
const MAX_PAGES = 50;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// inbox has no use for the token or the API address, so it does not get them.
const { SLACK_USER_TOKEN: _token, SLACK_API_BASE: _base, ...childEnv } = process.env;
const [inboxCmd, ...inboxArgs] = inboxCommand(here);
const inbox = (args, input) => spawnSync(inboxCmd, [...inboxArgs, ...args], { input, encoding: "utf8", env: childEnv });

// One API call. 429 waits for Retry-After and tries again, three times at most.
const call = async (params) => {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${base}/search.messages?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 429) {
      await sleep(Number(res.headers.get("retry-after") ?? 1) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let body;
    try { body = await res.json(); } catch { throw new Error("the answer is not JSON"); }
    if (!body.ok) throw new Error(`Slack said ${body.error ?? "ok: false"}`);
    return body;
  }
  throw new Error("rate limited (429) on every try");
};

// Links that sit outside the text: attachments and rich-text blocks.
const hiddenLinks = (message) => {
  const found = [];
  for (const a of message.attachments ?? []) found.push(a.title_link, a.from_url, a.original_url);
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") {
      if (node.type === "link" && node.url) found.push(node.url);
      Object.values(node).forEach(walk);
    }
  };
  walk(message.blocks);
  return found.filter(Boolean);
};
const extraText = (message) => (message.attachments ?? []).map((a) => [a.title, a.text ?? a.fallback].filter(Boolean).join(" ")).filter(Boolean);

const fetchSince = async (query, since) => {
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { messages } = await call({ query, sort: "timestamp", sort_dir: "desc", count: "100", page: String(page) });
    const matches = messages?.matches ?? [];
    // Without a usable ts the key and the cursor would be wrong. That is a failed round, not a message to skip.
    const noTs = matches.find((m) => !(Number(m.ts) > 0));
    if (noTs) throw new Error(`a message from Slack has no usable ts (${JSON.stringify(noTs.ts)}) in ${query}`);
    out.push(...matches.filter((m) => Number(m.ts) >= since));
    const oldest = matches.length ? Number(matches[matches.length - 1].ts) : 0;
    if (!matches.length || oldest < since || page >= (messages?.paging?.pages ?? 1)) return out;
  }
  throw new Error(`more than ${MAX_PAGES} pages for ${query}`);
};

const cycle = async () => {
  const last = inbox(["cursor", "slack"]);
  if (last.status !== 0) throw new Error(`inbox cursor failed: ${last.stderr.trim()}`);
  const stored = Number(last.stdout.trim());
  const since = (Number.isFinite(stored) && stored > 0 ? stored : Date.now() / 1000) - MARGIN_S;

  const got = [...await fetchSince(`<@${me}>`, since), ...await fetchSince(`to:<@${me}>`, since)];
  let mine = 0;
  const items = [];
  for (const m of got) {
    if (m.user === me) { mine++; continue; }
    const text = String(m.text ?? "");
    items.push({
      source: "slack",
      key: `${m.channel?.id ?? "?"}:${m.ts}`,
      trust: listed.has(m.user) ? "listed" : "other",
      sender: m.user ?? m.username ?? "",
      title: text.replace(/\s+/g, " ").trim().slice(0, 80),
      url: m.permalink,
      links: hiddenLinks(m),
      body: [text, ...extraText(m)].join("\n"),
    });
  }
  const newest = got.reduce((top, m) => Math.max(top, Number(m.ts)), stored || 0);
  const batch = { items, ...(newest ? { cursor: { name: "slack", value: String(newest) } } : {}) };
  const added = inbox(dry ? ["add", "--dry-run"] : ["add"], JSON.stringify(batch));
  if (added.status !== 0) throw new Error(`inbox add failed: ${added.stderr.trim()}`);
  const result = JSON.parse(added.stdout);
  const byTarget = {};
  for (const a of result.added) byTarget[a.target] = (byTarget[a.target] ?? 0) + 1;
  const parts = Object.entries(byTarget).map(([t, n]) => `${t}=${n}`).join(" ") || "none";
  console.log(`slack: fetched ${got.length}, queued ${result.added.length} (${parts}), already seen ${result.skipped}, own ${mine}${dry ? " [dry run]" : ""}`);
};

for (;;) {
  try {
    await cycle();
  } catch (e) {
    // A failure is not "no new messages": the cursor did not move, and the next round fetches the same range again.
    console.error(`slack: FAILED, nothing was advanced: ${e.message}`);
    if (once) process.exit(1);
  }
  if (once) break;
  await sleep(Number(config.intervalSeconds ?? 120) * 1000);
}
