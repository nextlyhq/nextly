/**
 * The workflow read of a localized Single whose only translatable field sits inside a group with
 * no name names that field among the translated ones.
 *
 * A group with no name is layout only: its translated child is a row field like a top-level one.
 * The read filtered the top-level fields to named ones before classifying, so the child was left
 * out — and a workflow step judged the newer language's change over the wrong content.
 *
 * The Single is a legacy registry row (inserted directly), the only population that carries a
 * top-level unnamed group: the API refuses to write one today.
 *
 * @module domains/workflows/__tests__/part-versions-unnamed-group.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentTableOn } from "../part-versions";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe("the workflow read of a Single with a group with no name (integration)", () => {
  it("names the group's translated child among the translated fields", async () => {
    current = await createTestNextly({
      localization: { locales: ["en", "es"], defaultLocale: "en" },
    });
    await current.adapter.executeQuery(
      `INSERT INTO "dynamic_singles" ("id", "slug", "label", "table_name", "fields", "source", "locked", "status", "localized", "schema_hash", "migration_status", "created_at", "updated_at") VALUES (` +
        `'single-unnamed-home', 'unnamed-home', 'Unnamed Home', 'single_unnamed_home', ` +
        `'[{"type":"group","fields":[{"name":"notice","type":"text","localized":true}]}]', ` +
        `'ui', 0, 1, 1, 'legacy-unnamed-group', 'applied', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    );

    const table = await documentTableOn({
      scopeKind: "single",
      scopeSlug: "unnamed-home",
    });

    expect(table.localized).toBe(true);
    expect(table.translated).toEqual(["notice"]);
  });
});
