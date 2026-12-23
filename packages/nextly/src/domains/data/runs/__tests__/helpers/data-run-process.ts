/**
 * A jobs runner in a process of its own, for the runs suite to kill.
 *
 * Connects to the database the suite names and runs jobs passes until the
 * named run is over, then prints `done` and exits. The suite kills it at
 * random points and starts it again, the way a host kills a function at its
 * time limit or a redeploy kills a server mid-step.
 *
 * Usage: node --import tsx data-run-process.ts <dialect> <url> <runId> <leaseMs> <stepMs>
 *
 * Each step of the fixture kind waits `stepMs` first, so how long a run takes
 * is set by the suite rather than by how fast the database is.
 */
import { setTimeout as sleep } from "node:timers/promises";

import { installRegistryResolver } from "../../../../../cli/utils/registry-resolver";
import { createAdapter } from "../../../../../database/factory";
import { registerEntityRuntimeTables } from "../../../../../di/register-runtime-tables";
import { JobRegistry } from "../../../../jobs/job-registry";
import { runJobsPass } from "../../../../jobs/jobs-runner";
import { createDataRunJob } from "../../data-run-job";
import { RunKindRegistry } from "../../run-kinds";
import { RunsRepository } from "../../runs-repository";

import { fixtureRunKind } from "./fixture-run-kind";

const [dialect, url, runId, leaseMs, stepMs] = process.argv.slice(2);
if (
  (dialect !== "sqlite" && dialect !== "postgresql" && dialect !== "mysql") ||
  url === undefined ||
  runId === undefined ||
  leaseMs === undefined ||
  stepMs === undefined
) {
  throw new Error("usage: <dialect> <url> <runId> <leaseMs> <stepMs>");
}

const adapter = await createAdapter({ type: dialect, url });
// A process with no boot has no table resolver, and the adapter builds no
// statement without one: install the core tables, as the CLI does, and the
// collection the fixture writes entries into, as boot registers a
// collection from config. Its one field matches the suite's collection.
const registry = installRegistryResolver(adapter);
registerEntityRuntimeTables(
  registry,
  {
    slug: "copied",
    tableName: "dc_copied",
    fields: [{ name: "title", type: "text" }],
    status: false,
    localized: false,
  },
  dialect
);
const kinds = new RunKindRegistry();
// Said once, as the process enters its first step: the suite times its kill
// from here, so it lands while the process is at work on the run.
let stepping = false;
kinds.register(
  fixtureRunKind(async () => {
    if (!stepping) {
      stepping = true;
      process.stdout.write("stepping\n");
    }
    await sleep(Number(stepMs));
  })
);
const jobs = new JobRegistry();
jobs.register(
  createDataRunJob({
    db: () => adapter,
    kinds,
    // Short steps and passes, so a kill lands in every part of a run, and
    // passes shorter than the time between kills, so each kill lands in a
    // different pass: one pass killed again and again would use up its job's
    // attempts, which is not what this process is here to show.
    stepBudgetMs: 500,
    marginMs: 100,
  })
);
const runs = new RunsRepository(adapter);

// Loading this file takes seconds; the suite waits for the first step
// rather than this line, so a kill never lands while the process is loading.
process.stdout.write("ready\n");

for (;;) {
  const run = await runs.get(runId);
  if (run === null) throw new Error(`no run ${runId}`);
  if (run.state === "done") break;
  if (run.state === "failed" || run.state === "cancelled") {
    throw new Error(`the run ended ${run.state}: ${run.error ?? ""}`);
  }
  const result = await runJobsPass(adapter, jobs, {
    maxDurationMs: 400,
    leaseMs: Number(leaseMs),
    retentionMs: null,
  });
  // One line per pass, for the suite to show when a run does not finish.
  process.stdout.write(
    `pass claimed=${result.claimed} done=${result.done} failed=${result.failed} retried=${result.retried} state=${run.state} step=${run.step}\n`
  );
  // Nothing was due: an earlier process's lease on the next pass has not
  // lapsed yet. Wait a little rather than spinning.
  if (result.claimed === 0) await sleep(100);
}

process.stdout.write("done\n");
await adapter.disconnect();
