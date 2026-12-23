/**
 * What a command on this machine reads of its database's environment once it
 * has connected (`readThisDatabaseEnvironment`), on every configured dialect,
 * each on a database of the test's own on this machine (a SQLite file,
 * PostgreSQL and MySQL on loopback), as a developer's is.
 *
 * - The environment is the database's stamp; an unstamped database has none,
 *   and is left unstamped: the read never writes one.
 * - Held is the environment service's own decision from the process's
 *   settings: a `NEXTLY_ENV` that is not an environment is held; a stamp the
 *   setting agrees with is not; one it disagrees with is.
 * - With nothing set, where only the database's place decides, held is
 *   known only where `next dev` and `next start` agree: a `staging` stamp is
 *   held under both, a `local` stamp under one of them only, so its held
 *   state is not known, and none is guessed.
 *
 * - A database with no table for the stamp, or no stamp in it, has no stamp;
 *   one whose read errors (its table there, but not as this release reads
 *   it), or whose stamp is in a form this release can't read, is told apart
 *   as a stamp that couldn't be read, never taken for none.
 *
 * - What the database holds for where it is (`readThisDatabaseRecord`): its
 *   stamp's environment and whether it carries a development mark, read from
 *   the one row that holds both; no table or no row is a database with
 *   neither, and a read that errors or a row this release can't read is
 *   unreadable, never neither.
 *
 * What separates a correct reading from a plausible broken one: a read that
 * stamps (the unstamped database would carry one after it), the deploy's
 * environment named in the stamp's place (the `production` setting on a
 * `staging` stamp), and a guess between `next dev` and `next start` (the
 * `local` stamp would read held or not held instead of unknown).
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { createAdapter } from "../../../database/factory";
import { shutdownServices } from "../../../di/register";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { consoleLogger } from "../../../shared/types";
import { MetaService } from "../../meta/services/meta-service";
import type { SiteEnvironment } from "../environments";
import type { SiteStamp } from "../stamp/shape";
import {
  readSiteRecord,
  setDevelopmentMark,
  writeFirstStamp,
} from "../stamp/store";
import {
  readThisDatabaseEnvironment,
  readThisDatabaseRecord,
} from "../this-database";

/** Every variable the environment is read from, unset unless a case sets it. */
const ENVIRONMENT_VARIABLES = [
  "NEXTLY_ENV",
  "VERCEL_ENV",
  "VERCEL_TARGET_ENV",
  "VERCEL_PROJECT_ID",
] as const;

/** A database of the test's own, and how to remove it. */
interface OwnDatabase {
  url: string;
  drop(): Promise<void>;
}

/** A stamp of `environment`, as a first start on this machine writes one. */
function stampOf(environment: SiteEnvironment): SiteStamp {
  return {
    environment,
    environmentSource: "config",
    siteId: null,
    stampedAt: "2026-12-01T00:00:00.000Z",
    stampedBy: "start",
    hostProject: null,
    storageFingerprint: null,
    databaseFingerprint: null,
    adoptedFrom: null,
  };
}

describe.each(getConfiguredTestDialects())(
  "what a command reads of its database's environment (%s)",
  (dialect: TestDialect) => {
    let own: OwnDatabase[] = [];
    let open: DrizzleAdapter[] = [];

    afterEach(async () => {
      for (const adapter of open) await adapter.disconnect().catch(() => {});
      open = [];
      vi.unstubAllEnvs();
      _resetEnvCache();
      for (const db of own) await db.drop();
      own = [];
    }, 60_000);

    const adapterFor = (url: string): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    /** Only `env` set of the variables the environment is read from. */
    function settings(env: Partial<Record<string, string>>): void {
      for (const name of ENVIRONMENT_VARIABLES) vi.stubEnv(name, env[name]);
      _resetEnvCache();
    }

    /**
     * A new database on this machine, its tables made as a site's boot makes
     * them and left unstamped, with `DATABASE_URL` naming it; then a
     * connection of its own, as a command's.
     */
    async function newDatabase(name: string): Promise<DrizzleAdapter> {
      let db: OwnDatabase;
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), `nextly-${name}-`));
        db = {
          url: `file:${join(dir, "site.db")}`,
          drop: async () => rmSync(dir, { recursive: true, force: true }),
        };
      } else {
        db = await createScratchDatabase(dialect, `nextly_${name}`);
      }
      own.push(db);
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", db.url);
      vi.stubEnv("NODE_ENV", "test");
      // Not an environment, so the boot stamps nothing.
      settings({ NEXTLY_ENV: "unset-for-the-boot" });
      const setup = await adapterFor(db.url);
      await createTestNextly({ adapter: setup as never });
      await shutdownServices();
      await setup.disconnect().catch(() => undefined);
      const command = await adapterFor(db.url);
      open.push(command);
      return command;
    }

    const read = (adapter: DrizzleAdapter) =>
      readThisDatabaseEnvironment(adapter, consoleLogger);

    const meta = (adapter: DrizzleAdapter) =>
      new MetaService(adapter, consoleLogger);

    it("names no environment for an unstamped database, and leaves it unstamped", async () => {
      const adapter = await newDatabase("tdb_unstamped");
      settings({});
      expect(await read(adapter)).toEqual({
        environment: null,
        held: false,
        stampUnreadable: false,
      });
      settings({ NEXTLY_ENV: "staging" });
      expect(await read(adapter)).toEqual({
        environment: null,
        held: false,
        stampUnreadable: false,
      });
      const found = await readSiteRecord(meta(adapter));
      expect(
        found.kind === "absent" ||
          (found.kind === "present" && found.record.stamp === null)
      ).toBe(true);
    }, 120_000);

    it("is held where NEXTLY_ENV is not an environment", async () => {
      const adapter = await newDatabase("tdb_bad_value");
      settings({ NEXTLY_ENV: "prod" });
      expect(await read(adapter)).toEqual({
        environment: null,
        held: true,
        stampUnreadable: false,
      });
    }, 120_000);

    it("names the stamp, held where the settings disagree with it", async () => {
      const adapter = await newDatabase("tdb_staging");
      await writeFirstStamp(meta(adapter), stampOf("staging"));
      settings({ NEXTLY_ENV: "staging" });
      expect(await read(adapter)).toEqual({
        environment: "staging",
        held: false,
        stampUnreadable: false,
      });
      settings({ NEXTLY_ENV: "production" });
      expect(await read(adapter)).toEqual({
        environment: "staging",
        held: true,
        stampUnreadable: false,
      });
      // Nothing set: `next dev` (local) and `next start` (production) both differ from staging.
      settings({});
      expect(await read(adapter)).toEqual({
        environment: "staging",
        held: true,
        stampUnreadable: false,
      });
    }, 120_000);

    it("has no stamp where the database has no table for it", async () => {
      // A database no boot has prepared: no `nextly_meta` at all.
      let url: string;
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), "nextly-tdb-empty-"));
        own.push({
          url: `file:${join(dir, "site.db")}`,
          drop: async () => rmSync(dir, { recursive: true, force: true }),
        });
        url = `file:${join(dir, "site.db")}`;
      } else {
        const db = await createScratchDatabase(dialect, "nextly_tdb_empty");
        own.push(db);
        url = db.url;
      }
      const adapter = await adapterFor(url);
      open.push(adapter);
      expect(await read(adapter)).toEqual({
        environment: null,
        held: null,
        stampUnreadable: false,
      });
    }, 120_000);

    it("tells a stamp that couldn't be read apart from none: a read that errors", async () => {
      const adapter = await newDatabase("tdb_broken");
      await writeFirstStamp(meta(adapter), stampOf("production"));
      expect((await read(adapter)).environment).toBe("production");
      // The table is there, but not as this release reads it: the read errors.
      await adapter.executeQuery(
        "ALTER TABLE nextly_meta RENAME COLUMN value TO value_moved"
      );
      expect(await read(adapter)).toEqual({
        environment: null,
        held: null,
        stampUnreadable: true,
      });
    }, 120_000);

    it("tells a stamp in a form this release can't read apart from none", async () => {
      const adapter = await newDatabase("tdb_unparsed");
      // Under the stamp store's own key: a record from a release this one can't read.
      await meta(adapter).upsert("site.stamp", { v: 99 });
      const found = await read(adapter);
      expect(found.environment).toBeNull();
      expect(found.stampUnreadable).toBe(true);
    }, 120_000);

    it("does not guess held where next dev and next start would disagree", async () => {
      const adapter = await newDatabase("tdb_local");
      await writeFirstStamp(meta(adapter), stampOf("local"));
      // Under `next dev` this database is local, as stamped; under `next start` it is production.
      settings({});
      expect(await read(adapter)).toEqual({
        environment: "local",
        held: null,
        stampUnreadable: false,
      });
      // Said by the setting, it is known (the control).
      settings({ NEXTLY_ENV: "local" });
      expect(await read(adapter)).toEqual({
        environment: "local",
        held: false,
        stampUnreadable: false,
      });
    }, 120_000);

    const record = (adapter: DrizzleAdapter) =>
      readThisDatabaseRecord(adapter, consoleLogger);

    const MARK = { by: "Dana", at: "2026-12-23T10:00:00.000Z" };

    it("reads the development mark beside the stamp, and keeps it once a stamp is written", async () => {
      const adapter = await newDatabase("tdb_marked");
      expect(await record(adapter)).toEqual({
        kind: "read",
        stamp: null,
        marked: false,
      });
      expect(await setDevelopmentMark(meta(adapter), MARK)).toEqual({
        kind: "set",
      });
      expect(await record(adapter)).toEqual({
        kind: "read",
        stamp: null,
        marked: true,
      });
      // A first start under `next start` stamps it afterwards: the mark stays
      // in the row beside the stamp, and both are read.
      await writeFirstStamp(meta(adapter), stampOf("production"));
      expect(await record(adapter)).toEqual({
        kind: "read",
        stamp: "production",
        marked: true,
      });
      // The mark taken away: the stamp alone.
      await setDevelopmentMark(meta(adapter), null);
      expect(await record(adapter)).toEqual({
        kind: "read",
        stamp: "production",
        marked: false,
      });
    }, 120_000);

    it("reads neither stamp nor mark where the database has no table for them", async () => {
      let url: string;
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), "nextly-tdb-record-empty-"));
        url = `file:${join(dir, "site.db")}`;
        own.push({
          url,
          drop: async () => rmSync(dir, { recursive: true, force: true }),
        });
      } else {
        const db = await createScratchDatabase(
          dialect,
          "nextly_tdb_record_empty"
        );
        own.push(db);
        url = db.url;
      }
      const adapter = await adapterFor(url);
      open.push(adapter);
      expect(await record(adapter)).toEqual({
        kind: "read",
        stamp: null,
        marked: false,
      });
    }, 120_000);

    it("reads a record that errors, or that this release can't read, as unreadable", async () => {
      const adapter = await newDatabase("tdb_record_broken");
      await meta(adapter).upsert("site.stamp", { v: 99 });
      expect(await record(adapter)).toEqual({ kind: "unreadable" });
      await adapter.executeQuery(
        "ALTER TABLE nextly_meta RENAME COLUMN value TO value_moved"
      );
      expect(await record(adapter)).toEqual({ kind: "unreadable" });
    }, 120_000);
  }
);
