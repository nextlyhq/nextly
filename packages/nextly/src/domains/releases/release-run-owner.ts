/**
 * Whether the release a run's kept counts belong to is still going: what a
 * start asks before it records them as stopped. A leaf over the releases
 * table, so the run machinery reads it without loading the releases domain.
 *
 * @module domains/releases/release-run-owner
 */

import type { ReleaseState } from "../../schemas/releases/types";

import { RELEASES_TABLE } from "./release-tables";

/** The one read the question needs. */
interface ReleaseStateRead {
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
 * Whether release `releaseId` is still going (a draft or scheduled, held or
 * waiting for its next pass), has ended (published, stopped or cancelled),
 * or is gone.
 */
export async function releaseRunOwnerState(
  db: ReleaseStateRead,
  releaseId: string
): Promise<"live" | "ended" | "gone"> {
  const [row] = await db.select<{ state: ReleaseState }>(RELEASES_TABLE, {
    columns: ["state"],
    where: { and: [{ column: "id", op: "=", value: releaseId }] },
    limit: 1,
  });
  if (row === undefined) return "gone";
  return row.state === "draft" || row.state === "scheduled" ? "live" : "ended";
}
