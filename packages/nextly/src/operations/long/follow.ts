/**
 * Following a background run from the command line until it ends, it stops, or the person stops
 * waiting: the run driven from this process (`drive.ts`), and the job it ended at, as the doors
 * report it, with its result in its long operation's own output shape.
 *
 * @module operations/long/follow
 * @experimental
 */
import type { ListedOperation } from "../list";

import { driveRun, type DriveDeps, type DriveOptions } from "./drive";
import { jobOf, type OperationJob } from "./job";

/**
 * How following a run ended, and the run as it then stood.
 *
 * @experimental
 */
export interface FollowEnd {
  readonly kind: "ended" | "stopped" | "detached";
  readonly job: OperationJob;
}

/**
 * Follows the run `runId` from this process until it ends, it stops, or `options.signal` aborts,
 * and answers how it ended. `long` is the long operation that started it, where the door's list
 * has it, whose output shape a done run's result is read in.
 *
 * @experimental
 */
export async function followRun(
  deps: DriveDeps,
  runId: string,
  long: ListedOperation | undefined,
  options: DriveOptions = {}
): Promise<FollowEnd> {
  const end = await driveRun(deps, runId, options);
  // Followed only from the person's own machine, which drives the run's passes here.
  return { kind: end.kind, job: await jobOf(end.run, long, "local") };
}
