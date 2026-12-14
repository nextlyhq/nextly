/**
 * A database upgrade's run, started in a process of its own and left running
 * until the process is killed: the run that dies without ending.
 *
 * Opens the run against the database the URL names, with the lease it is
 * given, prints `@run ready <id>` once its marker is kept, and then does
 * nothing until killed, renewing its lease as a live run does.
 *
 * Run by `system-runs.integration.test.ts` through `tsx`, so it runs this
 * source, not a build. Arguments: the dialect, the database URL, the lease in
 * milliseconds.
 */
import { createAdapter } from "../../../../database/factory";
import { openSystemRun } from "../../system-run";

const [dialect, url, lease] = process.argv.slice(2);
if (!dialect || !url || !lease) {
  throw new Error("usage: <dialect> <url> <lease ms>");
}

const adapter = await createAdapter({ type: dialect, url } as Parameters<
  typeof createAdapter
>[0]);
const run = await openSystemRun(
  {
    kind: "database-upgrade",
    title: "Database upgrade",
    actor: { kind: "system" },
  },
  { adapter },
  { leaseMs: Number(lease) }
);
process.stdout.write(`@run ready ${run.id}\n`);
// Held open until killed: the run's own renewal timer holds nothing open.
setInterval(() => undefined, 60_000);
