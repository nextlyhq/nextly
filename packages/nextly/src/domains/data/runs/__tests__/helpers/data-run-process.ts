/**
 * A jobs runner in a process of its own, for the runs suite to kill.
 *
 * Connects to the database the suite names and runs jobs passes until the
 * named run is over, then prints `done` and exits. The suite kills it at
 * random points and starts it again, the way a host kills a function at its
 * time limit or a redeploy kills a server mid-step.
 *
 * Usage: node --import tsx data-run-process.ts <dialect> <url> <runId> <leaseMs>
 */
import { setTimeout as sleep } from "node:timers/promises";

import { installRegistryResolver } from "../../../../../cli/utils/registry-resolver";
import { createAdapter } from "../../../../../database/factory";
import { registerEntityRuntimeTables } from "../../../../../di/register-runtime-tables";
import { JobRegistry } from "../../../../jobs/job-registry";
import { JobsRepository } from "../../../../jobs/jobs-repository";
import { runJobsPass } from "../../../../jobs/jobs-runner";
import { createDataRunJob } from "../../data-run-job";
import { RunKindRegistry } from "../../run-kinds";
import { RunsRepository } from "../../runs-repository";

import { fixtureRunKind } from "./fixture-run-kind";

const [dialect, url, runId, leaseMs] = process.argv.slice(2);
if (
  (dialect !== "sqlite" && dialect !== "postgresql" && dialect !== "mysql") ||
  url === undefined ||
  runId === undefined ||
  leaseMs === undefined
) {
  throw new Error("usage: <dialect> <url> <runId> <leaseMs>");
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
kinds.register(fixtureRunKind());
const jobs = new JobRegistry();
jobs.register(
  createDataRunJob({
    db: () => adapter,
    jobs: () => new JobsRepository(adapter),
    kinds,
    // Short steps and passes, so a kill lands in every part of a run.
    stepBudgetMs: 500,
    marginMs: 200,
  })
);
const runs = new RunsRepository(adapter);

// Loading this file takes seconds; the suite times its kills from here, so
// each one lands while the process is at work, not while it is loading.
process.stdout.write("ready\n");

for (;;) {
  const run = await runs.get(runId);
  if (run === null) throw new Error(`no run ${runId}`);
  if (run.state === "done") break;
  if (run.state === "failed" || run.state === "cancelled") {
    throw new Error(`the run ended ${run.state}: ${run.error ?? ""}`);
  }
  const result = await runJobsPass(adapter, jobs, {
    maxDurationMs: 2_000,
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
