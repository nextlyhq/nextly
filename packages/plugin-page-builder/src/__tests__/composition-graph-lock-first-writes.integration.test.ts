/**
 * A fresh site's first writes, made at once right after its boot, on
 * PostgreSQL and MySQL: none is refused for the composition graph lock.
 *
 * The lock's row is put in place by the plugin's data migration, which a
 * database the migration never ran on (a test database, a fresh install
 * before `nextly migrate`) does not have. Each write locking the graph then
 * found the row missing and inserted it, and of two such writes at once, the
 * one inserting second failed on the row's unique name. The start puts the
 * row in place where it is missing, before the boot returns and before its
 * own seed writes, so the first writes find it and take turns at it.
 *
 * SQLite takes no row lock, and keeps no row for it.
 *
 * @module __tests__/composition-graph-lock-first-writes.integration.test
 */
// The harness itself, not this package's (`testing-after-start-seed`): the
// writes below must race the boot's own seed, which that one waits out.
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "nextly/testing";
import { afterEach, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";

import { savePage } from "./entry-page-claims-harness";

describe.each(getConfiguredTestDialects())(
  "a fresh site's first writes at once (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    it.skipIf(dialect === "sqlite")(
      "lets every one through, none refused on the graph lock's row",
      async () => {
        current = await createTestNextly({
          dialect,
          plugins: [pageBuilder()],
          seedPublic: true,
        });
        const t = current;
        // At once, as the boot's own seed of its starter header and footer
        // writes too: each takes the graph lock in its own transaction.
        const saves = await Promise.allSettled([
          savePage(t, "Home", "home"),
          savePage(t, "About", "about"),
          savePage(t, "Contact", "contact"),
          t.nextly.create({
            collection: "components",
            data: {
              title: "Card",
              slug: "card",
              content: { formatVersion: 1, kind: "component", nodes: [] },
              status: "published",
            },
            overrideAccess: true,
          }),
        ]);
        expect(
          saves.flatMap(save =>
            save.status === "rejected" ? [String(save.reason)] : []
          )
        ).toEqual([]);
      }
    );
  }
);
