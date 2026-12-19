// How to reach the queue: through the ledger's password-free wrapper once the owner's queue has moved into it
// (docs/roles-ledger.md), else inbox.mjs directly. start-role.mjs, slack-watch.mjs and inbox.mjs ask here, so they
// never disagree.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const LEDGER_USER = "roles-ledger";
// INBOX_LEDGER_WRAPPER and INBOX_LEDGER_MOVED only move where to look (the self-tests point them at stand-ins).
// They grant nothing: sudoers decides what runs as the ledger, and the ledger's data is the ledger's alone.
const wrapper = () => process.env.INBOX_LEDGER_WRAPPER ?? "/usr/local/lib/roles-ledger/inbox-user";
// One old queue folder per line, written by root (migrate-arch.sh), so a session cannot take it back.
const movedFile = () => process.env.INBOX_LEDGER_MOVED ?? "/usr/local/lib/roles-ledger/moved";

// The owner's old queue folder, found the way inbox.mjs finds it without INBOX_HOME.
export const ownerHome = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "roles");
const real = (dir) => { try { return realpathSync(dir); } catch { return dir; } };

// Whether that folder's queue has moved into the ledger.
export const moved = (dir) => existsSync(movedFile())
  && readFileSync(movedFile(), "utf8").split("\n").map((l) => l.trim()).filter(Boolean).includes(real(dir));

// The ledger is in use when it is installed and the owner's old queue moved, or was never there. Installing it alone
// switches nobody. A caller that names its own INBOX_HOME (the self-tests) keeps its own queue.
export const ledgerInstalled = () => !process.env.INBOX_HOME && existsSync(wrapper())
  && (moved(ownerHome()) || !existsSync(join(ownerHome(), "config.json")));

// [command, ...arguments] that run `inbox <args>`.
export const inboxCommand = (here) => (ledgerInstalled()
  ? ["sudo", "-n", "-u", LEDGER_USER, wrapper()]
  : [process.execPath, join(here, "inbox.mjs")]);
