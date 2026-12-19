// How to reach the queue: through the ledger's password-free wrapper once it is installed (docs/roles-ledger.md),
// else inbox.mjs directly. start-role.mjs and slack-watch.mjs ask here, so the two never disagree.
import { existsSync } from "node:fs";
import { join } from "node:path";

export const LEDGER_USER = "roles-ledger";
// INBOX_LEDGER_WRAPPER only moves where to look (the self-tests point it at a stand-in). It grants nothing:
// sudoers decides what runs as the ledger.
const wrapper = () => process.env.INBOX_LEDGER_WRAPPER ?? "/usr/local/lib/roles-ledger/inbox-user";

// A caller that names its own INBOX_HOME (the self-tests) keeps its own queue.
export const ledgerInstalled = () => !process.env.INBOX_HOME && existsSync(wrapper());

// [command, ...arguments] that run `inbox <args>`.
export const inboxCommand = (here) => (ledgerInstalled()
  ? ["sudo", "-n", "-u", LEDGER_USER, wrapper()]
  : [process.execPath, join(here, "inbox.mjs")]);
