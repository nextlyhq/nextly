/**
 * What a command run on this machine can know of the environment of the
 * database it connected to, read once it has connected, writing nothing.
 *
 * - The environment is the database's stamp: the environment the site's
 *   first start, or a deploy's first `nextly migrate`, wrote into it, which
 *   it keeps wherever it runs. Null where it has no stamp yet, or one this
 *   release can't read.
 * - Whether the stamp couldn't be read is told apart from having none. A
 *   database with no table for it (one `nextly migrate` has not prepared),
 *   or no stamp in that table, has none. A database whose stamp is there in
 *   a form this release can't read, or whose read failed (the query
 *   errored), may carry any stamp, production's included, so the approval
 *   rules treat it as unknown.
 * - Held is decided by the environment service's own rule
 *   (`decideSiteEnvironment`, which never stamps here), from this command's
 *   process environment, as a site started from it would be. Where only the
 *   database's place would decide the environment, the answer depends on
 *   whether the site runs under `next dev` or `next start`, which a command
 *   can't know: held is then known only where both would agree, and null
 *   otherwise. Nothing is guessed.
 *
 * A database that can't be read for held gives held unknown; that never
 * changes what is known of the stamp.
 *
 * @module domains/environments/this-database
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { DatabaseRecord } from "../../shared/lib/database-place";
import type { Logger } from "../../shared/types";
import { MetaService } from "../meta/services/meta-service";

import { ruleInputsOfThisProcess } from "./deploy";
import type { SiteEnvironment } from "./environments";
import { decideSiteEnvironment } from "./service";
import { readSiteRecord, type StoredSiteRecord } from "./stamp/store";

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
  /**
   * Whether the database may carry a stamp that couldn't be read: its read
   * failed, or the stamp is in a form this release can't read. False where
   * the stamp was read, and where the database has none.
   */
  readonly stampUnreadable: boolean;
}

/** The table the site's record lives in. */
const META_TABLE = "nextly_meta";

/** A database with no stamp, nothing else known. */
const NO_STAMP: ThisDatabaseEnvironment = Object.freeze({
  environment: null,
  held: null,
  stampUnreadable: false,
});

/** A database whose stamp couldn't be read, nothing else known. */
const STAMP_UNREADABLE: ThisDatabaseEnvironment = Object.freeze({
  environment: null,
  held: null,
  stampUnreadable: true,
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
 * The site's record as `adapter`'s database holds it, read writing nothing, or
 * `no-table` for a database with no table for it (one `nextly migrate` has not
 * prepared). Throws where the table is there, or couldn't be looked for, and
 * the read failed: such a database may hold any record, so each caller takes
 * it as unreadable, never as none.
 */
async function siteRecordOn(
  adapter: DrizzleAdapter,
  meta: MetaService
): Promise<StoredSiteRecord | { kind: "no-table" }> {
  if (!(await adapter.tableExists(META_TABLE))) return { kind: "no-table" };
  return readSiteRecord(meta);
}

/**
 * What the database holds for where it is (`settledPlace`), from the record
 * as read: its stamp's environment and whether it carries a development mark,
 * both kept in the one row; a row this release can't read is unreadable.
 */
function placeRecordOf(
  found: StoredSiteRecord | { kind: "no-table" }
): DatabaseRecord {
  switch (found.kind) {
    case "no-table":
    case "absent":
      return { kind: "read", stamp: null, marked: false };
    case "unreadable":
      return { kind: "unreadable" };
    case "present":
      return {
        kind: "read",
        stamp: found.record.stamp?.environment ?? null,
        marked: found.record.developmentMark !== null,
      };
  }
}

/**
 * What `adapter`'s database holds for where it is: its stamp and its
 * development mark, read on that connection, writing nothing. A read that
 * fails is unreadable, as a record this release can't read is: either may
 * hold a `production` stamp.
 *
 * @experimental
 */
export async function readThisDatabaseRecord(
  adapter: DrizzleAdapter,
  logger: Logger
): Promise<DatabaseRecord> {
  try {
    return placeRecordOf(
      await siteRecordOn(adapter, new MetaService(adapter, logger))
    );
  } catch (error) {
    logger.debug(
      `This database's environment stamp was not read: ${error instanceof Error ? error.message : String(error)}`
    );
    return { kind: "unreadable" };
  }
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
  const failed = (what: string, error: unknown): ThisDatabaseEnvironment => {
    logger.debug(
      `This database's ${what} was not read: ${error instanceof Error ? error.message : String(error)}`
    );
    return STAMP_UNREADABLE;
  };
  let found: Awaited<ReturnType<typeof readSiteRecord>>;
  const meta = new MetaService(adapter, logger);
  try {
    const read = await siteRecordOn(adapter, meta);
    // No table for the stamp: a database `nextly migrate` has not prepared, which has none.
    if (read.kind === "no-table") return NO_STAMP;
    found = read;
  } catch (error) {
    // The table is there, or couldn't be looked for, and the read failed: the database may
    // carry any stamp, so it is unknown, never taken for none.
    return failed("environment stamp", error);
  }
  let held: boolean | null = null;
  try {
    const [underStart, underDev] = await Promise.all([
      heldUnder(meta, true),
      heldUnder(meta, false),
    ]);
    held = underStart === underDev ? underStart : null;
  } catch (error) {
    // Held can't be told; the stamp read above still stands.
    logger.debug(
      `Whether this database is held was not read: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return {
    environment:
      found.kind === "present"
        ? (found.record.stamp?.environment ?? null)
        : null,
    held,
    // A stamp in a form this release can't read may be any stamp.
    stampUnreadable: found.kind === "unreadable",
  };
}
