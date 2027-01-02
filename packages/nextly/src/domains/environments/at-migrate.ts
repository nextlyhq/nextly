/**
 * A deploy's `nextly migrate` stamps the database it reaches first, by the
 * same rule a start uses: on a host such as Vercel the build migrates a new
 * database before the site ever starts.
 *
 * Only where the environment is the deploy's own, from `NEXTLY_ENV` or the
 * host's signal, read from this command's environment, which on a host's
 * build is the deploy's. Where only the database's place would decide, the
 * environment depends on how the site will run (`next dev` or `next start`), which a
 * command cannot know, so the site's first start stamps it. An environment
 * in doubt (a `NEXTLY_ENV` that is not one) stamps nothing.
 *
 * @module domains/environments/at-migrate
 * @experimental
 */

import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { getDialectTables } from "../../database/index";
import { failureText } from "../../errors/failure-text";
import { appDatabaseUrl } from "../../shared/lib/database-url";
import type { Logger } from "../../shared/types";
import type { StoragePlugin } from "../../storage/types";
import { MetaService } from "../meta/services/meta-service";
import { databaseIdentity } from "../schema/builder-save/saved-database";
import { USAGE_META_KEYS } from "../usage-data/keys";

import type { EnvironmentVariables } from "./host-signals";
import { decideSiteEnvironment, type SiteEnvironmentState } from "./service";
import { databaseFingerprint } from "./stamp/fingerprint";

/** What `stampAtMigrate` reads. */
export interface MigrateStampInput {
  adapter: DrizzleAdapter;
  logger: Logger;
  env: EnvironmentVariables;
  /** The project folder the command runs in. */
  cwd: string;
  /** The configuration's storage plugins. */
  storage: readonly StoragePlugin[] | undefined;
  /** `db.postgres.schema`: two schemas of one PostgreSQL database are two places. */
  postgresSchema?: string;
}

/**
 * The site ID to stamp beside: the stored one, or the one the usage-data
 * start makes, in its own order, asked here whether the database has an
 * administrator on this command's connection.
 */
async function siteIdAtMigrate(
  meta: MetaService,
  input: MigrateStampInput
): Promise<string | null> {
  if (!(await meta.getEntry(USAGE_META_KEYS.siteId)).present) {
    const [{ recordUsageIdentity }, { administratorExists }] =
      await Promise.all([
        import("../usage-data/at-start"),
        import("../users/services/administrator-known"),
      ]);
    await recordUsageIdentity(meta, input.env, () =>
      administratorExists(
        input.adapter,
        getDialectTables(input.adapter.dialect)
      )
    );
  }
  const landed = await meta.getEntry<unknown>(USAGE_META_KEYS.siteId);
  return landed.present && typeof landed.value === "string"
    ? landed.value
    : null;
}

/**
 * Where the configured storage keeps media, described as the site's own
 * storage describes it: the configuration's plugins, and the local folder a
 * site started in this project keeps its uploads in.
 */
async function storageLocationAtMigrate(
  input: MigrateStampInput
): Promise<string | null> {
  try {
    const { MediaStorage } = await import("../../storage/storage");
    return new MediaStorage({
      plugins: [...(input.storage ?? [])],
      local: { uploadDir: join(input.cwd, ".nextly", "uploads") },
    }).locationDescription();
  } catch {
    return null;
  }
}

/**
 * Stamp the database where it has no stamp and the deploy names its
 * environment.
 * Answers the decision, or null where it could not be made; never throws, as
 * a stamp it could not write is left for the site's first start.
 *
 * @experimental
 */
export async function stampAtMigrate(
  input: MigrateStampInput
): Promise<SiteEnvironmentState | null> {
  try {
    const meta = new MetaService(input.adapter, input.logger);
    const location = await storageLocationAtMigrate(input);
    const state = await decideSiteEnvironment({
      meta,
      env: input.env,
      database: {
        // The app's database, as the site's start reads it, not the direct URL this command
        // connected with: both name one database, by its app URL.
        url: appDatabaseUrl(input.env)?.url,
        dialect: input.env.DB_DIALECT,
        env: input.env,
        folder: input.cwd,
      },
      // Read only for an environment from the database's place, which never
      // stamps here.
      productionStart: true,
      mayStamp: decision =>
        decision.source === "config" || decision.source === "host",
      stampedBy: "migrate",
      siteId: () => siteIdAtMigrate(meta, input),
      storageLocation: () => location,
      // Where the app's database URL leads, as the site's start names it.
      databaseFingerprint: () =>
        databaseFingerprint(
          input.adapter,
          databaseIdentity(appDatabaseUrl(input.env)?.url, input.postgresSchema)
        ),
      now: () => new Date(),
    });
    if (state.stampedNow) {
      input.logger.info(
        `Stamped this database as ${state.environment} (from ${state.source === "config" ? "NEXTLY_ENV" : state.because}).`
      );
    }
    return state;
  } catch (error) {
    input.logger.warn(
      `Could not stamp this database with its environment (${failureText(error)}). The site's first start stamps it.`
    );
    return null;
  }
}
