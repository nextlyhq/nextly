/**
 * A start's read of the stored schema version on a database that holds no
 * table yet, on every configured dialect.
 *
 * A start reads the version before it loads its definitions
 * (`versionBeforeLoading`). On a database with no Nextly table the row's
 * table, `nextly_meta`, is not there, and each dialect fails the read with its
 * own code (`SQLITE_ERROR`, `42P01`, `ER_NO_SUCH_TABLE`), which was logged as a
 * failure on the first start of every new project.
 *
 * What separates the correct start from a plausibly broken one: told the
 * database is new, it reads nothing and says nothing, and answers the version
 * as unknown, as a failed read did; not told, the same read on the same
 * database is still a failure and still says so, naming the code, since a
 * database a start believes set up should hold the row.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  availableDialects,
  createScratchDatabase,
} from "../../__tests__/helpers/fresh-database";
import { createAdapter } from "../../database/factory";
import { versionBeforeLoading } from "../schema-version";

/** Each dialect's code for a read of a table that is not there. */
const MISSING_TABLE_CODE: Record<SupportedDialect, string> = {
  sqlite: "SQLITE_ERROR",
  postgresql: "42P01",
  mysql: "ER_NO_SUCH_TABLE",
};

describe.each(availableDialects())(
  "the stored schema version read at a start on an empty database (%s)",
  (dialect: SupportedDialect) => {
    let dir: string;
    let drop: () => Promise<void>;
    let adapter: DrizzleAdapter;
    let warned: string[];

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-new-database-version-"));
      let url: string;
      if (dialect === "sqlite") {
        url = `file:${join(dir, "empty.db")}`;
        drop = async () => undefined;
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_newver");
        url = scratch.url;
        drop = scratch.drop;
      }
      adapter = (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as DrizzleAdapter;
      warned = [];
      vi.spyOn(console, "warn").mockImplementation((...parts: unknown[]) => {
        warned.push(parts.map(String).join(" "));
      });
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await adapter?.disconnect();
      await drop();
      rmSync(dir, { recursive: true, force: true });
    });

    it("reads nothing and says nothing when the start knows the database is new", async () => {
      const read = await versionBeforeLoading(adapter, { newDatabase: true });
      expect(read.seq).toBeUndefined();
      expect(
        warned.filter(line =>
          line.includes("Could not read the stored schema version")
        )
      ).toEqual([]);
    });

    it("still says the read failed, with the dialect's code, when the start believes the database set up", async () => {
      const read = await versionBeforeLoading(adapter, { newDatabase: false });
      expect(read.seq).toBeUndefined();
      const failures = warned.filter(line =>
        line.includes("Could not read the stored schema version")
      );
      expect(failures).toHaveLength(1);
      expect(failures[0]).toContain(`(${MISSING_TABLE_CODE[dialect]})`);
    });
  }
);
