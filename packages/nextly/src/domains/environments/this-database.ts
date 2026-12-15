/**
 * What a command run on this machine can know of the environment of the
 * database it connected to, read once it has connected, writing nothing.
 *
 * - The environment is the database's stamp: the environment the site's
 *   first start, or a deploy's first `nextly migrate`, wrote into it, which
 *   it keeps wherever it runs. Null where it has no stamp yet, or one this
 *   release can't read.
 * - Held is decided by the environment service's own rule
 *   (`decideSiteEnvironment`, which never stamps here), from this command's
 *   process environment, as a site started from it would be. Where only the
 *   database's place would decide the environment, the answer depends on
 *   whether the site runs under `next dev` or `next start`, which a command
 *   can't know: held is then known only where both would agree, and null
 *   otherwise. Nothing is guessed.
 *
 * A database that can't be read for it (one `nextly migrate` has not
 * prepared) gives nothing known.
 *
 * @module domains/environments/this-database
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { Logger } from "../../shared/types";
import { MetaService } from "../meta/services/meta-service";

import { ruleInputsOfThisProcess } from "./deploy";
import type { SiteEnvironment } from "./environments";
import { decideSiteEnvironment } from "./service";
import { readSiteRecord } from "./stamp/store";

/**
 * The environment of the database a command connected to, and whether a
 * site started from this command's process would be held; each null where
 * it can't be known.
 *
 * @experimental
 */
export interface ThisDatabaseEnvironment {
  readonly environment: SiteEnvironment | null;
  readonly held: boolean | null;
}

/** Nothing known. */
const UNKNOWN: ThisDatabaseEnvironment = Object.freeze({
  environment: null,
  held: null,
});

/**
 * Whether a site on this database, started from this process's environment
 * as `next start` (`productionStart`) or as `next dev`, would be held, by the
 * environment service's own decision. Read-only: it never stamps.
 */
async function heldUnder(
  meta: MetaService,
  productionStart: boolean
): Promise<boolean> {
  const state = await decideSiteEnvironment({
    meta,
    ...ruleInputsOfThisProcess(),
    productionStart,
    // A command on this machine never stamps: only a site's start and a deploy's migrate do.
    mayStamp: () => false,
    stampedBy: "start",
    // Read only to write a stamp, which never happens here.
    siteId: () => Promise.resolve(null),
    storageLocation: () => null,
    databaseFingerprint: () => Promise.resolve(null),
    now: () => new Date(),
  });
  return state.held;
}

/**
 * What a command on this machine can know of `adapter`'s database's
 * environment and held state, read on its connection, writing nothing.
 *
 * @experimental
 */
export async function readThisDatabaseEnvironment(
  adapter: DrizzleAdapter,
  logger: Logger
): Promise<ThisDatabaseEnvironment> {
  const meta = new MetaService(adapter, logger);
  try {
    const found = await readSiteRecord(meta);
    const [underStart, underDev] = await Promise.all([
      heldUnder(meta, true),
      heldUnder(meta, false),
    ]);
    return {
      environment:
        found.kind === "present"
          ? (found.record.stamp?.environment ?? null)
          : null,
      held: underStart === underDev ? underStart : null,
    };
  } catch (error) {
    // A database with no table to read the stamp from has no stamp: nothing is known, and the
    // command goes on as it would have.
    logger.debug(
      `This database's environment was not read: ${error instanceof Error ? error.message : String(error)}`
    );
    return UNKNOWN;
  }
}
