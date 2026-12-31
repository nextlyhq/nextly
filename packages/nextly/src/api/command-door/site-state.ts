/**
 * What the command door tells a signed-in caller about the running site, in
 * the answer naming who they are (`./caller`): its environment, whether it
 * is held, and its schema version. The command line prints the first two on
 * the target line of every run on the site.
 *
 * Each is read where the site's other readers read it, never worked out a
 * second time here:
 * - the environment is the environment service's one answer
 *   (`currentSiteEnvironment`), which System health and the environment
 *   routes read;
 * - held is the reading `GET /api/environment/held` and System health take
 *   (`heldReasonOf` over the environment service's answer and the held
 *   gate's);
 * - the schema version is the reading `nextly migrate status` reports
 *   (`reportedSchemaVersion`).
 *
 * Each is read on its own, so one that fails leaves the others to be told
 * (`./caller` leaves a failed one out). Only a caller the door has
 * authenticated is told: the discovery document, which anyone may read,
 * carries none of it.
 *
 * @module api/command-door/site-state
 * @experimental
 */
import { getService } from "../../di/service-access";
import { currentSiteEnvironment } from "../../domains/environments/current";
import type { SiteEnvironment } from "../../domains/environments/environments";
import { heldReasonOf } from "../../domains/environments/held/answer";
import { siteHeldGate } from "../../domains/environments/held/gate";
import { reportedSchemaVersion } from "../../domains/schema/schema-version";

/**
 * The reads of the running site the caller answer makes, each on its own,
 * and where it says that one failed.
 *
 * @experimental
 */
export interface CommandDoorSiteReads {
  environment(): Promise<SiteEnvironment>;
  held(): Promise<boolean>;
  /** The newest app migration the database's stored schema version names, or null. */
  schemaVersion(): Promise<string | null>;
  /** Logs on the site that a read failed and was left out of the answer. */
  warn(message: string, context: Record<string, unknown>): void;
}

/**
 * The running site's reads, as their own readers make them.
 *
 * @experimental
 */
export const commandDoorSiteReads: CommandDoorSiteReads = Object.freeze({
  environment: async (): Promise<SiteEnvironment> =>
    (await currentSiteEnvironment()).environment,
  held: async (): Promise<boolean> => {
    const [state, mode] = await Promise.all([
      currentSiteEnvironment(),
      siteHeldGate.now(),
    ]);
    return heldReasonOf(state, mode) !== null;
  },
  schemaVersion: (): Promise<string | null> => {
    const adapter = getService("adapter");
    return reportedSchemaVersion(adapter.getDrizzle(), adapter.dialect);
  },
  warn: (message: string, context: Record<string, unknown>): void => {
    getService("logger").warn(message, context);
  },
});
