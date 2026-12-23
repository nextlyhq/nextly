/**
 * Whether the job a run's kept counts belong to is still going: what a start
 * asks before it records them as stopped. A leaf over the jobs table, so the
 * run machinery reads it without loading the jobs domain.
 *
 * @module domains/jobs/job-run-owner
 */

import type { JobState } from "../../schemas/jobs/types";

import { JOBS_TABLE } from "./jobs-table";

/** The one read the question needs. */
interface JobStateRead {
  select<T = unknown>(
    table: string,
    options: {
      columns: string[];
      where: { and: { column: string; op: "="; value: string }[] };
      limit: number;
    }
  ): Promise<T[]>;
}

/**
 * Whether job `id` is still going (waiting, or held by a runner), has ended
 * (done, failed or cancelled), or is gone.
 */
export async function jobRunOwnerState(
  db: JobStateRead,
  id: string
): Promise<"live" | "ended" | "gone"> {
  const [row] = await db.select<{ state: JobState }>(JOBS_TABLE, {
    columns: ["state"],
    where: { and: [{ column: "id", op: "=", value: id }] },
    limit: 1,
  });
  if (row === undefined) return "gone";
  return row.state === "pending" || row.state === "running" ? "live" : "ended";
}
